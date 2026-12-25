// How a parent signs in, and what they are then allowed to see: their own children and nothing else.
import type { Context } from 'hono';
import { getSignedCookie, setSignedCookie } from 'hono/cookie';
import { isSecure } from './auth';
import { type Day, type Settings, type Subject, today, visitsFor } from './bookings';
import { batch, q, run, sql } from './db';
import { UserError } from './input';

const COOKIE = 'consultations_family';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;
/** Doubling the first lock this many times passes the longest one, so there is no need to go further. */
const MAX_DOUBLINGS = 7;

export interface Parent {
  familyId: number;
  name: string;
  phone: string;
}

interface ContactRow {
  position: number;
  mobile: string;
  mobile2: string;
}

const secret = async () => (await q<{ session_secret: string }>('SELECT session_secret FROM settings'))[0].session_secret;

/** The signed-in parent, or null. Replacing a family's link changes its token, which ends their sessions. */
async function currentParent(c: Context): Promise<(Parent & { token: string }) | null> {
  const [token, position] = ((await getSignedCookie(c, await secret(), COOKIE)) || '').split(':');
  if (!token) return null;
  const [row] = await q<{ familyId: number; name: string; mobile: string; mobile2: string }>(
    `SELECT f.id AS familyId, k.name, k.mobile, k.mobile2
       FROM families f JOIN contacts k ON k.family_id = f.id WHERE f.token = ? AND k.position = ?`,
    [token, Number(position)],
  );
  return row ? { token, familyId: row.familyId, name: row.name, phone: row.mobile || row.mobile2 } : null;
}

export async function requireParent(c: Context): Promise<Parent> {
  const parent = await currentParent(c);
  if (!parent) throw new UserError(401, 'Please open the link the school sent you.');
  return parent;
}

/** Whether this device is already signed in for this link. Says nothing about whose link it is. */
export async function isSignedIn(c: Context, token: unknown): Promise<boolean> {
  return (await currentParent(c))?.token === token;
}

/** Signs a parent in with their family's link and the last 4 digits of a mobile the school has for them. */
export async function signIn(c: Context, token: unknown, digits: unknown): Promise<void> {
  if (typeof token !== 'string' || !token) throw new UserError(400, 'Please open the link the school sent you.');
  if (typeof digits !== 'string' || !/^\d{4}$/.test(digits)) throw new UserError(400, 'Please enter the last 4 digits of your mobile number.');

  // Counted as wrong before it is checked, so many guesses sent at once are still counted one by one.
  // Every fifth wrong try locks the link, for twice as long each time.
  const now = Date.now();
  const [family] = await q<{ id: number }>(
    `UPDATE families SET failed_attempts = failed_attempts + 1,
            locked_until = CASE WHEN (failed_attempts + 1) % ?1 = 0
              THEN ?2 + MIN(?3 << MIN((failed_attempts + 1) / ?1 - 1, ?4), ?5) ELSE 0 END
      WHERE token = ?6 AND locked_until <= ?2 RETURNING id`,
    [ATTEMPTS, now, LOCK_MS, MAX_DOUBLINGS, MAX_LOCK_MS, token],
  );
  if (!family) {
    if ((await q('SELECT id FROM families WHERE token = ?', [token])).length) {
      throw new UserError(429, 'Too many wrong tries. Please try again later or contact the school office.');
    }
    throw new UserError(404, 'This link does not work any more. Please ask the school office for a new one.');
  }
  const contacts = await q<ContactRow>('SELECT position, mobile, mobile2 FROM contacts WHERE family_id = ? ORDER BY position', [family.id]);
  const contact = contacts.find((k) => [k.mobile, k.mobile2].some((number) => number && number.endsWith(digits)));
  if (!contact) {
    throw new UserError(401, 'Those digits do not match the mobile numbers the school has for you. Please try again or contact the school office.');
  }
  await run('UPDATE families SET failed_attempts = 0, locked_until = 0 WHERE id = ?', [family.id]);

  await setSignedCookie(c, COOKIE, `${token}:${contact.position}`, await secret(), {
    path: '/',
    httpOnly: true,
    secure: isSecure(c),
    sameSite: 'Strict',
    maxAge: SESSION_SECONDS,
  });
}

interface ChildRow {
  id: number;
  first_name: string;
  last_name: string;
  is_class: string | null;
  is_teacher: number | null;
  is_teacher_name: string | null;
  i2a_class: string | null;
  i2a_teacher: number | null;
  i2a_teacher_name: string | null;
}

interface BookedRow {
  child_id: number;
  subject: Subject | 'both';
  day: string;
  start_min: number;
  slots: number;
  teacher_name: string;
  room: string;
}

/** Everything the booking page shows one family. Slots taken by others carry no names. */
export async function familyPage(parent: Parent) {
  const now = today();
  const [[settings], days, children, booked, taken, mine] = await batch<
    [Settings, Day, ChildRow, BookedRow, { day_id: number; teacher_id: number; start_min: number }, { day_id: number; start_min: number }]
  >([
    sql('SELECT title, booking_open, combined_slots FROM settings'),
    sql('SELECT id, day, start_min, end_min FROM days WHERE day >= ? ORDER BY day', [now]),
    sql(
      `SELECT s.id, s.first_name, s.last_name,
              i.name AS is_class, i.teacher_id AS is_teacher, ti.name AS is_teacher_name,
              m.name AS i2a_class, m.teacher_id AS i2a_teacher, tm.name AS i2a_teacher_name
         FROM children s
         LEFT JOIN classes i ON i.id = s.is_class_id LEFT JOIN teachers ti ON ti.id = i.teacher_id
         LEFT JOIN classes m ON m.id = s.i2a_class_id LEFT JOIN teachers tm ON tm.id = m.teacher_id
        WHERE s.family_id = ? AND s.active = 1 ORDER BY s.first_name, s.last_name`,
      [parent.familyId],
    ),
    sql(
      `SELECT b.child_id, a.subject, d.day, a.start_min, a.slots, t.name AS teacher_name, t.room
         FROM children s JOIN bookings b ON b.child_id = s.id JOIN appointments a ON a.booking_id = b.id
         JOIN days d ON d.id = a.day_id JOIN teachers t ON t.id = a.teacher_id
        WHERE s.family_id = ? ORDER BY d.day, a.start_min`,
      [parent.familyId],
    ),
    // Only the teachers this family's own children have.
    sql(
      `SELECT day_id, teacher_id, start_min FROM taken_slots
        WHERE day_id IN (SELECT id FROM days WHERE day >= ?)
          AND teacher_id IN (SELECT c.teacher_id FROM children s JOIN classes c ON c.id IN (s.is_class_id, s.i2a_class_id)
                              WHERE s.family_id = ? AND s.active = 1)`,
      [now, parent.familyId],
    ),
    sql('SELECT day_id, start_min FROM taken_slots WHERE family_id = ? AND day_id IN (SELECT id FROM days WHERE day >= ?)', [
      parent.familyId,
      now,
    ]),
  ]);
  return {
    title: settings.title,
    open: settings.booking_open === 1,
    parentName: parent.name,
    days,
    children: children.map((s) => {
      const names = new Map([[s.is_teacher, s.is_teacher_name], [s.i2a_teacher, s.i2a_teacher_name]]);
      return {
        id: s.id,
        name: `${s.first_name} ${s.last_name}`.trim(),
        firstName: s.first_name,
        classes: [s.is_class, s.i2a_class].filter(Boolean).join(', '),
        visits: visitsFor(s, settings.combined_slots).map((v) => ({ ...v, teacherName: names.get(v.teacherId) })),
        appointments: booked.filter((a) => a.child_id === s.id),
      };
    }),
    taken,
    mine,
  };
}
