import { type Context, Hono } from 'hono';
import * as admin from './admin';
import { login, logout, requireAdmin } from './auth';
import { cancelBooking, createBooking } from './bookings';
import { sendInvite, sendTestEmail } from './email';
import { familyPage, requestCode, requireParent, signIn, signOut } from './families';
import { type Body, UserError } from './input';
import { startMailing, stopMailing } from './mailing';
import { importList, saveFamily } from './roster';

const app = new Hono();
export default app;

async function readBody(c: Context): Promise<Body> {
  // Insisting on JSON also stops other websites from submitting forms to us.
  if (!c.req.header('Content-Type')?.startsWith('application/json')) throw new UserError(415, 'Expected JSON.');
  const body = await c.req.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UserError(400, 'That could not be read.');
  return body as Body;
}

/** Parents always get a secure link, even if the office opened the panel without one. */
const linkFor = (c: Context) => new URL(c.req.url).origin.replace(/^http:(?!\/\/localhost)/, 'https:');

// The pages themselves are served from public/, with their own headers in public/_headers.
app.use('*', async (c, next) => {
  await next();
  c.header('Cache-Control', 'no-store');
  c.header('X-Robots-Tag', 'noindex, nofollow');
});

app.post('/api/family/code', async (c) => {
  await requestCode(c, (await readBody(c)).email);
  return c.json({ ok: true });
});
app.post('/api/family/signin', async (c) => {
  const body = await readBody(c);
  await signIn(c, body.email, body.code);
  return c.json({ ok: true });
});
app.post('/api/family/signout', (c) => {
  signOut(c);
  return c.json({ ok: true });
});
app.get('/api/family', async (c) => c.json(await familyPage(await requireParent(c))));
app.post('/api/family/bookings', async (c) => {
  await createBooking(await requireParent(c), await readBody(c));
  return c.json({ ok: true }, 201);
});
app.delete('/api/family/bookings/:childId{[0-9]+}', async (c) => {
  await cancelBooking({ childId: Number(c.req.param('childId')), parent: await requireParent(c) });
  return c.json({ ok: true });
});

app.post('/api/admin/login', async (c) => {
  await login(c, (await readBody(c)).password);
  return c.json({ ok: true });
});
app.post('/api/admin/logout', (c) => {
  logout(c);
  return c.json({ ok: true });
});

// Every admin route below this line needs a signed-in session.
app.use('/api/admin/*', async (c, next) => {
  await requireAdmin(c);
  await next();
});
app.get('/api/admin/overview', async (c) => c.json(await admin.overview()));
const saves = {
  settings: admin.saveSettings,
  teachers: admin.saveTeacher,
  classes: admin.saveClass,
  days: admin.saveDay,
  blocks: admin.setBlocked,
  absences: admin.setAway,
  families: saveFamily,
};
for (const [name, save] of Object.entries(saves)) {
  app.post(`/api/admin/${name}`, async (c) => {
    await save(await readBody(c));
    return c.json({ ok: true });
  });
}
app.post('/api/admin/test-email', async (c) => {
  await sendTestEmail(await readBody(c));
  return c.json({ ok: true });
});
app.post('/api/admin/invite', async (c) => {
  await sendInvite(await readBody(c), linkFor(c));
  return c.json({ ok: true });
});
app.post('/api/admin/mailing', async (c) => {
  await startMailing(await readBody(c), linkFor(c));
  return c.json({ ok: true });
});
app.delete('/api/admin/mailing', async (c) => {
  await stopMailing();
  return c.json({ ok: true });
});
app.post('/api/admin/import', async (c) => c.json(await importList(await readBody(c))));
app.delete('/api/admin/bookings/:id{[0-9]+}', async (c) => {
  await cancelBooking({ bookingId: Number(c.req.param('id')) });
  return c.json({ ok: true });
});
for (const table of ['teachers', 'classes', 'days'] as const) {
  app.delete(`/api/admin/${table}/:id{[0-9]+}`, async (c) => {
    await admin.remove(table, Number(c.req.param('id')));
    return c.json({ ok: true });
  });
}

app.notFound((c) => c.text('Page not found.', 404));
app.onError((error, c) => {
  if (error instanceof UserError) return c.json({ error: error.message }, error.status);
  console.error(error);
  return c.json({ error: 'Something went wrong. Please try again.' }, 500);
});
