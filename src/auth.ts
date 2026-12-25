import { env } from 'cloudflare:workers';
import type { Context } from 'hono';
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import { batch, run, sql } from './db';
import { UserError } from './input';

const COOKIE = 'consultations_admin';
const SESSION_SECONDS = 12 * 60 * 60;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

function password(): string {
  if (!env.ADMIN_PASSWORD) throw new UserError(503, 'The admin password has not been set up yet.');
  return env.ADMIN_PASSWORD;
}

/** Browsers drop Secure cookies on plain http, which is only used on a developer's own computer. */
export const isSecure = (c: Context) => new URL(c.req.url).hostname !== 'localhost';

const digest = (value: string) => crypto.subtle.digest('SHA-256', new TextEncoder().encode(value));

/** Compares without revealing, by how long it takes, how much of a guess was right. */
export async function sameText(a: string, b: string): Promise<boolean> {
  return crypto.subtle.timingSafeEqual(await digest(a), await digest(b));
}

export async function login(c: Context, attempt: unknown): Promise<void> {
  const expected = password();
  // Cloudflare sets this header itself, so a visitor cannot choose it.
  const ip = c.req.header('CF-Connecting-IP') ?? 'direct';
  const now = Date.now();
  // Counted as wrong before it is checked, so many guesses sent at once cannot slip past the limit.
  const [, counted] = await batch<[never, { at: number }]>([
    sql('DELETE FROM login_failures WHERE at <= ?', [now - FAILURE_WINDOW_MS]),
    sql('INSERT INTO login_failures (ip, at) SELECT ?1, ?2 WHERE (SELECT COUNT(*) FROM login_failures WHERE ip = ?1) < ?3 RETURNING at', [
      ip,
      now,
      MAX_FAILURES,
    ]),
  ]);
  if (!counted.length) throw new UserError(429, 'Too many wrong passwords. Please try again in 15 minutes.');
  if (typeof attempt !== 'string' || !(await sameText(attempt, expected))) {
    throw new UserError(401, 'That password is not right.');
  }
  await run('DELETE FROM login_failures WHERE ip = ?', [ip]);
  // Sessions are signed with the password, so changing it signs everyone out.
  await setSignedCookie(c, COOKIE, String(now + SESSION_SECONDS * 1000), expected, {
    path: '/',
    httpOnly: true,
    secure: isSecure(c),
    sameSite: 'Strict',
    maxAge: SESSION_SECONDS,
  });
}

export function logout(c: Context): void {
  deleteCookie(c, COOKIE, { path: '/' });
}

export async function requireAdmin(c: Context): Promise<void> {
  const expires = await getSignedCookie(c, password(), COOKIE);
  if (!expires || Number(expires) < Date.now()) throw new UserError(401, 'Please sign in.');
}
