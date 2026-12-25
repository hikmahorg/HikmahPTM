import { type Absence, bookableVisits, type Day, type Settings, STEP, stepsIn, type Subject, today, visitsFor } from './bookings';
import { batch, isBrokenReference, isDuplicate, q, run, sql } from './db';
import { type Body, EMAIL, integer, text, UserError } from './input';

interface ClassRow {
  id: number | null;
  teacher_id: number | null;
}

interface ChildRow {
  id: number;
  family_id: number;
  is_class_id: number | null;
  i2a_class_id: number | null;
  booked: number;
}

interface ContactRow {
  family_id: number;
  email: string;
  invited_at: number | null;
}

interface Mailing {
  active: number;
  total: number;
  hourly_limit: number;
  paused_until: number;
  error: string;
}

export async function overview() {
  const [[settings], teachers, classes, days, absences, appointments, blocked, families, contacts, children, [codes], [mailing], queue] = await batch<
    [Settings, unknown, ClassRow, Day, Absence, { child_id: number; subject: Subject | 'both' }, unknown, { id: number }, ContactRow, ChildRow, { failed: number }, Mailing, { email: string; failed: number }]
  >([
    sql('SELECT title, booking_open, single_minutes, combined_minutes FROM settings'),
    sql('SELECT id, name, room, email FROM teachers ORDER BY name'),
    sql('SELECT id, name, subject, teacher_id FROM classes ORDER BY subject, name'),
    sql('SELECT id, day, start_min, end_min, break_start, break_end FROM days ORDER BY day'),
    sql('SELECT day_id, teacher_id FROM absences'),
    sql(
      `SELECT a.id, a.booking_id, a.day_id, a.teacher_id, a.subject, a.start_min, a.minutes, d.day,
              t.name AS teacher_name, t.room, i.name AS is_class, m.name AS i2a_class, s.family_id, s.id AS child_id,
              s.first_name || ' ' || s.last_name AS child_name, b.parent_name, b.phone, b.notes, a.email_failed,
              -- The child has left, or moved to another teacher, since this was booked.
              s.active = 0 OR (a.subject <> 'i2a' AND i.teacher_id IS NOT a.teacher_id)
                OR (a.subject <> 'is' AND m.teacher_id IS NOT a.teacher_id) AS outdated,
              EXISTS (SELECT 1 FROM absences x WHERE x.day_id = a.day_id AND x.teacher_id = a.teacher_id) AS away
         FROM appointments a
         JOIN bookings b ON b.id = a.booking_id
         JOIN children s ON s.id = b.child_id
         LEFT JOIN classes i ON i.id = s.is_class_id
         LEFT JOIN classes m ON m.id = s.i2a_class_id
         JOIN days d ON d.id = a.day_id
         JOIN teachers t ON t.id = a.teacher_id
        ORDER BY d.day, a.start_min, t.name`,
    ),
    sql('SELECT day_id, teacher_id, start_min FROM taken_slots WHERE appointment_id IS NULL'),
    sql('SELECT id FROM families f WHERE EXISTS (SELECT 1 FROM children s WHERE s.family_id = f.id AND s.active = 1)'),
    sql(
      `SELECT k.family_id, k.name, k.mobile, k.mobile2, k.email, i.at AS invited_at
         FROM contacts k LEFT JOIN invites i ON i.email = lower(k.email) ORDER BY k.family_id, k.position`,
    ),
    sql(
      `SELECT s.id, s.family_id, s.school_id, s.first_name, s.last_name, s.is_class_id, s.i2a_class_id, b.id IS NOT NULL AS booked
         FROM children s LEFT JOIN bookings b ON b.child_id = s.id WHERE s.active = 1 ORDER BY s.last_name, s.first_name`,
    ),
    sql('SELECT COUNT(*) AS failed FROM code_requests WHERE failed = 1 AND at > ?', [Date.now() - 24 * 60 * 60 * 1000]),
    sql('SELECT active, total, hourly_limit, paused_until, error FROM mailing'),
    sql('SELECT email, tries >= 3 AS failed FROM invite_queue ORDER BY email'),
  ]);
  const contactsOf = Map.groupBy(contacts, (k) => k.family_id);
  const teacherOf = new Map(classes.map((c) => [c.id, c.teacher_id]));
  const bookedFor = Map.groupBy(appointments, (a) => a.child_id);
  const childrenOf = Map.groupBy(
    children.map((s) => {
      const needs = { is_class: s.is_class_id, is_teacher: teacherOf.get(s.is_class_id) ?? null, i2a_class: s.i2a_class_id, i2a_teacher: teacherOf.get(s.i2a_class_id) ?? null };
      const { visits, unavailable } = bookableVisits(visitsFor(needs, settings), (bookedFor.get(s.id) ?? []).map((a) => a.subject), days, absences);
      // 'away' means that there is nothing to book, as every teacher this child needs is away.
      const status = visits.length ? 'waiting' : s.booked ? 'booked' : unavailable.length ? 'away' : 'waiting';
      return { ...s, status, visits };
    }),
    (s) => s.family_id,
  );
  return {
    settings,
    teachers,
    classes,
    days,
    absences,
    appointments,
    blocked,
    failedEmails: codes.failed,
    mailing: { ...mailing, left: queue.filter((row) => !row.failed).length, failed: queue.filter((row) => row.failed).map((row) => row.email) },
    families: families.map((f) => ({
      ...f,
      contacts: contactsOf.get(f.id) ?? [],
      children: childrenOf.get(f.id) ?? [],
    })),
  };
}

/** Turns database rule failures into a message the office can act on. */
export async function guarded<T>(work: Promise<T>, messages: { duplicate?: string; reference?: string }): Promise<T> {
  try {
    return await work;
  } catch (error) {
    if (messages.duplicate && isDuplicate(error)) throw new UserError(409, messages.duplicate);
    if (messages.reference && isBrokenReference(error)) throw new UserError(409, messages.reference);
    throw error;
  }
}

export async function saveSettings(body: Body): Promise<void> {
  const title = text(body.title, 'a title', 80);
  const lengths = [body.singleMinutes, body.combinedMinutes].map((value) => integer(value, 'how long a visit is'));
  if (lengths.some((minutes) => minutes < 4 || minutes > 30 || minutes % STEP)) throw new UserError(400, 'Please choose an even number of minutes, from 4 to 30.');
  await run('UPDATE settings SET title = ?, booking_open = ?, single_minutes = ?, combined_minutes = ?', [
    title,
    body.open === true ? 1 : 0,
    ...lengths,
  ]);
}

export async function saveTeacher(body: Body): Promise<void> {
  const name = text(body.name, 'the teacher’s name', 80);
  const room = text(body.room, 'the room', 60, false);
  const email = text(body.email, 'the email address', 120, false);
  if (email && !EMAIL.test(email)) throw new UserError(400, `${email} does not look like an email address.`);
  await guarded(
    body.id === undefined
      ? run('INSERT INTO teachers (name, room, email) VALUES (?, ?, ?)', [name, room, email])
      : run('UPDATE teachers SET name = ?, room = ?, email = ? WHERE id = ?', [name, room, email, integer(body.id, 'a teacher')]),
    { duplicate: 'There is already a teacher with that name.' },
  );
}

export async function saveClass(body: Body): Promise<void> {
  const name = text(body.name, 'the class name', 60);
  const teacherId = body.teacherId === null ? null : integer(body.teacherId, 'a teacher');
  const messages = {
    duplicate: 'There is already a class with that name for this subject.',
    reference: 'That teacher no longer exists. Please refresh the page.',
  };
  if (body.id !== undefined) {
    // The subject stays fixed, because children are already in this class for that subject.
    await guarded(run('UPDATE classes SET name = ?, teacher_id = ? WHERE id = ?', [name, teacherId, integer(body.id, 'a class')]), messages);
    return;
  }
  if (body.subject !== 'is' && body.subject !== 'i2a') throw new UserError(400, 'Please choose a subject.');
  await guarded(run('INSERT INTO classes (name, subject, teacher_id) VALUES (?, ?, ?)', [name, body.subject, teacherId]), messages);
}

/** Days and breaks start and finish on a 10-minute mark. */
const DAY_MARK = 10;

export async function saveDay(body: Body): Promise<void> {
  const date = text(body.day, 'a date', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError(400, 'Please enter a date.');
  const start = integer(body.start, 'a start time');
  const end = integer(body.end, 'a finish time');
  if (start < 0 || end > 24 * 60 || start >= end || start % DAY_MARK || end % DAY_MARK) {
    throw new UserError(400, 'Start and finish must be on a 10-minute mark, with the finish after the start.');
  }
  const breakStart = integer(body.breakStart ?? 0, 'when the break starts');
  const breakEnd = integer(body.breakEnd ?? 0, 'when the break ends');
  if ((breakStart || breakEnd) && (breakStart <= start || breakEnd >= end || breakStart >= breakEnd || breakStart % DAY_MARK || breakEnd % DAY_MARK)) {
    throw new UserError(400, 'The break needs a start and an end, on 10-minute marks and between the start and finish of the day.');
  }
  const messages = { duplicate: 'That date has already been added.' };
  if (body.id === undefined) {
    await guarded(run('INSERT INTO days (day, start_min, end_min, break_start, break_end) VALUES (?, ?, ?, ?, ?)', [date, start, end, breakStart, breakEnd]), messages);
    return;
  }
  const id = integer(body.id, 'a day');
  const stranded = `SELECT COUNT(*) AS affected FROM appointments a JOIN days d ON d.id = a.day_id
    WHERE d.id = ? AND (d.day <> ? OR a.start_min < ? OR a.start_min + a.minutes > ?
      OR (a.start_min < ? AND a.start_min + a.minutes > ?))`;
  const outside = [id, date, start, end, breakEnd, breakStart];
  // The check is part of the change itself, so a booking made at the same moment is never left outside the day.
  const [saved] = await guarded(
    batch<[{ id: number }, never]>([
      sql(`UPDATE days SET day = ?, start_min = ?, end_min = ?, break_start = ?, break_end = ? WHERE id = ? AND (${stranded}) = 0 RETURNING id`, [
        date, start, end, breakStart, breakEnd, id, ...outside,
      ]),
      sql(
        `DELETE FROM taken_slots WHERE day_id = ?1 AND appointment_id IS NULL
            AND NOT EXISTS (SELECT 1 FROM days d WHERE d.id = ?1 AND taken_slots.start_min >= d.start_min AND taken_slots.start_min < d.end_min
              AND NOT (taken_slots.start_min >= d.break_start AND taken_slots.start_min < d.break_end))`,
        [id],
      ),
    ]),
    messages,
  );
  if (saved.length) return;
  const [{ affected }] = await q<{ affected: number }>(stranded, outside);
  if (!affected) throw new UserError(404, 'That day no longer exists.');
  throw new UserError(409, `This change affects ${affected} booked consultation${affected === 1 ? '' : 's'}. Cancel those first.`);
}

const IN_USE = {
  teachers: 'This teacher still has a class or booked consultations. Change those first.',
  classes: 'This class still has children in it. Move them first.',
  days: 'This day still has booked consultations. Cancel those first.',
};

export async function remove(table: keyof typeof IN_USE, id: number): Promise<void> {
  // Clearing away a day that has passed takes its bookings too, so the children can be booked next term.
  if (table === 'days') {
    await run(
      `DELETE FROM bookings WHERE id IN (SELECT a.booking_id FROM appointments a JOIN days d ON d.id = a.day_id
        WHERE d.id = ? AND d.day < ?)`,
      [id, today()],
    );
  }
  await guarded(run(`DELETE FROM ${table} WHERE id = ?`, [id]), { reference: IN_USE[table] });
}

/** Blocks some of a teacher's time, or opens it again. Booked visits are never touched. */
export async function setBlocked(body: Body): Promise<void> {
  const dayId = integer(body.dayId, 'a day');
  const teacherId = integer(body.teacherId, 'a teacher');
  const start = integer(body.start, 'a time');
  const minutes = integer(body.minutes, 'how long to block');
  if (start % STEP || minutes % STEP || minutes < STEP || minutes > 60) throw new UserError(400, 'That time is not part of this day.');
  const end = start + minutes;
  if (body.blocked !== true) {
    await run('DELETE FROM taken_slots WHERE day_id = ? AND teacher_id = ? AND start_min >= ? AND start_min < ? AND appointment_id IS NULL', [
      dayId,
      teacherId,
      start,
      end,
    ]);
    return;
  }
  const [day] = await q<Day>('SELECT start_min, end_min, break_start, break_end FROM days WHERE id = ?', [dayId]);
  if (!day || start < day.start_min || end > day.end_min || (start < day.break_end && end > day.break_start)) {
    throw new UserError(400, 'That time is not part of this day.');
  }
  await guarded(
    run('INSERT INTO taken_slots (day_id, teacher_id, start_min) SELECT ?, ?, value FROM json_each(?)', [dayId, teacherId, JSON.stringify(stepsIn(start, minutes))]),
    {
      duplicate: 'That time has just been booked or blocked.',
      reference: 'That teacher no longer exists. Please refresh the page.',
    },
  );
}

/** Marks a teacher as away on a day, or as there again. Visits already booked stay, marked for the office to sort out. */
export async function setAway(body: Body): Promise<void> {
  const key = [integer(body.dayId, 'a day'), integer(body.teacherId, 'a teacher')];
  if (body.away !== true) {
    await run('DELETE FROM absences WHERE day_id = ? AND teacher_id = ?', key);
    return;
  }
  await guarded(run('INSERT INTO absences (day_id, teacher_id) VALUES (?, ?) ON CONFLICT DO NOTHING', key), {
    reference: 'That day or teacher no longer exists. Please refresh the page.',
  });
}
