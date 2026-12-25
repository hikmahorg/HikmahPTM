// How a parent signs in, and what they are then allowed to see: their own children and nothing else.
import { waitUntil } from 'cloudflare:workers';
import type { Context } from 'hono';
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import { isSecure, sameText } from './auth';
import { type Absence, bookableVisits, type Day, type Settings, type Subject, today, visitsFor } from './bookings';
import { batch, q, run, sql } from './db';
import { sendCode } from './email';
import { EMAIL, UserError } from './input';

const COOKIE = 'consultations_family';
const SESSION_SECONDS = 30 * 24 * 60 * 60;
const MINUTE = 60 * 1000;
const CODE_LIFE = 10 * MINUTE;
const TRIES_PER_CODE = 5;
/** Codes one address can ask for, so nobody can be flooded with emails. */
const CODES_PER_EMAIL = { quarterHour: 3, day: 8 };
/** Generous, because many parents can share one internet address on school wifi or a phone network. */
const CODES_PER_IP_HOUR = 100;

/** A parent is known by the email address they signed in with. */
export interface Parent {
  email: string;
  name: string;
  phone: string;
}

/** The families an email address belongs to. Nearly always one, but a relative can be listed for two. Takes the address as ?1. */
export const OWN_FAMILIES = '(SELECT family_id FROM contacts WHERE lower(email) = ?1)';

const secret = async () => (await q<{ session_secret: string }>('SELECT session_secret FROM settings'))[0].session_secret;

/** The signed-in parent. Taking an address off the school's list ends its sessions. */
export async function requireParent(c: Context): Promise<Parent> {
  const email = await getSignedCookie(c, await secret(), COOKIE);
  const [contact] = email
    ? await q<{ name: string; mobile: string; mobile2: string }>(
        'SELECT name, mobile, mobile2 FROM contacts WHERE lower(email) = ? ORDER BY family_id, position LIMIT 1',
        [email],
      )
    : [];
  if (!email || !contact) throw new UserError(401, 'Please sign in.');
  return { email, name: contact.name, phone: contact.mobile || contact.mobile2 };
}

export function signOut(c: Context): void {
  deleteCookie(c, COOKIE, { path: '/' });
}

function readEmail(value: unknown): string {
  const email = typeof value === 'string' ? value.trim().toLowerCase() : '';
  if (!EMAIL.test(email) || email.length > 120) throw new UserError(400, 'Please enter your email address, such as name@example.com.');
  return email;
}

async function signCode(email: string, code: string): Promise<string> {
  const encode = (value: string) => new TextEncoder().encode(value);
  const key = await crypto.subtle.importKey('raw', encode(await secret()), { name: 'HMAC', hash: 'SHA-256' }, false, ['sign']);
  const signature = await crypto.subtle.sign('HMAC', key, encode(`code:${email}:${code}`));
  return btoa(String.fromCharCode(...new Uint8Array(signature)));
}

/** Six random digits, each number equally likely. */
function newCode(): string {
  const limit = 4_294_000_000; // the largest multiple of a million that fits, so no code comes up more often
  let [value] = crypto.getRandomValues(new Uint32Array(1));
  while (value >= limit) [value] = crypto.getRandomValues(new Uint32Array(1));
  return String(value % 1_000_000).padStart(6, '0');
}

/**
 * Emails a sign-in code to an address the school has. The answer is the same for any other address,
 * and the email is sent after answering, so nobody can use this to find out whose address is listed.
 */
export async function requestCode(c: Context, value: unknown): Promise<void> {
  const email = readEmail(value);
  const ip = c.req.header('CF-Connecting-IP') ?? 'direct';
  const now = Date.now();
  const [, [request]] = await batch<[never, { id: number }]>([
    sql('DELETE FROM code_requests WHERE at <= ?', [now - 24 * 60 * MINUTE]),
    sql(
      `INSERT INTO code_requests (email, ip, at) SELECT ?1, ?2, ?3
        WHERE (SELECT COUNT(*) FROM code_requests WHERE email = ?1 AND at > ?4) < ?5
          AND (SELECT COUNT(*) FROM code_requests WHERE email = ?1) < ?6
          AND (SELECT COUNT(*) FROM code_requests WHERE ip = ?2 AND at > ?7) < ?8 RETURNING id`,
      [email, ip, now, now - 15 * MINUTE, CODES_PER_EMAIL.quarterHour, CODES_PER_EMAIL.day, now - 60 * MINUTE, CODES_PER_IP_HOUR],
    ),
  ]);
  if (!request) throw new UserError(429, 'Too many codes have been asked for. Please try again later or contact the school office.');
  waitUntil(
    emailCode(email).catch(async (error) => {
      console.error(error);
      await run('UPDATE code_requests SET failed = 1 WHERE id = ?', [request.id]);
    }),
  );
}

async function emailCode(email: string): Promise<void> {
  if (!(await q('SELECT 1 FROM contacts WHERE lower(email) = ? LIMIT 1', [email])).length) return;
  const code = newCode();
  await run(
    `INSERT INTO login_codes (email, signature, expires_at) VALUES (?, ?, ?)
     ON CONFLICT (email) DO UPDATE SET signature = excluded.signature, expires_at = excluded.expires_at, tries = 0`,
    [email, await signCode(email, code), Date.now() + CODE_LIFE],
  );
  await sendCode(email, code);
}

/** Signs a parent in with the code sent to their email address. */
export async function signIn(c: Context, address: unknown, code: unknown): Promise<void> {
  const email = readEmail(address);
  if (typeof code !== 'string' || !/^\d{6}$/.test(code)) throw new UserError(400, 'Please enter the 6 digits from the email.');
  // Counted before it is checked, so many guesses sent at once cannot slip past the limit.
  const [sent] = await q<{ signature: string }>(
    'UPDATE login_codes SET tries = tries + 1 WHERE email = ? AND tries < ? AND expires_at > ? RETURNING signature',
    [email, TRIES_PER_CODE, Date.now()],
  );
  const matches = sent && (await sameText(await signCode(email, code), sent.signature));
  // Deleting it makes sure that a code works once, even if it is sent twice at the same moment.
  if (!matches || !(await run('DELETE FROM login_codes WHERE email = ? AND signature = ?', [email, sent.signature]))) {
    throw new UserError(401, 'That code is not right, or it has run out. Please check it or ask for a new one.');
  }
  await setSignedCookie(c, COOKIE, email, await secret(), {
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
  /** The teacher has been marked as away since this was booked. */
  away: number;
  subject: Subject | 'both';
  day: string;
  start_min: number;
  minutes: number;
  teacher_name: string;
  room: string;
}

/** Everything the booking page shows one family. Slots taken by others carry no names. */
export async function familyPage(parent: Parent) {
  const now = today();
  const [[settings], allDays, absences, children, booked, taken, mine] = await batch<
    [Settings, Day, Absence, ChildRow, BookedRow, { day_id: number; teacher_id: number; start_min: number }, { day_id: number; start_min: number }]
  >([
    sql('SELECT title, booking_open, single_minutes, combined_minutes FROM settings'),
    sql('SELECT id, day, start_min, end_min, break_start, break_end FROM days ORDER BY day'),
    sql('SELECT day_id, teacher_id FROM absences'),
    sql(
      `SELECT s.id, s.first_name, s.last_name,
              i.name AS is_class, i.teacher_id AS is_teacher, ti.name AS is_teacher_name,
              m.name AS i2a_class, m.teacher_id AS i2a_teacher, tm.name AS i2a_teacher_name
         FROM children s
         LEFT JOIN classes i ON i.id = s.is_class_id LEFT JOIN teachers ti ON ti.id = i.teacher_id
         LEFT JOIN classes m ON m.id = s.i2a_class_id LEFT JOIN teachers tm ON tm.id = m.teacher_id
        WHERE s.family_id IN ${OWN_FAMILIES} AND s.active = 1 ORDER BY s.first_name, s.last_name`,
      [parent.email],
    ),
    sql(
      `SELECT b.child_id, a.subject, d.day, a.start_min, a.minutes, t.name AS teacher_name, t.room,
              EXISTS (SELECT 1 FROM absences x WHERE x.day_id = a.day_id AND x.teacher_id = a.teacher_id) AS away
         FROM children s JOIN bookings b ON b.child_id = s.id JOIN appointments a ON a.booking_id = b.id
         JOIN days d ON d.id = a.day_id JOIN teachers t ON t.id = a.teacher_id
        WHERE s.family_id IN ${OWN_FAMILIES} ORDER BY d.day, a.start_min`,
      [parent.email],
    ),
    // Only the teachers these children have.
    sql(
      `SELECT day_id, teacher_id, start_min FROM taken_slots
        WHERE day_id IN (SELECT id FROM days WHERE day >= ?2)
          AND teacher_id IN (SELECT c.teacher_id FROM children s JOIN classes c ON c.id IN (s.is_class_id, s.i2a_class_id)
                              WHERE s.family_id IN ${OWN_FAMILIES} AND s.active = 1)`,
      [parent.email, now],
    ),
    sql(`SELECT day_id, start_min FROM taken_slots WHERE family_id IN ${OWN_FAMILIES} AND day_id IN (SELECT id FROM days WHERE day >= ?2)`, [
      parent.email,
      now,
    ]),
  ]);
  const days = allDays.filter((d) => d.day >= now);
  const teachers = new Set(children.flatMap((s) => [s.is_teacher, s.i2a_teacher]));
  return {
    title: settings.title,
    open: settings.booking_open === 1,
    parentName: parent.name,
    days,
    // Only the teachers these children have.
    away: absences.filter((a) => teachers.has(a.teacher_id) && days.some((d) => d.id === a.day_id)),
    children: children.map((s) => {
      const names = new Map([[s.is_teacher, s.is_teacher_name], [s.i2a_teacher, s.i2a_teacher_name]]);
      const appointments = booked.filter((a) => a.child_id === s.id);
      const { visits, unavailable } = bookableVisits(visitsFor(s, settings), appointments.map((a) => a.subject), allDays, absences);
      return {
        id: s.id,
        name: `${s.first_name} ${s.last_name}`.trim(),
        firstName: s.first_name,
        classes: [s.is_class, s.i2a_class].filter(Boolean).join(', '),
        visits: visits.map((v) => ({ ...v, teacherName: names.get(v.teacherId) })),
        unavailable: unavailable.map((v) => ({ subject: v.subject, teacherName: names.get(v.teacherId) })),
        appointments,
      };
    }),
    taken,
    mine,
  };
}
