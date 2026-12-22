import { afterAll, beforeAll, beforeEach, expect, test } from 'bun:test';
import mysql from 'mysql2/promise';

// These tests empty the database they run on, so they only ever use one of their own.
const url = new URL(Bun.env.TEST_MYSQL_URL || 'mysql://root@127.0.0.1:3306/consultations_test');
if (!url.pathname.endsWith('_test')) throw new Error('TEST_MYSQL_URL must name a database ending in _test.');
Bun.env.MYSQL_URL = url.href;
Bun.env.ADMIN_PASSWORD = 'test-password';

const { app } = await import('../src/app');
const { migrate, pool, q, run } = await import('../src/db');

const SHARED = 1;
const ISLAMIC = 2;
const ILM = 3;
const DAY = 1;
const TEN = 600;

async function call(method: string, path: string, body?: unknown, cookie = '') {
  const response = await app.request(path, {
    method,
    headers: { ...(body === undefined ? {} : { 'Content-Type': 'application/json' }), Cookie: cookie },
    body: body === undefined ? undefined : JSON.stringify(body),
  });
  return { status: response.status, data: await response.json(), cookie: response.headers.get('Set-Cookie')?.split(';')[0] ?? '' };
}

let family = 0;
/** A booking request from a new family each time. Classes 1 and 2 share a teacher; 3 and 4 do not. */
function request(shared: boolean, times: number[], extra: object = {}) {
  family++;
  return {
    childName: `Child ${family}`,
    parentName: `Parent ${family}`,
    phone: `07700 9${String(family).padStart(5, '0')}`,
    isClassId: shared ? 1 : 3,
    i2aClassId: shared ? 2 : 4,
    appointments: shared
      ? [{ subject: 'both', dayId: DAY, start: times[0] }]
      : [
          { subject: 'is', dayId: DAY, start: times[0] },
          { subject: 'i2a', dayId: DAY, start: times[1] },
        ],
    ...extra,
  };
}
const book = (body: unknown) => call('POST', '/api/bookings', body);
const signIn = async () => (await call('POST', '/api/admin/login', { password: 'test-password' })).cookie;
const taken = async () => (await call('GET', '/api/availability')).data.taken;

beforeAll(async () => {
  const server = await mysql.createConnection({ uri: new URL('/', url).href });
  await server.query(`DROP DATABASE IF EXISTS \`${url.pathname.slice(1)}\``);
  await server.query(`CREATE DATABASE \`${url.pathname.slice(1)}\``);
  await server.end();
  await migrate();
});
afterAll(() => pool.end());

beforeEach(async () => {
  for (const table of ['bookings', 'taken_slots', 'classes', 'teachers', 'days']) await run(`DELETE FROM ${table}`);
  await run("UPDATE settings SET title = 'Parent Consultations', booking_open = 1, combined_slots = 2");
  await run("INSERT INTO teachers (id, name, room) VALUES (1, 'Shared', 'R1'), (2, 'Islamic', 'R2'), (3, 'Ilm', 'R3')");
  await run("INSERT INTO classes (id, name, subject, teacher_id) VALUES (1, 'A', 'is', 1), (2, 'A', 'i2a', 1), (3, 'B', 'is', 2), (4, 'B', 'i2a', 3)");
  await run("INSERT INTO days (id, day, start_min, end_min) VALUES (1, '2099-01-04', 600, 660), (2, '2020-01-05', 600, 660)");
});

test('one teacher for both subjects gives one visit across two slots in a row', async () => {
  const { status, data } = await book(request(true, [TEN]));
  expect(status).toBe(201);
  expect(await taken()).toEqual([
    { day_id: DAY, teacher_id: SHARED, start_min: 600 },
    { day_id: DAY, teacher_id: SHARED, start_min: 610 },
  ]);
  const booking = (await call('GET', `/api/bookings/${data.token}`)).data;
  expect(booking.appointments).toHaveLength(1);
  expect(booking.appointments[0]).toMatchObject({ subject: 'both', start_min: 600, slots: 2 });
});

test('the office can shorten that visit to one slot', async () => {
  await run('UPDATE settings SET combined_slots = 1');
  expect((await book(request(true, [650]))).status).toBe(201);
  expect(await taken()).toHaveLength(1);
});

test('different teachers give two separate slots', async () => {
  expect((await book(request(false, [600, 630]))).status).toBe(201);
  expect(await taken()).toEqual([
    { day_id: DAY, teacher_id: ISLAMIC, start_min: 600 },
    { day_id: DAY, teacher_id: ILM, start_min: 630 },
  ]);
});

test('different teachers cannot be booked at the same time', async () => {
  expect((await book(request(false, [600, 600]))).status).toBe(400);
  expect(await taken()).toHaveLength(0);
});

test('a booked slot cannot be booked again, including half of a double slot', async () => {
  await book(request(true, [610]));
  for (const start of [600, 610, 620]) expect((await book(request(true, [start]))).status).toBe(409);
  expect((await book(request(true, [630]))).status).toBe(201);
});

test('when one of two chosen slots has gone, neither is booked', async () => {
  await book(request(false, [600, 630]));
  expect((await book(request(false, [610, 630]))).status).toBe(409);
  expect(await taken()).toHaveLength(2);
  expect(await q('SELECT id FROM bookings')).toHaveLength(1);
});

test('only one of many parents pressing Confirm together gets the slot', async () => {
  const results = await Promise.all(Array.from({ length: 20 }, () => book(request(true, [TEN]))));
  expect(results.map((r) => r.status).sort()).toEqual([201, ...Array(19).fill(409)]);
  expect(await taken()).toHaveLength(2);
});

test('overlapping double slots requested together never share a slot', async () => {
  const results = await Promise.all([600, 610, 620, 630, 640, 600, 610, 620, 630, 640].map((start) => book(request(true, [start]))));
  const booked = results.filter((r) => r.status === 201).length;
  expect(results.every((r) => r.status === 201 || r.status === 409)).toBe(true);
  expect(booked).toBeGreaterThan(0);
  expect(await taken()).toHaveLength(booked * 2);
});

test('a parent cannot see two teachers at once for two children', async () => {
  await book(request(true, [600], { phone: '07700 900123' }));
  const clash = await book(request(false, [610, 640], { phone: '+44 (0)7700 900123' }));
  expect(clash.status).toBe(409);
  expect(clash.data.error).toContain('another consultation');
  expect((await book(request(false, [620, 640], { phone: '+44 7700 900123' }))).status).toBe(201);
});

test('a child can only be booked once, until the booking is cancelled', async () => {
  const first = request(true, [600]);
  const { data } = await book(first);
  const again = { ...first, childName: first.childName.toUpperCase(), appointments: [{ subject: 'both', dayId: DAY, start: 640 }] };
  expect((await book(again)).status).toBe(409);
  expect((await call('DELETE', `/api/bookings/${data.token}`)).status).toBe(200);
  expect(await taken()).toHaveLength(0);
  expect((await call('GET', `/api/bookings/${data.token}`)).status).toBe(404);
  expect((await book(again)).status).toBe(201);
});

test('times outside the day, off the grid, in the past or on unknown days are refused', async () => {
  for (const start of [590, 605, 650, 660]) expect((await book(request(true, [start]))).status).toBe(400);
  for (const dayId of [2, 99]) {
    expect((await book(request(true, [600], { appointments: [{ subject: 'both', dayId, start: 600 }] }))).status).toBe(400);
  }
});

test('missing details and classes of the wrong subject are refused', async () => {
  for (const extra of [{ childName: ' ' }, { phone: '123' }, { email: 'nope' }, { isClassId: 2 }, { i2aClassId: null }]) {
    expect((await book(request(true, [600], extra))).status).toBe(400);
  }
  expect((await book(request(true, [600], { appointments: [null] }))).status).toBe(409);
});

test('nobody can book while booking is closed', async () => {
  await run('UPDATE settings SET booking_open = 0');
  expect((await book(request(true, [600]))).status).toBe(403);
});

test('the public page never carries family details', async () => {
  const body = request(true, [600], { email: 'secret@example.com', notes: 'private note' });
  await book(body);
  const response = JSON.stringify((await call('GET', '/api/availability')).data);
  for (const secret of [body.childName, body.parentName, body.phone, 'secret@example.com', 'private note']) {
    expect(response).not.toContain(secret);
  }
});

test('admin pages need the right password', async () => {
  expect((await call('GET', '/api/admin/overview')).status).toBe(401);
  expect((await call('POST', '/api/admin/teachers', { name: 'X' })).status).toBe(401);
  expect((await call('DELETE', '/api/admin/bookings/1')).status).toBe(401);
  expect((await call('GET', '/api/admin/overview', undefined, 'consultations_admin=99999999999999.forged')).status).toBe(401);
  expect((await call('POST', '/api/admin/login', { password: 'wrong' })).status).toBe(401);
  expect((await call('GET', '/api/admin/overview', undefined, await signIn())).status).toBe(200);
});

test('the admin overview shows who is coming, and the office can cancel', async () => {
  const cookie = await signIn();
  await book(request(false, [600, 630], { notes: 'Wheelchair access' }));
  const { data } = await call('GET', '/api/admin/overview', undefined, cookie);
  expect(data.appointments).toHaveLength(2);
  expect(data.appointments[0]).toMatchObject({ teacher_name: 'Islamic', room: 'R2', start_min: 600, notes: 'Wheelchair access' });
  expect((await call('DELETE', `/api/admin/bookings/${data.appointments[0].booking_id}`, undefined, cookie)).status).toBe(200);
  expect(await taken()).toHaveLength(0);
});

test('a blocked slot cannot be booked, and a booked slot cannot be blocked or freed by unblocking', async () => {
  const cookie = await signIn();
  const block = (start: number, blocked: boolean) =>
    call('POST', '/api/admin/blocks', { dayId: DAY, teacherId: SHARED, start, blocked }, cookie);
  expect((await block(600, true)).status).toBe(200);
  expect((await book(request(true, [600]))).status).toBe(409);
  expect((await block(600, false)).status).toBe(200);
  expect((await book(request(true, [600]))).status).toBe(201);
  expect((await block(610, true)).status).toBe(409);
  await block(600, false);
  expect(await taken()).toHaveLength(2);
});

test('setup changes that would strand a booking are refused', async () => {
  const cookie = await signIn();
  await book(request(true, [640]));
  const post = (path: string, body: object) => call('POST', `/api/admin/${path}`, body, cookie);
  expect((await post('days', { id: DAY, day: '2099-01-04', start: 600, end: 650 })).status).toBe(409);
  expect((await post('days', { id: DAY, day: '2099-01-11', start: 600, end: 660 })).status).toBe(409);
  expect((await post('days', { id: DAY, day: '2099-01-04', start: 540, end: 720 })).status).toBe(200);
  for (const path of ['teachers/1', 'classes/1', `days/${DAY}`]) {
    expect((await call('DELETE', `/api/admin/${path}`, undefined, cookie)).status).toBe(409);
  }
  expect((await call('DELETE', '/api/admin/days/2', undefined, cookie)).status).toBe(200);
  expect((await post('teachers', { name: 'Shared' })).status).toBe(409);
  expect((await post('classes', { name: 'C', subject: 'is', teacherId: 999 })).status).toBe(409);
});

test('repeated wrong passwords are locked out', async () => {
  const attempt = () =>
    app.request('/api/admin/login', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Real-IP': '203.0.113.9' },
      body: '{"password":"wrong"}',
    });
  for (let i = 0; i < 10; i++) expect((await attempt()).status).toBe(401);
  expect((await attempt()).status).toBe(429);
});
