import { applyD1Migrations } from 'cloudflare:test';
import { env } from 'cloudflare:workers';
import { generateSignedCookie } from 'hono/cookie';
import { beforeAll, beforeEach, expect, test, vi } from 'vitest';
import app from '../src/app';
import { timesOn } from '../public/static/common.js';
import { q, run } from '../src/db';
import { sendSome } from '../src/mailing';
import { sendNotices } from '../src/notices';
import { parseCsv } from '../src/roster';
import type { Message } from '../src/smtp';

const SHARED = 1;
const ISLAMIC = 2;
const ILM = 3;
const DAY = 1;
const TEN = 600;

async function call(method: string, path: string, body?: unknown, cookie = '', headers: Record<string, string> = {}) {
  const response = await app.request(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), Cookie: cookie, ...headers },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: (await response.json()) as any, cookie: response.headers.get('Set-Cookie')?.split(';')[0] ?? '' };
}

const FAMILIES = 24;
/** Family n has the email parentn@example.com, a child 100+n with one teacher and a child 200+n with two. */
const emailOf = (family: number) => `parent${family}@example.com`;

/** Every email the portal tried to send, and whether sending works. */
const emails: { to: string; text: string }[] = [];
let sending = true;
vi.mock('../src/smtp', async (original) => {
  const smtp = await original<typeof import('../src/smtp')>();
  return {
    ...smtp,
    sendMail: async ({ to, text }: Message) => {
      emails.push({ to, text });
      if (!sending) throw new smtp.MailError('Too many emails this hour');
    },
  };
});
const askCode = (email: string, ip = '198.51.100.1') =>
  call('POST', '/api/family/code', { email }, '', { 'CF-Connecting-IP': ip });
/** Waits for the email, which is sent after the page has its answer. */
async function codeFor(email: string): Promise<string> {
  const before = emails.length;
  expect((await askCode(email)).status).toBe(200);
  await vi.waitFor(() => expect(emails.length).toBeGreaterThan(before));
  return emails.at(-1)!.text.match(/\d{6}/)![0];
}
const enter = (email: string, code: string) => call('POST', '/api/family/signin', { email, code });
const wrong = (code: string) => String((Number(code) + 1) % 1_000_000).padStart(6, '0');
const cookies: string[] = [];

function request(family: number, shared: boolean, times: number[], extra: object = {}) {
  return {
    childId: (shared ? 100 : 200) + family,
    appointments: shared
      ? [{ subject: 'both', dayId: DAY, start: times[0] }]
      : [
          { subject: 'is', dayId: DAY, start: times[0] },
          { subject: 'i2a', dayId: DAY, start: times[1] },
        ],
    ...extra,
  };
}
const book = (family: number, shared: boolean, times: number[], extra: object = {}) =>
  call('POST', '/api/family/bookings', request(family, shared, times, extra), cookies[family]);
const signIn = async () => (await call('POST', '/api/admin/login', { password: 'test-password' })).cookie;
const taken = () => q('SELECT DISTINCT day_id, teacher_id, start_min / 10 * 10 AS start_min FROM taken_slots ORDER BY teacher_id, start_min');

beforeAll(() => applyD1Migrations(env.DB, env.TEST_MIGRATIONS));

beforeEach(async () => {
  for (const table of ['login_failures', 'login_codes', 'code_requests', 'invites', 'invite_queue', 'notices', 'bookings', 'taken_slots', 'children', 'families', 'classes', 'teachers', 'days']) await run(`DELETE FROM ${table}`);
  await run("UPDATE settings SET title = 'Parent Consultations', booking_open = 1, single_minutes = 10, combined_minutes = 20");
  await run("INSERT INTO teachers (id, name, room) VALUES (1, 'Shared', 'R1'), (2, 'Islamic', 'R2'), (3, 'Ilm', 'R3')");
  await run("INSERT INTO classes (id, name, subject, teacher_id) VALUES (1, 'A', 'is', 1), (2, 'A', 'i2a', 1), (3, 'B', 'is', 2), (4, 'B', 'i2a', 3)");
  await run("INSERT INTO days (id, day, start_min, end_min) VALUES (1, '2099-01-04', 600, 660), (2, '2020-01-05', 600, 660)");
  const [{ secret }] = await q<{ secret: string }>('SELECT session_secret AS secret FROM settings');
  for (let n = 1; n <= FAMILIES; n++) {
    await run('INSERT INTO families (id, token) VALUES (?, ?)', [n, `token-${n}`]);
    await run("INSERT INTO contacts VALUES (?, 1, ?, ?, '', ?)", [n, `Parent ${n}`, `07700 90${String(n).padStart(4, '0')}`, emailOf(n)]);
    await run("INSERT INTO children (id, school_id, first_name, last_name, family_id, is_class_id, i2a_class_id) VALUES (?, ?, ?, 'One', ?, 1, 2), (?, ?, ?, 'Two', ?, 3, 4)", [
      100 + n, `A${n}`, `Kid${n}`, n, 200 + n, `B${n}`, `Kid${n}`, n,
    ]);
    cookies[n] = (await generateSignedCookie('consultations_family', emailOf(n), secret)).split(';')[0];
  }
  await run('UPDATE mailing SET active = 0, paused_until = 0');
  emails.length = 0;
  sending = true;
});

test('one teacher for both subjects gives one visit across two slots in a row', async () => {
  expect((await book(1, true, [TEN])).status).toBe(201);
  expect(await taken()).toEqual([
    { day_id: DAY, teacher_id: SHARED, start_min: 600 },
    { day_id: DAY, teacher_id: SHARED, start_min: 610 },
  ]);
  const page = (await call('GET', '/api/family', undefined, cookies[1])).data;
  const child = page.children.find((s: { id: number }) => s.id === 101);
  expect(child.appointments).toHaveLength(1);
  expect(child.appointments[0]).toMatchObject({ subject: 'both', start_min: 600, minutes: 20 });
});

test('the office can shorten that visit to one slot', async () => {
  await run('UPDATE settings SET combined_minutes = 10');
  expect((await book(1, true, [650])).status).toBe(201);
  expect(await taken()).toHaveLength(1);
});

test('different teachers give two separate slots', async () => {
  expect((await book(1, false, [600, 630])).status).toBe(201);
  expect(await taken()).toEqual([
    { day_id: DAY, teacher_id: ISLAMIC, start_min: 600 },
    { day_id: DAY, teacher_id: ILM, start_min: 630 },
  ]);
});

test('different teachers cannot be booked at the same time', async () => {
  expect((await book(1, false, [600, 600])).status).toBe(400);
  expect(await taken()).toHaveLength(0);
});

test('a booked slot cannot be booked again, including half of a double slot', async () => {
  await book(1, true, [610]);
  for (const start of [600, 610, 620]) expect((await book(2, true, [start])).status).toBe(409);
  expect((await book(2, true, [630])).status).toBe(201);
});

test('when one of two chosen slots has gone, neither is booked', async () => {
  await book(1, false, [600, 630]);
  expect((await book(2, false, [610, 630])).status).toBe(409);
  expect(await taken()).toHaveLength(2);
  expect(await q('SELECT id FROM bookings')).toHaveLength(1);
});

test('only one of many parents pressing Confirm together gets the slot', async () => {
  const results = await Promise.all(Array.from({ length: 20 }, (_, i) => book(i + 1, true, [TEN])));
  expect(results.map((r) => r.status).sort()).toEqual([201, ...Array(19).fill(409)]);
  expect(await taken()).toHaveLength(2);
});

test('overlapping double slots requested together never share a slot', async () => {
  const results = await Promise.all([600, 610, 620, 630, 640, 600, 610, 620, 630, 640].map((start, i) => book(i + 1, true, [start])));
  const booked = results.filter((r) => r.status === 201).length;
  expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
  expect(booked).toBeGreaterThan(0);
  expect(await taken()).toHaveLength(booked * 2);
});

test('a parent cannot see two teachers at once for two children', async () => {
  await book(1, true, [600]);
  const clash = await book(1, false, [610, 640]);
  expect(clash.status).toBe(409);
  expect(clash.data.error).toContain('another consultation');
  expect((await book(1, false, [620, 640])).status).toBe(201);
});

test('a child can only be booked once, until the booking is cancelled', async () => {
  await book(1, true, [600]);
  expect((await book(1, true, [640])).status).toBe(409);
  expect((await call('DELETE', '/api/family/bookings/101', undefined, cookies[1])).status).toBe(200);
  expect(await taken()).toHaveLength(0);
  expect((await book(1, true, [640])).status).toBe(201);
});

test('times outside the day, between minutes, in the past or on unknown days are refused', async () => {
  for (const start of [590, 605.5, 650, 660]) expect((await book(1, true, [start])).status).toBe(400);
  for (const dayId of [2, 99]) {
    expect((await book(1, true, [600], { appointments: [{ subject: 'both', dayId, start: 600 }] })).status).toBe(400);
  }
  expect((await book(1, true, [600], { appointments: [null] })).status).toBe(409);
});

test('nobody can book while booking is closed', async () => {
  await run('UPDATE settings SET booking_open = 0');
  expect((await book(1, true, [600])).status).toBe(403);
});

test('a child with one subject needs one slot, and a class without a teacher cannot be booked', async () => {
  await run('UPDATE children SET i2a_class_id = NULL WHERE id = 201');
  expect((await book(1, false, [600], { appointments: [{ subject: 'is', dayId: DAY, start: 600 }] })).status).toBe(201);
  await run('UPDATE classes SET teacher_id = NULL WHERE id = 4');
  expect((await book(2, false, [610, 620])).status).toBe(409);
});

test('a parent sees their own children only, and nothing about who took other slots', async () => {
  await book(2, true, [600], { notes: 'private note' });
  const { data } = await call('GET', '/api/family', undefined, cookies[1]);
  expect(data.children.map((s: { id: number }) => s.id).sort()).toEqual([101, 201]);
  expect(data.taken).toHaveLength(20);
  expect(data.mine).toHaveLength(0);
  const page = JSON.stringify(data);
  for (const secret of ['Kid2', 'Parent 2', '900002', emailOf(2), 'private note', 'token-']) expect(page).not.toContain(secret);
});

test('a parent cannot book or cancel for another family’s child', async () => {
  expect((await book(1, true, [600], { childId: 102 })).status).toBe(404);
  expect(await taken()).toHaveLength(0);
  await book(2, true, [600]);
  expect((await call('DELETE', '/api/family/bookings/102', undefined, cookies[1])).status).toBe(404);
  expect(await taken()).toHaveLength(2);
});

test('nothing is shown without signing in', async () => {
  expect((await call('GET', '/api/family')).status).toBe(401);
  expect((await call('POST', '/api/family/bookings', request(1, true, [600]))).status).toBe(401);
  expect((await call('DELETE', '/api/family/bookings/101')).status).toBe(401);
  const forged = encodeURIComponent(emailOf(1));
  expect((await call('GET', '/api/family', undefined, `consultations_family=${forged}`)).status).toBe(401);
  expect((await call('GET', '/api/family', undefined, `consultations_family=${forged}.${'A'.repeat(43)}%3D`)).status).toBe(401);
});

test('a parent signs in with their email address and the code sent to it, once', async () => {
  const code = await codeFor(' Parent1@Example.com ');
  expect(code).toMatch(/^\d{6}$/);
  expect(emails).toEqual([{ to: emailOf(1), text: expect.stringContaining(code) }]);
  expect(emails[0].text).toContain('not monitored. If you have any questions, please email info@hikmahmk.org.uk.');
  expect(JSON.stringify(await q('SELECT * FROM login_codes'))).not.toContain(code);
  // The code only opens the family it was sent to.
  expect((await enter(emailOf(2), code)).status).toBe(401);
  expect((await enter(emailOf(1), wrong(code))).status).toBe(401);
  const signedIn = await enter('PARENT1@example.com', code);
  expect(signedIn.status).toBe(200);
  const page = (await call('GET', '/api/family', undefined, signedIn.cookie)).data;
  expect(page.parentName).toBe('Parent 1');
  expect(page.children.map((s: { id: number }) => s.id)).toEqual([101, 201]);
  expect((await enter(emailOf(1), code)).status).toBe(401);
});

test('a code sent twice at the same moment signs in only once', async () => {
  const code = await codeFor(emailOf(1));
  const results = await Promise.all([1, 2, 3].map(() => enter(emailOf(1), code)));
  expect(results.map((r) => r.status).sort()).toEqual([200, 401, 401]);
});

test('an address the school does not have gets the same answer and no email', async () => {
  const known = await askCode(emailOf(1));
  const unknown = await askCode('nobody@example.com');
  expect([unknown.status, unknown.data]).toEqual([known.status, known.data]);
  await vi.waitFor(() => expect(emails).toHaveLength(1));
  await new Promise((done) => setTimeout(done, 100));
  expect(emails.map((e) => e.to)).toEqual([emailOf(1)]);
  expect((await enter('nobody@example.com', '123456')).data).toEqual((await enter(emailOf(1), '123456')).data);
  for (const address of ['', 'parent1', 'a@b', 'a b@example.com', 'a@example.com,b@example.com']) expect((await askCode(address)).status).toBe(400);
});

test('guessing a code stops after five tries, even when sent all at once', async () => {
  const code = await codeFor(emailOf(1));
  await Promise.all(Array.from({ length: 20 }, () => enter(emailOf(1), wrong(code))));
  expect(await q('SELECT tries FROM login_codes')).toEqual([{ tries: 5 }]);
  expect((await enter(emailOf(1), code)).status).toBe(401);
  // A new code works again.
  expect((await enter(emailOf(1), await codeFor(emailOf(1)))).status).toBe(200);
});

test('a code runs out after ten minutes', async () => {
  const code = await codeFor(emailOf(1));
  await run('UPDATE login_codes SET expires_at = expires_at - 600000');
  expect((await enter(emailOf(1), code)).status).toBe(401);
});

test('one address gets a few codes only, whether or not it is listed', async () => {
  for (const email of [emailOf(1), 'nobody@example.com']) {
    const statuses = (await Promise.all(Array.from({ length: 10 }, (_, i) => askCode(email, `198.51.100.${i}`)))).map((r) => r.status);
    expect(statuses.filter((status) => status === 200)).toHaveLength(3);
    expect(statuses.filter((status) => status === 429)).toHaveLength(7);
  }
  await vi.waitFor(() => expect(emails).toHaveLength(3));
  // Later the same day there are more, up to eight in all.
  for (const total of [6, 8]) {
    await run('UPDATE code_requests SET at = at - 1000000');
    await Promise.all(Array.from({ length: 5 }, () => askCode(emailOf(1))));
    await vi.waitFor(() => expect(emails).toHaveLength(total));
  }
  expect((await askCode(emailOf(2))).status).toBe(200);
});

test('one place cannot ask for codes without end', async () => {
  await run("WITH RECURSIVE n(i) AS (SELECT 1 UNION ALL SELECT i + 1 FROM n WHERE i < 100) INSERT INTO code_requests (email, ip, at) SELECT 'x' || i, '198.51.100.1', ? FROM n", [Date.now()]);
  expect((await askCode(emailOf(1))).status).toBe(429);
  expect((await askCode(emailOf(1), '198.51.100.2')).status).toBe(200);
});

test('the office can send a test email, and is told why if it fails', async () => {
  const testEmail = async (email: string, cookie = '') => call('POST', '/api/admin/test-email', { email }, cookie);
  expect((await testEmail('office@example.com')).status).toBe(401);
  const cookie = await signIn();
  expect((await testEmail('office', cookie)).status).toBe(400);
  expect(emails).toEqual([]);
  expect((await testEmail('office@example.com', cookie)).status).toBe(200);
  expect(emails).toEqual([{ to: 'office@example.com', text: expect.stringContaining('This is a test') }]);
  sending = false;
  const failed = await testEmail('office@example.com', cookie);
  sending = true;
  expect(failed).toMatchObject({ status: 502, data: { error: 'Too many emails this hour' } });
});

test('the office emails a parent the link, and sees who has been emailed', async () => {
  const invite = (familyId: number, email: string, cookie = '') => call('POST', '/api/admin/invite', { familyId, email }, cookie);
  expect((await invite(1, emailOf(1))).status).toBe(401);
  const cookie = await signIn();
  const invitedAt = async () => (await call('GET', '/api/admin/overview', undefined, cookie)).data.families.map((f: any) => f.contacts[0].invited_at);
  // Not another family's address, nor one the school does not have.
  for (const email of [emailOf(2), 'nobody@example.com']) expect((await invite(1, email, cookie)).status).toBe(409);
  sending = false;
  expect(await invite(1, emailOf(1), cookie)).toMatchObject({ status: 502, data: { error: 'Too many emails this hour' } });
  sending = true;
  expect((await invitedAt()).every((at: unknown) => at === null)).toBe(true);

  emails.length = 0;
  expect((await invite(1, emailOf(1).toUpperCase(), cookie)).status).toBe(200);
  expect(emails).toEqual([{ to: emailOf(1), text: expect.stringMatching(/Parent 1,[^]*http:\/\/localhost\n[^]*parent1@example\.com[^]*not monitored\.[^]*info@hikmahmk\.org\.uk/) }]);
  const [first, ...others] = await invitedAt();
  expect(first).toBeGreaterThan(Date.now() - 60_000);
  expect(others.every((at: unknown) => at === null)).toBe(true);
});

test('emailing all parents goes a few at a time, once each, and can be stopped', async () => {
  const start = (hourlyLimit: number, cookie = '') => call('POST', '/api/admin/mailing', { hourlyLimit }, cookie);
  expect((await start(500)).status).toBe(401);
  const cookie = await signIn();
  const mailing = async () => (await call('GET', '/api/admin/overview', undefined, cookie)).data.mailing;
  const hourLater = () => run('UPDATE invites SET at = at - 3600000');
  expect((await start(9999, cookie)).status).toBe(400);
  await sendSome();
  expect(emails).toHaveLength(0);

  // One parent already has the link, and one has no child left at the school.
  await call('POST', '/api/admin/invite', { familyId: 1, email: emailOf(1) }, cookie);
  await run('UPDATE children SET active = 0 WHERE family_id = 2');
  await hourLater();
  emails.length = 0;
  expect((await start(50, cookie)).status).toBe(200);
  expect(await mailing()).toMatchObject({ active: 1, total: FAMILIES - 2, left: FAMILIES - 2 });
  // Two runs at once share the work, and the limit of 50 allows only a few in a row.
  await Promise.all([sendSome(), sendSome()]);
  await sendSome();
  expect(emails.length).toBeGreaterThanOrEqual(4);
  expect(emails.length).toBeLessThanOrEqual(8);
  expect(emails[0].text).toMatch(/Parent (\d+),[^]*Kid\1[^]*http:\/\/localhost\n/);

  // Sign-in codes count towards the limit too.
  await hourLater();
  const before = emails.length;
  await run("INSERT INTO code_requests (email, ip, at) SELECT 'x', 'y', ? FROM json_each(?)", [Date.now(), JSON.stringify(Array(40).fill(0))]);
  await sendSome();
  expect(emails).toHaveLength(before);
  await run('DELETE FROM code_requests');

  // Stopping and starting again emails only the rest.
  expect((await call('DELETE', '/api/admin/mailing', undefined, cookie)).status).toBe(200);
  await sendSome();
  expect(emails).toHaveLength(before);
  await start(500, cookie);
  await start(500, cookie);
  for (let i = 0; i < 6; i++) { await sendSome(); await hourLater(); }
  expect(emails.map((e) => e.to).sort()).toEqual(Array.from({ length: FAMILIES - 2 }, (_, i) => emailOf(i + 3)).sort());
  expect(await mailing()).toMatchObject({ active: 0, left: 0, failed: [] });
  expect((await start(500, cookie)).status).toBe(409);
});

test('an email that fails pauses the rest, and is given up after three tries', async () => {
  const cookie = await signIn();
  await run('DELETE FROM contacts WHERE family_id > 1');
  await call('POST', '/api/admin/mailing', { hourlyLimit: 200 }, cookie);
  const mailing = async () => (await call('GET', '/api/admin/overview', undefined, cookie)).data.mailing;
  sending = false;
  await sendSome();
  await sendSome();
  expect(emails).toHaveLength(1);
  expect(await mailing()).toMatchObject({ active: 1, left: 1, error: 'Too many emails this hour' });
  for (let i = 0; i < 4; i++) { await run('UPDATE mailing SET paused_until = 0'); await sendSome(); }
  expect(emails).toHaveLength(3);
  expect(await mailing()).toMatchObject({ active: 0, left: 0, failed: [emailOf(1)] });
  sending = true;
  await call('POST', '/api/admin/mailing', { hourlyLimit: 200 }, cookie);
  await sendSome();
  expect(emails).toHaveLength(4);
  expect(await mailing()).toMatchObject({ active: 0, failed: [] });
});

test('a notice is sent once, when it is due, and tried again if it fails', async () => {
  const add = (family: number, sendAfter = 0) =>
    run("INSERT INTO notices (email, name, subject, body, link, send_after) VALUES (?, ?, 'New time', 'One <b>\n\nTwo', 'https://example.com', ?)", [emailOf(family), `Parent ${family}`, sendAfter]);
  await add(1);
  await add(2);
  await add(3, Date.now() + 60_000);
  sending = false;
  await sendNotices();
  expect(emails).toHaveLength(1);
  expect(await q('SELECT tries, sending_at, sent_at, error FROM notices WHERE id = (SELECT MIN(id) FROM notices)')).toEqual([{ tries: 1, sending_at: 0, sent_at: 0, error: 'Too many emails this hour' }]);
  sending = true;
  emails.length = 0;
  await Promise.all([sendNotices(), sendNotices()]);
  expect(emails.map((m) => m.to)).toEqual([emailOf(2)]);
  await run('UPDATE notices SET send_after = 0');
  await sendNotices();
  await sendNotices();
  expect(emails.map((m) => m.to)).toEqual([emailOf(2), emailOf(1), emailOf(3)]);
  expect(emails[0].text).toContain('Assalamu alaikum Parent 2,\n\nOne <b>\n\nTwo\n\nhttps://example.com');
});

test('teachers are emailed when a visit is booked or cancelled', async () => {
  await run("UPDATE teachers SET email = lower(name) || '@school.example' WHERE id IN (?, ?)", [SHARED, ISLAMIC]);
  expect((await book(1, true, [600], { notes: 'Grandparent <b>too</b>' })).status).toBe(201);
  await vi.waitFor(() => expect(emails).toHaveLength(1));
  expect(emails[0].to).toBe('shared@school.example');
  for (const words of ['Shared,', '4 January, 10:00 to 10:20', 'Islamic Studies (A) and Ilm to Amal (A)', 'Room: R1', 'Parent 1', 'Grandparent <b>too</b>']) expect(emails[0].text).toContain(words);
  // Of two different teachers, only the one with an address is emailed.
  expect((await book(1, false, [620, 630])).status).toBe(201);
  await vi.waitFor(() => expect(emails).toHaveLength(2));
  expect(emails[1]).toEqual({ to: 'islamic@school.example', text: expect.stringContaining('10:20 to 10:30') });
  // A booking that is refused tells nobody.
  expect((await book(2, true, [600])).status).toBe(409);

  expect((await call('DELETE', '/api/family/bookings/101', undefined, cookies[1])).status).toBe(200);
  expect((await call('DELETE', '/api/family/bookings/101', undefined, cookies[1])).status).toBe(404);
  await vi.waitFor(() => expect(emails).toHaveLength(3));
  expect(emails[2]).toEqual({ to: 'shared@school.example', text: expect.stringContaining('has been cancelled') });
});

test('a booking stands when the teacher cannot be emailed, and the office can see it', async () => {
  await run("UPDATE teachers SET email = 'shared@school.example' WHERE id = ?", [SHARED]);
  sending = false;
  expect((await book(1, true, [600])).status).toBe(201);
  const cookie = await signIn();
  const visits = async () => (await call('GET', '/api/admin/overview', undefined, cookie)).data.appointments;
  await vi.waitFor(async () => expect(await visits()).toMatchObject([{ email_failed: 1 }]));
  sending = true;
  expect(await taken()).toHaveLength(2);
});

test('the office is told when emails are not going out', async () => {
  sending = false;
  await codeFor(emailOf(1));
  const cookie = await signIn();
  await vi.waitFor(async () => expect((await call('GET', '/api/admin/overview', undefined, cookie)).data.failedEmails).toBe(1));
});

test('either parent can sign in, and an address taken off the list is signed out', async () => {
  await run("INSERT INTO contacts VALUES (1, 2, 'Other parent', '', '07700 905555', 'Other@example.com')");
  const other = await enter('other@example.com', await codeFor('other@example.com'));
  expect((await call('GET', '/api/family', undefined, other.cookie)).data.parentName).toBe('Other parent');
  await run('DELETE FROM contacts WHERE family_id = 1 AND position = 2');
  expect((await call('GET', '/api/family', undefined, other.cookie)).status).toBe(401);
  expect((await call('GET', '/api/family', undefined, cookies[1])).status).toBe(200);
});

test('an address listed for two families sees and books for both', async () => {
  await run("INSERT INTO contacts VALUES (2, 2, 'Grandparent', '', '', ?)", [emailOf(1)]);
  const page = (await call('GET', '/api/family', undefined, cookies[1])).data;
  expect(page.children.map((s: { id: number }) => s.id).sort()).toEqual([101, 102, 201, 202]);
  expect((await book(1, true, [600], { childId: 102 })).status).toBe(201);
  expect(await q('SELECT DISTINCT family_id FROM taken_slots')).toEqual([{ family_id: 2 }]);
  expect((await call('DELETE', '/api/family/bookings/102', undefined, cookies[1])).status).toBe(200);
});

const LIST = `ID,Name,Surname,Classes,Teachers,Contact 1 (main),C1 Email,C1 Address,C1 Tel,C1 Mob,C1 Mob2,Contact 2,C2 Mob
10,Aisha,Khan,"is 1, I2A7","Teacher X, Teacher Y","Khan, Sara",sara@example.com,"1 Road
Town",,7700900101,,Ali Khan,+44 7700 900102
11,Bilal,Khan,"IS1, I2A 7","Teacher X, Teacher Y","Khan, Sara",SARA@example.com,,,07700 900101,,,
12,"Zoë ""Zo""",Lee,IS1,Teacher X,Pat Lee,not-an-email,,,123,,,
`;

test('spreadsheet rows keep quotes, commas and line breaks', () => {
  expect(parseCsv('\ufeffa,"b ""c"", d\ne"\r\n\r\nf,')).toEqual([['a', 'b "c", d\ne'], ['f', '']]);
});

test('importing the student list is checked first, then groups brothers and sisters', async () => {
  const cookie = await signIn();
  const check = await call('POST', '/api/admin/import', { csv: LIST }, cookie);
  expect(check.data).toMatchObject({ children: 3, families: 2 });
  expect(check.data.leaving).toHaveLength(FAMILIES * 2);
  expect(check.data.problems.join()).toContain('no email address');
  expect(await q("SELECT id FROM children WHERE school_id = '10'")).toHaveLength(0);

  expect((await call('POST', '/api/admin/import', { csv: LIST, apply: true }, cookie)).status).toBe(200);
  const { data } = await call('GET', '/api/admin/overview', undefined, cookie);
  expect(data.families).toHaveLength(2);
  const khan = data.families.find((f: { children: unknown[] }) => f.children.length === 2);
  expect(khan.contacts.map((k: { mobile: string }) => k.mobile)).toEqual(['07700 900101', '07700 900102']);
  expect(data.classes.map((c: { name: string }) => c.name)).toEqual(expect.arrayContaining(['IS1', 'I2A 7']));
  expect(await q("SELECT s.first_name, i.name AS is_class, ti.name AS is_teacher, m.name AS i2a_class, tm.name AS i2a_teacher FROM children s JOIN classes i ON i.id = s.is_class_id JOIN teachers ti ON ti.id = i.teacher_id LEFT JOIN classes m ON m.id = s.i2a_class_id LEFT JOIN teachers tm ON tm.id = m.teacher_id WHERE s.school_id IN ('10', '12') ORDER BY s.school_id")).toEqual([
    { first_name: 'Aisha', is_class: 'IS1', is_teacher: 'Teacher X', i2a_class: 'I2A 7', i2a_teacher: 'Teacher Y' },
    { first_name: 'Zoë "Zo"', is_class: 'IS1', is_teacher: 'Teacher X', i2a_class: null, i2a_teacher: null },
  ]);
  expect((await call('POST', '/api/family/signin', { email: 'sara@example.com', code: await codeFor('sara@example.com') })).status).toBe(200);
  // Children who left can no longer be seen or booked by their parents.
  expect((await call('GET', '/api/family', undefined, cookies[1])).data.children).toHaveLength(0);
  expect((await book(1, true, [600])).status).toBe(404);
});

test('importing again keeps links, bookings and children, and follows changed details', async () => {
  const cookie = await signIn();
  const load = (csv: string) => call('POST', '/api/admin/import', { csv, apply: true }, cookie);
  await load(LIST);
  const before = await q("SELECT s.id, f.token FROM children s JOIN families f ON f.id = s.family_id WHERE school_id = '10'");
  await load(LIST.replaceAll(/sara@example.com/gi, 'new@example.com').replace('Aisha', 'Aishah'));
  expect(await q("SELECT s.id, f.token FROM children s JOIN families f ON f.id = s.family_id WHERE school_id = '10' AND first_name = 'Aishah'")).toEqual(before);
  expect(await q('SELECT id FROM children WHERE active = 1')).toHaveLength(3);
  expect((await call('POST', '/api/admin/import', { csv: 'a,b\n1,2' }, cookie)).status).toBe(400);
});

test('a whole school can be imported in one go', async () => {
  const rows = Array.from({ length: 1000 }, (_, n) => `L${n},Child${n},Family${n >> 1},"IS${n % 20}, I2A ${n % 20}","T A${'abcdefghij'[n % 10]}, T B${'abcdefghij'[n % 10]}",Parent ${n >> 1},p${n >> 1}@example.com,07700 90${String(n >> 1).padStart(4, '0')}`);
  const csv = ['ID,Name,Surname,Classes,Teachers,Contact 1,C1 Email,C1 Mob', ...rows].join('\n');
  const result = await call('POST', '/api/admin/import', { csv, apply: true }, await signIn());
  expect(result.data).toMatchObject({ children: 1000, families: 500, problems: [] });
  expect(await q('SELECT COUNT(*) AS n FROM contacts k JOIN children s ON s.family_id = k.family_id WHERE s.active = 1')).toEqual([{ n: 1000 }]);
});

test('the office can add and edit a family by hand', async () => {
  const cookie = await signIn();
  const save = (body: object) => call('POST', '/api/admin/families', body, cookie);
  const parent = { name: 'New Parent', mobile: '+447700905678', email: 'new@example.com' };
  const child = { firstName: 'New', lastName: 'Child', schoolId: 'N1', isClassId: 1, i2aClassId: null };
  expect((await save({ contacts: [parent], children: [child] })).status).toBe(200);
  const [{ id, family_id }] = await q<{ id: number; family_id: number }>("SELECT id, family_id FROM children WHERE school_id = 'N1'");
  expect((await save({ contacts: [{ ...parent, mobile: '12' }], children: [child] })).status).toBe(400);
  expect((await save({ contacts: [{ ...parent, email: '' }], children: [child] })).status).toBe(400);
  expect((await save({ contacts: [parent], children: [child] })).status).toBe(409);
  // A child cannot be moved in from another family by sending its number.
  expect((await save({ id: family_id, contacts: [parent], children: [{ ...child, id: 101 }] })).status).toBe(409);
  expect((await save({ id: family_id, contacts: [parent], children: [{ ...child, id, firstName: 'Newer' }] })).status).toBe(200);
  expect(await q('SELECT first_name FROM children WHERE id = ?', [id])).toEqual([{ first_name: 'Newer' }]);
  await book(1, true, [600]);
  expect((await save({ id: 1, contacts: [parent], children: [{ ...child, schoolId: 'B1', id: 201 }] })).status).toBe(409);
});

test('admin pages need the right password', async () => {
  expect((await call('GET', '/api/admin/overview')).status).toBe(401);
  expect((await call('POST', '/api/admin/teachers', { name: 'X' })).status).toBe(401);
  expect((await call('DELETE', '/api/admin/bookings/1')).status).toBe(401);
  expect((await call('POST', '/api/admin/import', { csv: LIST }, cookies[1])).status).toBe(401);
  expect((await call('GET', '/api/admin/overview', undefined, 'consultations_admin=99999999999999.forged')).status).toBe(401);
  expect((await call('POST', '/api/admin/login', { password: 'wrong' })).status).toBe(401);
  expect((await call('GET', '/api/admin/overview', undefined, await signIn())).status).toBe(200);
});

test('the admin overview shows who is coming, and the office can cancel', async () => {
  const cookie = await signIn();
  await book(1, false, [600, 630], { notes: 'Wheelchair access' });
  const { data } = await call('GET', '/api/admin/overview', undefined, cookie);
  expect(data.appointments).toHaveLength(2);
  expect(data.appointments[0]).toMatchObject({ teacher_name: 'Islamic', room: 'R2', start_min: 600, notes: 'Wheelchair access', phone: '07700 900001', outdated: 0 });
  await run('UPDATE classes SET teacher_id = 1 WHERE id = 3');
  const later = (await call('GET', '/api/admin/overview', undefined, cookie)).data;
  expect(later.appointments.map((a: { outdated: number }) => a.outdated)).toEqual([1, 0]);
  expect((await call('DELETE', `/api/admin/bookings/${data.appointments[0].booking_id}`, undefined, cookie)).status).toBe(200);
  expect(await taken()).toHaveLength(0);
});

test('a blocked slot cannot be booked, and a booked slot cannot be blocked or freed by unblocking', async () => {
  const cookie = await signIn();
  const block = (start: number, blocked: boolean) =>
    call('POST', '/api/admin/blocks', { dayId: DAY, teacherId: SHARED, start, minutes: 10, blocked }, cookie);
  expect((await block(600, true)).status).toBe(200);
  expect((await book(1, true, [600])).status).toBe(409);
  expect((await block(600, false)).status).toBe(200);
  expect((await book(1, true, [600])).status).toBe(201);
  expect((await block(610, true)).status).toBe(409);
  await block(600, false);
  expect(await taken()).toHaveLength(2);
});

test('setup changes that would strand a booking are refused', async () => {
  const cookie = await signIn();
  await book(1, true, [640]);
  const post = (path: string, body: object) => call('POST', `/api/admin/${path}`, body, cookie);
  expect((await post('days', { id: DAY, day: '2099-01-04', start: 600, end: 650 })).status).toBe(409);
  expect((await post('days', { id: DAY, day: '2099-01-11', start: 600, end: 660 })).status).toBe(409);
  expect((await post('days', { id: DAY, day: '2099-01-04', start: 540, end: 720 })).status).toBe(200);
  for (const path of ['teachers/1', 'classes/1', `days/${DAY}`]) {
    expect((await call('DELETE', `/api/admin/${path}`, undefined, cookie)).status).toBe(409);
  }
  // A day that has passed can be cleared away with its bookings, ready for next term.
  await run("UPDATE days SET day = '2020-01-12' WHERE id = 1");
  expect((await call('DELETE', '/api/admin/days/1', undefined, cookie)).status).toBe(200);
  expect(await q('SELECT id FROM bookings')).toHaveLength(0);
  expect((await post('teachers', { name: 'Shared' })).status).toBe(409);
  expect((await post('classes', { name: 'C', subject: 'is', teacherId: 999 })).status).toBe(409);
});

test('shortening a day clears the breaks that no longer fit in it', async () => {
  const cookie = await signIn();
  for (const start of [600, 650]) await call('POST', '/api/admin/blocks', { dayId: DAY, teacherId: SHARED, start, blocked: true, minutes: 10 }, cookie);
  const save = (id: number) => call('POST', '/api/admin/days', { id, day: '2099-01-04', start: 600, end: 650 }, cookie);
  expect((await save(DAY)).status).toBe(200);
  expect(await taken()).toEqual([{ day_id: DAY, teacher_id: SHARED, start_min: 600 }]);
  expect((await save(99)).status).toBe(404);
});

test('nobody can be booked during the break', async () => {
  const cookie = await signIn();
  const save = (breakStart: number, breakEnd: number, id: number | null = DAY) =>
    call('POST', '/api/admin/days', { id: id ?? undefined, day: id ? '2099-01-04' : '2099-02-01', start: 600, end: 660, breakStart, breakEnd }, cookie);
  for (const [from, to] of [[620, 0], [0, 630], [630, 620], [600, 620], [640, 660], [625, 640]]) expect((await save(from, to)).status).toBe(400);
  const block = (start: number) => call('POST', '/api/admin/blocks', { dayId: DAY, teacherId: SHARED, start, blocked: true, minutes: 10 }, cookie);
  for (const start of [610, 620]) expect((await block(start)).status).toBe(200);
  expect((await save(620, 640)).status).toBe(200);
  // Only the block outside the break is still needed.
  expect(await taken()).toEqual([{ day_id: DAY, teacher_id: SHARED, start_min: 610 }]);
  expect((await block(630)).status).toBe(400);
  expect((await call('GET', '/api/family', undefined, cookies[1])).data.days[0]).toMatchObject({ break_start: 620, break_end: 640 });

  await run('DELETE FROM taken_slots');
  for (const start of [610, 620, 630]) expect((await book(1, true, [start])).status).toBe(400); // a visit of two slots
  expect((await book(1, true, [600])).status).toBe(201);
  expect((await book(2, true, [640])).status).toBe(201);
  // A break cannot be moved over a booking, and can be taken away again.
  expect((await save(610, 640)).status).toBe(409);
  expect((await save(620, 650)).status).toBe(409);
  expect((await save(0, 0)).status).toBe(200);
  expect((await save(620, 640, null)).status).toBe(200);
});

test('visits of 6 and 10 minutes follow each other without gaps or overlaps', async () => {
  const cookie = await signIn();
  const save = (singleMinutes: unknown, combinedMinutes: unknown) =>
    call('POST', '/api/admin/settings', { title: 'Consultations', open: true, singleMinutes, combinedMinutes }, cookie);
  for (const [single, combined] of [[3, 10], [6, 31], [0, 10], [5.5, 10], ['6', 10]]) expect((await save(single, combined)).status).toBe(400);
  expect((await save(6, 10)).status).toBe(200);

  // Two different teachers, straight after each other.
  expect((await book(1, false, [600, 604])).status).toBe(400);
  expect((await book(1, false, [600, 606])).status).toBe(201);
  // The same family, now with a third teacher.
  for (const start of [596, 602, 610, 601]) expect((await book(1, true, [start])).status).not.toBe(201);
  expect((await book(1, true, [612])).status).toBe(201);
  // Another family overlapping the 10-minute visit at either end, then fitting on both sides.
  for (const start of [604, 620]) expect((await book(2, true, [start])).status).toBe(409);
  expect((await book(2, true, [602])).status).toBe(201);
  expect((await book(3, true, [622])).status).toBe(201);
  expect((await book(4, true, [652])).status).toBe(400);
  const visits = await q('SELECT teacher_id, start_min, minutes FROM appointments ORDER BY teacher_id, start_min');
  expect(visits).toEqual([
    { teacher_id: SHARED, start_min: 602, minutes: 10 },
    { teacher_id: SHARED, start_min: 612, minutes: 10 },
    { teacher_id: SHARED, start_min: 622, minutes: 10 },
    { teacher_id: ISLAMIC, start_min: 600, minutes: 6 },
    { teacher_id: ILM, start_min: 606, minutes: 6 },
  ]);
});

test('a teacher who is away cannot be booked on that day, and the other teacher still can', async () => {
  const cookie = await signIn();
  const away = (teacherId: number, dayId: number, gone: boolean) => call('POST', '/api/admin/absences', { teacherId, dayId, away: gone }, cookie);
  const child = async (id: number) => (await call('GET', '/api/family', undefined, cookies[1])).data.children.find((s: { id: number }) => s.id === id);
  const status = async (id: number) =>
    (await call('GET', '/api/admin/overview', undefined, cookie)).data.families.flatMap((f: any) => f.children).find((s: { id: number }) => s.id === id).status;
  const one = (subject: string, start: number, dayId = DAY) => ({ appointments: [{ subject, dayId, start }] });

  expect((await call('POST', '/api/admin/absences', { teacherId: ILM, dayId: DAY, away: true })).status).toBe(401);
  expect((await away(ILM, 999, true)).status).toBe(409);
  for (const teacher of [ILM, ILM, SHARED]) expect((await away(teacher, DAY, true)).status).toBe(200);

  // The child with one teacher for both has nothing to book, and nobody chases them.
  expect(await child(101)).toMatchObject({ visits: [], unavailable: [{ subject: 'both', teacherName: 'Shared' }] });
  expect(await status(101)).toBe('away');
  expect((await book(1, true, [600])).status).toBe(409);

  // The child with two teachers books the one who is there, and is then done.
  expect(await child(201)).toMatchObject({ visits: [{ subject: 'is' }], unavailable: [{ subject: 'i2a', teacherName: 'Ilm' }] });
  expect(await status(201)).toBe('waiting');
  expect((await book(1, false, [600, 610])).status).toBe(409);
  expect((await book(1, false, [], { ...one('is', 600), notes: 'First' })).status).toBe(201);
  expect(await status(201)).toBe('booked');
  expect((await book(1, false, [], one('is', 610))).status).toBe(409);

  // A second day that the teacher can make offers the missing visit, on that day only, and adds it to the booking.
  await run("INSERT INTO days (id, day, start_min, end_min) VALUES (3, '2099-01-11', 600, 660)");
  expect(await child(201)).toMatchObject({ visits: [{ subject: 'i2a' }], unavailable: [] });
  expect(await status(201)).toBe('waiting');
  expect((await book(1, false, [], one('i2a', 610))).status).toBe(400);
  expect((await book(1, false, [], { ...one('i2a', 610, 3), notes: 'Second' })).status).toBe(201);
  expect(await status(201)).toBe('booked');
  expect(await q('SELECT notes FROM bookings')).toEqual([{ notes: 'First\nSecond' }]);
  expect((await child(201)).appointments).toHaveLength(2);
});

test('marking a teacher as away keeps booked visits and marks them for the office', async () => {
  const cookie = await signIn();
  await book(1, false, [600, 610]);
  const visits = async () => (await call('GET', '/api/admin/overview', undefined, cookie)).data.appointments.map((a: { away: number }) => a.away);
  await call('POST', '/api/admin/absences', { teacherId: ILM, dayId: DAY, away: true }, cookie);
  expect(await visits()).toEqual([0, 1]);
  await call('POST', '/api/admin/absences', { teacherId: ILM, dayId: DAY, away: false }, cookie);
  expect(await visits()).toEqual([0, 0]);
});

test('one of two visits can be booked when the other teacher is full, and the office sees one is missing', async () => {
  const cookie = await signIn();
  const child = async () =>
    (await call('GET', '/api/admin/overview', undefined, cookie)).data.families.flatMap((f: any) => f.children).find((s: { id: number }) => s.id === 201);
  const one = (subject: string, start: number) => ({ appointments: [{ subject, dayId: DAY, start }] });
  expect((await book(1, false, [], { appointments: [] })).status).toBe(409);
  expect((await book(1, false, [], one('both', 600))).status).toBe(409);
  expect((await book(1, false, [], { appointments: [...one('is', 600).appointments, ...one('is', 610).appointments] })).status).toBe(409);
  expect((await book(1, false, [], one('is', 600))).status).toBe(201);
  expect(await child()).toMatchObject({ booked: 1, status: 'waiting' });
  expect((await book(1, false, [], one('i2a', 610))).status).toBe(201);
  expect(await child()).toMatchObject({ booked: 1, status: 'booked' });
});

test('5-minute visits follow each other, also after a longer one booked earlier', async () => {
  await run('UPDATE settings SET single_minutes = 6');
  expect((await book(1, false, [600, 606])).status).toBe(201);
  await run('UPDATE settings SET single_minutes = 5');
  for (const start of [601, 605]) expect((await book(2, false, [start, 620])).status).toBe(409);
  expect((await book(2, false, [606, 601])).status).toBe(201);
  // One minute of overlap is refused, and the next minute is free.
  expect((await book(3, false, [610, 630])).status).toBe(409);
  expect((await book(3, false, [611, 630])).status).toBe(201);
  expect(await q('SELECT start_min, minutes FROM appointments WHERE teacher_id = ? ORDER BY start_min', [ISLAMIC])).toEqual([
    { start_min: 600, minutes: 6 }, { start_min: 606, minutes: 5 }, { start_min: 611, minutes: 5 },
  ]);
});

test('the times shown fill the day around the break and other visits', () => {
  const day = { start_min: 660, end_min: 840, break_start: 720, break_end: 750 };
  const starts = (minutes: number, takenBy: (start: number) => unknown = () => false) =>
    timesOn(day, minutes, takenBy).filter((t: any) => !t.short).map((t: any) => t.start);
  expect(starts(6)).toHaveLength(25);
  expect(starts(10)).toHaveLength(15);
  expect(starts(5)).toHaveLength(30);
  expect(starts(6).slice(8, 12)).toEqual([708, 714, 750, 756]);
  // After a 10-minute visit at 11:06, the next 6-minute one starts at 11:16.
  const visit = { minutes: 10 };
  expect(timesOn(day, 6, (start: number) => start >= 666 && start < 676 && visit).slice(0, 3)).toMatchObject([
    { start: 660, end: 666, by: null }, { start: 666, end: 676, by: visit }, { start: 676, end: 682, by: null },
  ]);
  // Four minutes left between two visits are too short to offer.
  expect(starts(6, (start) => (start >= 660 && start < 670) || (start >= 674 && start < 680)).slice(0, 4)).toEqual([660, 666, 674, 680]);
});

test('sign-in cookies are only sent over https on the real site', async () => {
  const response = await app.request('https://bookings.example.com/api/family/signin', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ email: emailOf(1), code: await codeFor(emailOf(1)) }),
  });
  expect(response.headers.get('Set-Cookie')).toMatch(/; Secure/);
});

test('repeated wrong passwords are locked out, even when sent all at once', async () => {
  const attempt = async (password: string, ip = '203.0.113.9') =>
    (
      await app.request('/api/admin/login', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json', 'CF-Connecting-IP': ip },
        body: JSON.stringify({ password }),
      })
    ).status;
  const statuses = await Promise.all(Array.from({ length: 15 }, () => attempt('wrong')));
  expect(statuses.filter((status) => status === 401)).toHaveLength(10);
  expect(await attempt('test-password')).toBe(429);
  expect(await attempt('test-password', '203.0.113.10')).toBe(200);
});
