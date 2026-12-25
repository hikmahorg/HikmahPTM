import { batch, isDuplicate, q, run, sql } from './db';
import { OWN_FAMILIES, type Parent } from './families';
import { type Body, integer, text, UserError } from './input';

export const SLOT_MINUTES = 10;

export type Subject = 'is' | 'i2a';

export interface Settings {
  title: string;
  booking_open: number;
  combined_slots: number;
}

export interface Day {
  id: number;
  day: string;
  start_min: number;
  end_min: number;
}

export async function getSettings(): Promise<Settings> {
  return (await q<Settings>('SELECT title, booking_open, combined_slots FROM settings'))[0];
}

/** Today's date where the school is, as YYYY-MM-DD. */
export function today(): string {
  return new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
}

export interface Visit {
  subject: Subject | 'both';
  teacherId: number;
  slots: number;
}

/**
 * The consultations a child needs. One teacher for both subjects means one visit covering both.
 * Empty when the child has no class, or a class that has no teacher yet, so the office can sort it out first.
 */
export function visitsFor(
  child: { is_class: unknown; is_teacher: number | null; i2a_class: unknown; i2a_teacher: number | null },
  combinedSlots: number,
): Visit[] {
  if ((child.is_class && !child.is_teacher) || (child.i2a_class && !child.i2a_teacher)) return [];
  if (child.is_teacher && child.is_teacher === child.i2a_teacher) {
    return [{ subject: 'both', teacherId: child.is_teacher, slots: combinedSlots }];
  }
  const visits: Visit[] = [];
  if (child.is_teacher) visits.push({ subject: 'is', teacherId: child.is_teacher, slots: 1 });
  if (child.i2a_teacher) visits.push({ subject: 'i2a', teacherId: child.i2a_teacher, slots: 1 });
  return visits;
}

/** Books every consultation one of this parent's own children needs. */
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
  const needed = visitsFor(child, settings.combined_slots);
  if (!needed.length) throw new UserError(409, 'This child does not have a teacher set yet. Please contact the school office.');

  const choices = Array.isArray(body.appointments) ? (body.appointments as (Body | null)[]) : [];
  if (choices.length !== needed.length || !needed.every((n) => choices.some((c) => c?.subject === n.subject))) {
    throw new UserError(409, 'Please choose your times again, as your child’s teachers have changed.');
  }

  const occupied = new Set<string>();
  const appointments: (Visit & { dayId: number; start: number; times: number[] })[] = [];
  for (const need of needed) {
    const choice = choices.find((c) => c?.subject === need.subject)!;
    const dayId = integer(choice.dayId, 'a day');
    const start = integer(choice.start, 'a time');
    const [day] = await q<Day>('SELECT id, day, start_min, end_min FROM days WHERE id = ?', [dayId]);
    if (
      !day ||
      day.day < today() ||
      start < day.start_min ||
      start + need.slots * SLOT_MINUTES > day.end_min ||
      start % SLOT_MINUTES !== 0
    ) {
      throw new UserError(400, 'That time is not available. Please choose another.');
    }
    const times = Array.from({ length: need.slots }, (_, i) => start + i * SLOT_MINUTES);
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
    sql('INSERT INTO bookings (child_id, parent_name, phone, notes) VALUES (?, ?, ?, ?)', [childId, parent.name, parent.phone, notes]),
  ];
  for (const a of appointments) {
    statements.push(
      sql(`INSERT INTO appointments (booking_id, day_id, teacher_id, subject, start_min, slots) VALUES (${bookingId}, ?, ?, ?, ?, ?)`, [
        childId,
        a.dayId,
        a.teacherId,
        a.subject,
        a.start,
        a.slots,
      ]),
    );
    for (const time of a.times) {
      statements.push(
        sql(
          `INSERT INTO taken_slots (day_id, teacher_id, start_min, family_id, appointment_id)
           VALUES (?, ?, ?, ?, (SELECT id FROM appointments WHERE booking_id = ${bookingId} AND subject = ?))`,
          [a.dayId, a.teacherId, time, child.family_id, childId, a.subject],
        ),
      );
    }
  }
  try {
    await batch(statements);
  } catch (error) {
    if (isDuplicate(error, 'bookings.child_id')) {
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
}

/** Cancelling frees the slots straight away. */
export async function cancelBooking(by: { bookingId: number } | { childId: number; parent: Parent }): Promise<void> {
  const cancelled =
    'parent' in by
      ? await run(`DELETE FROM bookings WHERE child_id = (SELECT id FROM children WHERE id = ?2 AND family_id IN ${OWN_FAMILIES})`, [
          by.parent.email,
          by.childId,
        ])
      : await run('DELETE FROM bookings WHERE id = ?', [by.bookingId]);
  if (!cancelled) throw new UserError(404, 'This booking could not be found. It may already be cancelled.');
}
