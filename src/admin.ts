import { type Day, getSettings, SLOT_MINUTES, today } from './bookings';
import { errorCode, q, run, transaction } from './db';
import { type Body, integer, text, UserError } from './input';

export async function overview() {
  const [settings, teachers, classes, days, appointments, blocked, families, contacts, children] = await Promise.all([
    getSettings(),
    q('SELECT id, name, room FROM teachers ORDER BY name'),
    q('SELECT id, name, subject, teacher_id FROM classes ORDER BY subject, name'),
    q('SELECT id, day, start_min, end_min FROM days ORDER BY day'),
    q(
      `SELECT a.id, a.booking_id, a.day_id, a.teacher_id, a.subject, a.start_min, a.slots, d.day,
              t.name AS teacher_name, t.room, i.name AS is_class, m.name AS i2a_class, s.family_id,
              CONCAT(s.first_name, ' ', s.last_name) AS child_name, b.parent_name, b.phone, b.notes,
              -- The child has left, or moved to another teacher, since this was booked.
              s.active = 0 OR (a.subject <> 'i2a' AND NOT i.teacher_id <=> a.teacher_id)
                OR (a.subject <> 'is' AND NOT m.teacher_id <=> a.teacher_id) AS outdated
         FROM appointments a
         JOIN bookings b ON b.id = a.booking_id
         JOIN children s ON s.id = b.child_id
         LEFT JOIN classes i ON i.id = s.is_class_id
         LEFT JOIN classes m ON m.id = s.i2a_class_id
         JOIN days d ON d.id = a.day_id
         JOIN teachers t ON t.id = a.teacher_id
        ORDER BY d.day, a.start_min, t.name`,
    ),
    q('SELECT day_id, teacher_id, start_min FROM taken_slots WHERE appointment_id IS NULL'),
    q<{ id: number }>('SELECT id, token FROM families f WHERE EXISTS (SELECT 1 FROM children s WHERE s.family_id = f.id AND s.active = 1)'),
    q<{ family_id: number }>('SELECT family_id, name, mobile, mobile2, email FROM contacts ORDER BY family_id, position'),
    q<{ family_id: number }>(
      `SELECT s.id, s.family_id, s.school_id, s.first_name, s.last_name, s.is_class_id, s.i2a_class_id, b.id IS NOT NULL AS booked
         FROM children s LEFT JOIN bookings b ON b.child_id = s.id WHERE s.active = 1 ORDER BY s.last_name, s.first_name`,
    ),
  ]);
  return {
    settings,
    teachers,
    classes,
    days,
    appointments,
    blocked,
    families: families.map((f) => ({
      ...f,
      contacts: contacts.filter((k) => k.family_id === f.id),
      children: children.filter((s) => s.family_id === f.id),
    })),
  };
}

/** Turns database rule failures into a message the office can act on. */
export async function guarded<T>(work: Promise<T>, messages: { duplicate?: string; inUse?: string; missing?: string }): Promise<T> {
  try {
    return await work;
  } catch (error) {
    const message = {
      ER_DUP_ENTRY: messages.duplicate,
      ER_ROW_IS_REFERENCED_2: messages.inUse,
      ER_NO_REFERENCED_ROW_2: messages.missing,
    }[errorCode(error)];
    if (message) throw new UserError(409, message);
    throw error;
  }
}

export async function saveSettings(body: Body): Promise<void> {
  const title = text(body.title, 'a title', 80);
  if (body.combinedSlots !== 1 && body.combinedSlots !== 2) throw new UserError(400, 'Please choose 10 or 20 minutes.');
  await run('UPDATE settings SET title = ?, booking_open = ?, combined_slots = ?', [
    title,
    body.open === true ? 1 : 0,
    body.combinedSlots,
  ]);
}

export async function saveTeacher(body: Body): Promise<void> {
  const name = text(body.name, 'the teacher’s name', 80);
  const room = text(body.room, 'the room', 60, false);
  await guarded(
    body.id === undefined
      ? run('INSERT INTO teachers (name, room) VALUES (?, ?)', [name, room])
      : run('UPDATE teachers SET name = ?, room = ? WHERE id = ?', [name, room, integer(body.id, 'a teacher')]),
    { duplicate: 'There is already a teacher with that name.' },
  );
}

export async function saveClass(body: Body): Promise<void> {
  const name = text(body.name, 'the class name', 60);
  const teacherId = body.teacherId === null ? null : integer(body.teacherId, 'a teacher');
  const messages = {
    duplicate: 'There is already a class with that name for this subject.',
    missing: 'That teacher no longer exists. Please refresh the page.',
  };
  if (body.id !== undefined) {
    // The subject stays fixed, because children are already in this class for that subject.
    await guarded(run('UPDATE classes SET name = ?, teacher_id = ? WHERE id = ?', [name, teacherId, integer(body.id, 'a class')]), messages);
    return;
  }
  if (body.subject !== 'is' && body.subject !== 'i2a') throw new UserError(400, 'Please choose a subject.');
  await guarded(run('INSERT INTO classes (name, subject, teacher_id) VALUES (?, ?, ?)', [name, body.subject, teacherId]), messages);
}

export async function saveDay(body: Body): Promise<void> {
  const date = text(body.day, 'a date', 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) throw new UserError(400, 'Please enter a date.');
  const start = integer(body.start, 'a start time');
  const end = integer(body.end, 'a finish time');
  if (start < 0 || end > 24 * 60 || start >= end || start % SLOT_MINUTES || end % SLOT_MINUTES) {
    throw new UserError(400, 'Start and finish must be on a 10-minute mark, with the finish after the start.');
  }
  const messages = { duplicate: 'That date has already been added.' };
  if (body.id === undefined) {
    await guarded(run('INSERT INTO days (day, start_min, end_min) VALUES (?, ?, ?)', [date, start, end]), messages);
    return;
  }
  const id = integer(body.id, 'a day');
  await guarded(
    transaction(async (connection) => {
      const [current] = await q<Day>('SELECT day FROM days WHERE id = ? FOR UPDATE', [id], connection);
      if (!current) throw new UserError(404, 'That day no longer exists.');
      const [{ affected }] = await q<{ affected: number }>(
        `SELECT COUNT(*) AS affected FROM appointments
          WHERE day_id = ? AND (? OR start_min < ? OR start_min + slots * ? > ?)`,
        [id, current.day === date ? 0 : 1, start, SLOT_MINUTES, end],
        connection,
      );
      if (affected) {
        throw new UserError(409, `This change affects ${affected} booked consultation${affected === 1 ? '' : 's'}. Cancel those first.`);
      }
      await run('UPDATE days SET day = ?, start_min = ?, end_min = ? WHERE id = ?', [date, start, end, id], connection);
      await run(
        'DELETE FROM taken_slots WHERE day_id = ? AND appointment_id IS NULL AND (start_min < ? OR start_min >= ?)',
        [id, start, end],
        connection,
      );
    }),
    messages,
  );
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
      `DELETE b FROM bookings b JOIN appointments a ON a.booking_id = b.id JOIN days d ON d.id = a.day_id
        WHERE d.id = ? AND d.day < ?`,
      [id, today()],
    );
  }
  await guarded(run(`DELETE FROM ${table} WHERE id = ?`, [id]), { inUse: IN_USE[table] });
}

/** Blocks a slot for a break, or opens it again. Booked slots are never touched. */
export async function setBlocked(body: Body): Promise<void> {
  const dayId = integer(body.dayId, 'a day');
  const teacherId = integer(body.teacherId, 'a teacher');
  const start = integer(body.start, 'a time');
  if (body.blocked !== true) {
    await run('DELETE FROM taken_slots WHERE day_id = ? AND teacher_id = ? AND start_min = ? AND appointment_id IS NULL', [
      dayId,
      teacherId,
      start,
    ]);
    return;
  }
  const [day] = await q<Day>('SELECT start_min, end_min FROM days WHERE id = ?', [dayId]);
  if (!day || start < day.start_min || start >= day.end_min || start % SLOT_MINUTES) {
    throw new UserError(400, 'That time is not part of this day.');
  }
  await guarded(run('INSERT INTO taken_slots (day_id, teacher_id, start_min) VALUES (?, ?, ?)', [dayId, teacherId, start]), {
    duplicate: 'That slot has just been booked or blocked.',
    missing: 'That teacher no longer exists. Please refresh the page.',
  });
}
