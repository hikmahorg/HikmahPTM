// How a parent signs in, and what they are then allowed to see: their own children and nothing else.
import type { Context } from 'hono';
import { getSignedCookie, setSignedCookie } from 'hono/cookie';
import { type Day, getSettings, type Subject, today, visitsFor } from './bookings';
import { q, run, transaction } from './db';
import { UserError } from './input';

const COOKIE = 'consultations_family';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const ATTEMPTS = 5;
const LOCK_MS = 15 * 60 * 1000;
const MAX_LOCK_MS = 24 * 60 * 60 * 1000;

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

  // The row is locked while checking, so many guesses sent at once are still counted one by one.
  const result = await transaction(async (connection) => {
    const [family] = await q<{ id: number; failed_attempts: number; locked_until: number }>(
      'SELECT id, failed_attempts, locked_until FROM families WHERE token = ? FOR UPDATE',
      [token],
      connection,
    );
    if (!family) return new UserError(404, 'This link does not work any more. Please ask the school office for a new one.');
    if (family.locked_until > Date.now()) return new UserError(429, 'Too many wrong tries. Please try again later or contact the school office.');
    const contacts = await q<ContactRow>(
      'SELECT position, mobile, mobile2 FROM contacts WHERE family_id = ? ORDER BY position',
      [family.id],
      connection,
    );
    const contact = contacts.find((k) => [k.mobile, k.mobile2].some((number) => number && number.endsWith(digits)));
    if (!contact) {
      const failed = family.failed_attempts + 1;
      // Every fifth wrong try locks the link, for twice as long each time.
      const lock = failed % ATTEMPTS ? 0 : Math.min(LOCK_MS * 2 ** (failed / ATTEMPTS - 1), MAX_LOCK_MS);
      await run('UPDATE families SET failed_attempts = ?, locked_until = ? WHERE id = ?', [failed, lock && Date.now() + lock, family.id], connection);
      return new UserError(401, 'Those digits do not match the mobile numbers the school has for you. Please try again or contact the school office.');
    }
    await run('UPDATE families SET failed_attempts = 0, locked_until = 0 WHERE id = ?', [family.id], connection);
    return contact.position;
  });
  // Returned rather than thrown above, because throwing would undo the count of wrong tries.
  if (result instanceof UserError) throw result;

  await setSignedCookie(c, COOKIE, `${token}:${result}`, await secret(), {
    path: '/',
    httpOnly: true,
    secure: Bun.env.NODE_ENV === 'production',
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

/** Everything the booking page shows one family. Slots taken by others carry no names. */
export async function familyPage(parent: Parent) {
  const now = today();
  const [settings, days, children, booked] = await Promise.all([
    getSettings(),
    q<Day>('SELECT id, day, start_min, end_min FROM days WHERE day >= ? ORDER BY day', [now]),
    q<ChildRow>(
      `SELECT s.id, s.first_name, s.last_name,
              i.name AS is_class, i.teacher_id AS is_teacher, ti.name AS is_teacher_name,
              m.name AS i2a_class, m.teacher_id AS i2a_teacher, tm.name AS i2a_teacher_name
         FROM children s
         LEFT JOIN classes i ON i.id = s.is_class_id LEFT JOIN teachers ti ON ti.id = i.teacher_id
         LEFT JOIN classes m ON m.id = s.i2a_class_id LEFT JOIN teachers tm ON tm.id = m.teacher_id
        WHERE s.family_id = ? AND s.active = 1 ORDER BY s.first_name, s.last_name`,
      [parent.familyId],
    ),
    q<{ child_id: number; subject: Subject; day: string; start_min: number; slots: number; teacher_name: string; room: string }>(
      `SELECT b.child_id, a.subject, d.day, a.start_min, a.slots, t.name AS teacher_name, t.room
         FROM bookings b JOIN children s ON s.id = b.child_id JOIN appointments a ON a.booking_id = b.id
         JOIN days d ON d.id = a.day_id JOIN teachers t ON t.id = a.teacher_id
        WHERE s.family_id = ? ORDER BY d.day, a.start_min`,
      [parent.familyId],
    ),
  ]);
  const teachers = [...new Set(children.flatMap((s) => [s.is_teacher, s.i2a_teacher]).filter((id) => id !== null))];
  const taken = teachers.length
    ? await q<{ day_id: number; teacher_id: number; start_min: number }>(
        `SELECT s.day_id, s.teacher_id, s.start_min FROM taken_slots s JOIN days d ON d.id = s.day_id
          WHERE d.day >= ? AND s.teacher_id IN (${teachers.map(() => '?').join(', ')})`,
        [now, ...teachers],
      )
    : [];
  const mine = await q<{ day_id: number; start_min: number }>(
    'SELECT s.day_id, s.start_min FROM taken_slots s JOIN days d ON d.id = s.day_id WHERE d.day >= ? AND s.family_id = ?',
    [now, parent.familyId],
  );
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
