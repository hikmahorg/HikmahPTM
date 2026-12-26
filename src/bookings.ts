import { waitUntil } from 'cloudflare:workers';
import { batch, isDuplicate, q, run, sql } from './db';
import { sendVisit, type VisitDetails } from './email';
import { OWN_FAMILIES, type Parent } from './families';
import { type Body, integer, text, UserError } from './input';

export type Subject = 'is' | 'i2a';

export interface Settings {
  title: string;
  booking_open: number;
  /** How long a visit is for one subject, and when one teacher covers both. */
  single_minutes: number;
  combined_minutes: number;
}

export interface Day {
  id: number;
  day: string;
  start_min: number;
  end_min: number;
  /** Both are 0 when the day has no break. */
  break_start: number;
  break_end: number;
}

export async function getSettings(): Promise<Settings> {
  return (await q<Settings>('SELECT title, booking_open, single_minutes, combined_minutes FROM settings'))[0];
}

/** Today's date where the school is, as YYYY-MM-DD. */
export function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
}

export interface Visit {
  subject: Subject | 'both';
  teacherId: number;
  minutes: number;
}

/** A teacher who is not there on a day. */
export interface Absence {
  day_id: number;
  teacher_id: number;
}

/**
 * The consultations a child needs. One teacher for both subjects means one visit covering both.
 * Empty when the child has no class, or a class that has no teacher yet, so the office can sort it out first.
 */
export function visitsFor(
  child: { is_class: unknown; is_teacher: number | null; i2a_class: unknown; i2a_teacher: number | null },
  settings: Settings,
): Visit[] {
  if ((child.is_class && !child.is_teacher) || (child.i2a_class && !child.i2a_teacher)) return [];
  if (child.is_teacher && child.is_teacher === child.i2a_teacher) {
    return [{ subject: 'both', teacherId: child.is_teacher, minutes: settings.combined_minutes }];
  }
  const visits: Visit[] = [];
  if (child.is_teacher) visits.push({ subject: 'is', teacherId: child.is_teacher, minutes: settings.single_minutes });
  if (child.i2a_teacher) visits.push({ subject: 'i2a', teacherId: child.i2a_teacher, minutes: settings.single_minutes });
  return visits;
}

/**
 * Splits a child's consultations into those still to book and those that cannot be, because the teacher is away
 * on every day that is left. A subject that is already booked is in neither.
 */
export function bookableVisits(visits: Visit[], booked: Visit['subject'][], days: Pick<Day, 'id' | 'day'>[], absences: Absence[]) {
  const left = visits.filter((v) => !booked.some((subject) => subject === v.subject || subject === 'both' || v.subject === 'both'));
  const coming = days.filter((d) => d.day >= today());
  // Once every day has passed, a teacher who was away still counts as away.
  const open = coming.length ? coming : days;
  const isAway = (v: Visit) => open.length > 0 && open.every((d) => absences.some((a) => a.day_id === d.id && a.teacher_id === v.teacherId));
  return { visits: left.filter((v) => !isAway(v)), unavailable: left.filter(isAway) };
}

/** Every minute that a visit takes up. Time is stored by the minute, so visits of any length can follow each other without a gap. */
export const minutesIn = (start: number, minutes: number) => Array.from({ length: minutes }, (_, i) => start + i);

/** Books every consultation one of this parent's own children still needs, or those of them that were chosen. */
export async function createBooking(parent: Parent, body: Body): Promise<void> {
  const childId = integer(body.childId, 'a child');
  const notes = text(body.notes, 'your note', 500, false);
  const settings = await getSettings();
  if (!settings.booking_open) throw new UserError(403, 'Booking is closed. Please contact the school office.');

  const [child] = await q<Parameters<typeof visitsFor>[0] & { family_id: number }>(
    `SELECT s.family_id, s.is_class_id AS is_class, i.teacher_id AS is_teacher, s.i2a_class_id AS i2a_class, m.teacher_id AS i2a_teacher
       FROM children s LEFT JOIN classes i ON i.id = s.is_class_id LEFT JOIN classes m ON m.id = s.i2a_class_id
      WHERE s.id = ?2 AND s.family_id IN ${OWN_FAMILIES} AND s.active = 1`,
    [parent.email, childId],
  );
  if (!child) throw new UserError(404, 'That child is not on your family’s list. Please contact the school office.');

  // The school's records decide which teachers are seen. The browser only sends the times.
  const visits = visitsFor(child, settings);
  if (!visits.length) throw new UserError(409, 'This child does not have a teacher set yet. Please contact the school office.');
  const [booked, days, absences] = await batch<[{ subject: Visit['subject'] }, Day, Absence]>([
    sql('SELECT a.subject FROM appointments a JOIN bookings b ON b.id = a.booking_id WHERE b.child_id = ?', [childId]),
    sql('SELECT id, day, start_min, end_min, break_start, break_end FROM days'),
    sql('SELECT day_id, teacher_id FROM absences'),
  ]);
  const { visits: needed, unavailable } = bookableVisits(visits, booked.map((a) => a.subject), days, absences);
  if (!needed.length) {
    throw new UserError(409, unavailable.length && !booked.length
      ? 'This child’s teacher is not available on the consultation days. Please contact the school office.'
      : 'This child already has a booking. To change it, cancel it first.');
  }

  const choices = Array.isArray(body.appointments) ? (body.appointments as (Body | null)[]) : [];
  // Not every visit has to be booked at once, as a teacher can have no times left. The rest can be added later.
  const chosen = needed.filter((n) => choices.some((c) => c?.subject === n.subject));
  if (!chosen.length || choices.length !== chosen.length) {
    throw new UserError(409, 'Please choose your times again, as your child’s teachers or their days have changed.');
  }

  const occupied = new Set<string>();
  const appointments: (Visit & { dayId: number; start: number; times: number[] })[] = [];
  for (const need of chosen) {
    const choice = choices.find((c) => c?.subject === need.subject)!;
    const dayId = integer(choice.dayId, 'a day');
    const start = integer(choice.start, 'a time');
    const day = days.find((d) => d.id === dayId);
    if (
      !day ||
      day.day < today() ||
      absences.some((a) => a.day_id === dayId && a.teacher_id === need.teacherId) ||
      start < day.start_min ||
      start + need.minutes > day.end_min ||
      (start < day.break_end && start + need.minutes > day.break_start)
    ) {
      throw new UserError(400, 'That time is not available. Please choose another.');
    }
    const times = minutesIn(start, need.minutes);
    for (const time of times) {
      if (occupied.has(`${dayId}:${time}`)) {
        throw new UserError(400, 'Please choose two different times, as you cannot see both teachers at once.');
      }
      occupied.add(`${dayId}:${time}`);
    }
    appointments.push({ ...need, dayId, start, times });
  }

  // A child has one booking at most, so its rows can find each other without waiting for their new ids.
  const bookingId = '(SELECT id FROM bookings WHERE child_id = ?)';
  const statements = [
    // A second visit can be added later, when a teacher who was away gets a day. It joins the booking already there.
    booked.length
      ? sql("UPDATE bookings SET notes = trim(notes || char(10) || ?, char(10)) WHERE child_id = ?", [notes, childId])
      : sql('INSERT INTO bookings (child_id, parent_name, phone, notes) VALUES (?, ?, ?, ?)', [childId, parent.name, parent.phone, notes]),
  ];
  for (const a of appointments) {
    statements.push(
      sql(`INSERT INTO appointments (booking_id, day_id, teacher_id, subject, start_min, minutes) VALUES (${bookingId}, ?, ?, ?, ?, ?)`, [
        childId,
        a.dayId,
        a.teacherId,
        a.subject,
        a.start,
        a.minutes,
      ]),
    );
    statements.push(
      sql(
        `INSERT INTO taken_slots (day_id, teacher_id, start_min, family_id, appointment_id)
         SELECT ?, ?, value, ?, (SELECT id FROM appointments WHERE booking_id = ${bookingId} AND subject = ?) FROM json_each(?)`,
        [a.dayId, a.teacherId, child.family_id, childId, a.subject, JSON.stringify(a.times)],
      ),
    );
  }
  try {
    await batch(statements);
  } catch (error) {
    if (isDuplicate(error, 'bookings.child_id') || isDuplicate(error, 'appointments.booking_id')) {
      throw new UserError(409, 'This child already has a booking. To change it, cancel it first.');
    }
    if (isDuplicate(error, 'taken_slots.family_id')) {
      throw new UserError(409, 'You already have another consultation at that time. Please choose a different time.');
    }
    if (isDuplicate(error, 'taken_slots.day_id')) {
      throw new UserError(409, 'Sorry, that time has just been booked by someone else. Please choose another.');
    }
    throw error;
  }
  const added = visitsOf('b.child_id = ? AND a.subject IN (SELECT value FROM json_each(?))', [childId, JSON.stringify(chosen.map((v) => v.subject))]);
  waitUntil(added.all<VisitDetails>().then(({ results }) => tellTeachers('booked', results)).catch(console.error));
}

/** What a teacher needs to know about each visit in the chosen bookings. */
const visitsOf = (which: string, params: (string | number)[]) =>
  sql(
    `SELECT a.id, a.subject, a.start_min, a.minutes, d.day, t.name AS teacher, t.email, t.room,
            s.first_name || ' ' || s.last_name AS child, i.name AS is_class, m.name AS i2a_class, b.parent_name AS parent, b.notes
       FROM bookings b JOIN appointments a ON a.booking_id = b.id
       JOIN days d ON d.id = a.day_id JOIN teachers t ON t.id = a.teacher_id JOIN children s ON s.id = b.child_id
       LEFT JOIN classes i ON i.id = s.is_class_id LEFT JOIN classes m ON m.id = s.i2a_class_id
      WHERE ${which}`,
    params,
  );

/** Emails the teachers. This runs after the parent has their answer, so a slow or failed email never affects the booking. */
async function tellTeachers(news: 'booked' | 'cancelled', visits: VisitDetails[]): Promise<void> {
  await Promise.all(
    visits
      .filter((visit) => visit.email && visit.day >= today())
      .map((visit) =>
        sendVisit(news, visit).catch(async (error) => {
          console.error(error);
          await run('UPDATE appointments SET email_failed = 1 WHERE id = ?', [visit.id]);
        }),
      ),
  );
}

/** Cancelling frees the time straight away. */
export async function cancelBooking(by: { bookingId: number } | { childId: number; parent: Parent }): Promise<void> {
  const [which, params]: [string, (string | number)[]] =
    'parent' in by
      ? [`b.child_id = (SELECT id FROM children WHERE id = ?2 AND family_id IN ${OWN_FAMILIES})`, [by.parent.email, by.childId]]
      : ['b.id = ?', [by.bookingId]];
  const [visits, cancelled] = await batch<[VisitDetails, { id: number }]>([
    visitsOf(which, params),
    sql(`DELETE FROM bookings AS b WHERE ${which} RETURNING id`, params),
  ]);
  if (!cancelled.length) throw new UserError(404, 'This booking could not be found. It may already be cancelled.');
  waitUntil(tellTeachers('cancelled', visits).catch(console.error));
}
