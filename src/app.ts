import { type Context, Hono } from 'hono';
import { serveStatic } from 'hono/bun';
import * as admin from './admin';
import { login, logout, requireAdmin } from './auth';
import { cancelBooking, createBooking } from './bookings';
import { familyPage, isSignedIn, requireParent, signIn } from './families';
import { type Body, UserError } from './input';
import { importList, newLink, saveFamily } from './roster';

export const app = new Hono();

async function readBody(c: Context): Promise<Body> {
  // Insisting on JSON also stops other websites from submitting forms to us.
  if (!c.req.header('Content-Type')?.startsWith('application/json')) throw new UserError(415, 'Expected JSON.');
  const body = await c.req.json().catch(() => null);
  if (typeof body !== 'object' || body === null || Array.isArray(body)) throw new UserError(400, 'That could not be read.');
  return body as Body;
}

app.use('*', async (c, next) => {
  await next();
  c.header('X-Frame-Options', 'DENY');
  c.header('Referrer-Policy', 'no-referrer');
  c.header('X-Robots-Tag', 'noindex, nofollow');
  // Pages and scripts are re-checked each visit, so a new version reaches everyone at once.
  c.header('Cache-Control', c.req.path.startsWith('/static/brand/') ? 'public, max-age=86400' : 'no-cache');
});

const page = (file: string) => serveStatic({ path: `./public/${file}` });
app.get('/', page('index.html'));
app.get('/admin', page('admin.html'));
app.use('/static/*', serveStatic({ root: './public' }));

app.post('/api/family/session', async (c) => c.json({ signedIn: await isSignedIn(c, (await readBody(c)).token) }));
app.post('/api/family/signin', async (c) => {
  const body = await readBody(c);
  await signIn(c, body.token, body.digits);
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
  families: saveFamily,
  links: newLink,
};
for (const [name, save] of Object.entries(saves)) {
  app.post(`/api/admin/${name}`, async (c) => {
    await save(await readBody(c));
    return c.json({ ok: true });
  });
}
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

app.onError((error, c) => {
  if (error instanceof UserError) return c.json({ error: error.message }, error.status);
  console.error(error);
  return c.json({ error: 'Something went wrong. Please try again.' }, 500);
});
