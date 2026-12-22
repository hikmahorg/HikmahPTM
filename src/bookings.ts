import { errorCode, q, run, transaction } from './db';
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

/** One form for each phone number, so 07700 900123 and +44 7700 900123 count as the same parent. */
function phoneKey(phone: string): string {
  const digits = phone.replace(/\(0\)/, '').replace(/\D/g, '').replace(/^(0044|44)/, '0');
  if (digits.length < 10 || digits.length > 15) throw new UserError(400, 'Please enter a full phone number.');
  return digits;
}

/** Everything the public booking page needs. Taken slots carry no names. */
export async function availability() {
  const now = today();
  const [settings, days, classes, taken] = await Promise.all([
    getSettings(),
    q<Day>('SELECT id, day, start_min, end_min FROM days WHERE day >= ? ORDER BY day', [now]),
    q(
      `SELECT c.id, c.name, c.subject, c.teacher_id, t.name AS teacher_name, t.room
         FROM classes c JOIN teachers t ON t.id = c.teacher_id ORDER BY c.name`,
    ),
    q(
      'SELECT s.day_id, s.teacher_id, s.start_min FROM taken_slots s JOIN days d ON d.id = s.day_id WHERE d.day >= ?',
      [now],
    ),
  ]);
  return {
    title: settings.title,
    open: settings.booking_open === 1,
    combinedSlots: settings.combined_slots,
    days,
    classes,
    taken,
  };
}

async function teacherOf(classId: number, subject: Subject): Promise<number> {
  const [row] = await q<{ teacher_id: number }>('SELECT teacher_id FROM classes WHERE id = ? AND subject = ?', [classId, subject]);
  if (!row) throw new UserError(400, 'Please choose both of your child’s classes.');
  return row.teacher_id;
}

/** Books every consultation the child needs and returns the secret for the parent's own link. */
export async function createBooking(body: Body): Promise<string> {
  const childName = text(body.childName, 'your child’s name', 80);
  const parentName = text(body.parentName, 'your name', 80);
  const phone = text(body.phone, 'your mobile number', 30);
  const parentKey = phoneKey(phone);
  const email = text(body.email, 'your email address', 120, false);
  if (email && !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email)) throw new UserError(400, 'Please check your email address.');
  const notes = text(body.notes, 'your note', 500, false);
  const isClassId = integer(body.isClassId, 'an Islamic Studies class');
  const i2aClassId = integer(body.i2aClassId, 'an Ilm to Amal class');

  const settings = await getSettings();
  if (!settings.booking_open) throw new UserError(403, 'Booking is closed. Please contact the school office.');

  // The classes decide which teachers are seen. The browser only sends the times.
  const isTeacher = await teacherOf(isClassId, 'is');
  const i2aTeacher = await teacherOf(i2aClassId, 'i2a');
  const needed =
    isTeacher === i2aTeacher
      ? [{ subject: 'both', teacherId: isTeacher, slots: settings.combined_slots }]
      : [
          { subject: 'is', teacherId: isTeacher, slots: 1 },
          { subject: 'i2a', teacherId: i2aTeacher, slots: 1 },
        ];

  const choices = Array.isArray(body.appointments) ? (body.appointments as (Body | null)[]) : [];
  if (choices.length !== needed.length || !needed.every((n) => choices.some((c) => c?.subject === n.subject))) {
    throw new UserError(409, 'Please choose your times again, as the teachers for these classes have changed.');
  }

  const occupied = new Set<string>();
  const appointments: ((typeof needed)[number] & { dayId: number; start: number; times: number[] })[] = [];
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

  const token = crypto.randomUUID();
  try {
    await transaction(async (connection) => {
      const booking = await run(
        `INSERT INTO bookings (token, child_name, is_class_id, i2a_class_id, parent_name, phone, email, notes)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        [token, childName, isClassId, i2aClassId, parentName, phone, email, notes],
        connection,
      );
      for (const a of appointments) {
        const appointment = await run(
          'INSERT INTO appointments (booking_id, day_id, teacher_id, subject, start_min, slots) VALUES (?, ?, ?, ?, ?, ?)',
          [booking.insertId, a.dayId, a.teacherId, a.subject, a.start, a.slots],
          connection,
        );
        for (const time of a.times) {
          await run(
            'INSERT INTO taken_slots (day_id, teacher_id, start_min, appointment_id, parent_key) VALUES (?, ?, ?, ?, ?)',
            [a.dayId, a.teacherId, time, appointment.insertId, parentKey],
            connection,
          );
        }
      }
    });
  } catch (error) {
    if (errorCode(error) !== 'ER_DUP_ENTRY') throw error;
    const message = (error as Error).message;
    if (message.includes('uq_child')) {
      throw new UserError(
        409,
        'This child already has a booking. To change it, open your booking link and cancel it first, or contact the school office.',
      );
    }
    if (message.includes('uq_parent_time')) {
      throw new UserError(409, 'You already have another consultation at that time. Please choose a different time.');
    }
    throw new UserError(409, 'Sorry, that time has just been booked by someone else. Please choose another.');
  }
  return token;
}

export async function getBooking(token: string) {
  const [booking] = await q<{ id: number; child_name: string; parent_name: string }>(
    'SELECT id, child_name, parent_name FROM bookings WHERE token = ?',
    [token],
  );
  if (!booking) throw new UserError(404, 'This booking could not be found. It may have been cancelled.');
  const appointments = await q(
    `SELECT a.subject, a.start_min, a.slots, d.day, t.name AS teacher_name, t.room
       FROM appointments a JOIN days d ON d.id = a.day_id JOIN teachers t ON t.id = a.teacher_id
      WHERE a.booking_id = ? ORDER BY d.day, a.start_min`,
    [booking.id],
  );
  return { childName: booking.child_name, parentName: booking.parent_name, appointments };
}

/** Cancelling removes the parent's details and frees their slots straight away. */
export async function cancelBooking(by: { token: string } | { id: number }): Promise<void> {
  const result =
    'token' in by
      ? await run('DELETE FROM bookings WHERE token = ?', [by.token])
      : await run('DELETE FROM bookings WHERE id = ?', [by.id]);
  if (!result.affectedRows) throw new UserError(404, 'This booking could not be found. It may already be cancelled.');
}
