import { createHash, timingSafeEqual } from 'node:crypto';
import type { Context } from 'hono';
import { deleteCookie, getSignedCookie, setSignedCookie } from 'hono/cookie';
import { UserError } from './input';

const COOKIE = 'consultations_admin';
const SESSION_SECONDS = 12 * 60 * 60;
const MAX_FAILURES = 10;
const FAILURE_WINDOW_MS = 15 * 60 * 1000;

const failures = new Map<string, number[]>();

function password(): string {
  const value = Bun.env.ADMIN_PASSWORD;
  if (!value) throw new UserError(503, 'The admin password has not been set up yet.');
  return value;
}

const digest = (value: string) => createHash('sha256').update(value).digest();

export async function login(c: Context, attempt: unknown): Promise<void> {
  const expected = password();
  // Railway's proxy sets X-Real-IP itself, so a visitor cannot choose it.
  const ip = c.req.header('X-Real-IP') ?? 'direct';
  const since = Date.now() - FAILURE_WINDOW_MS;
  for (const [key, times] of failures) if (times[times.length - 1] < since) failures.delete(key);
  const recent = (failures.get(ip) ?? []).filter((time) => time > since);
  if (recent.length >= MAX_FAILURES) throw new UserError(429, 'Too many wrong passwords. Please try again in 15 minutes.');
  if (typeof attempt !== 'string' || !timingSafeEqual(digest(attempt), digest(expected))) {
    failures.set(ip, [...recent, Date.now()]);
    throw new UserError(401, 'That password is not right.');
  }
  failures.delete(ip);
  // Sessions are signed with the password, so changing it signs everyone out.
  await setSignedCookie(c, COOKIE, String(Date.now() + SESSION_SECONDS * 1000), expected, {
    path: '/',
    httpOnly: true,
    // Browsers drop Secure cookies on plain http, which is only used in local development.
    secure: Bun.env.NODE_ENV === 'production',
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
