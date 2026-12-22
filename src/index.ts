import { Hono } from 'hono';
import { app } from './app';
import { migrate } from './db';

let ready = false;

const server = new Hono();
server.get('/health', (c) => c.json({ ready }, ready ? 200 : 503));
server.use('*', async (c, next) => {
  if (!ready) return c.text('Starting up, please refresh in a few seconds.', 503);
  await next();
});
server.route('/', app);
server.notFound((c) => c.text('Page not found.', 404));

const port = Number(Bun.env.PORT || 3000);
Bun.serve({ port, fetch: server.fetch });
console.log(`Listening on ${port}`);

// On Railway the database can start after this service, so keep trying for a while.
for (let attempt = 1; !ready; attempt++) {
  try {
    await migrate();
    ready = true;
    console.log('Ready');
  } catch (error) {
    console.error(`Startup attempt ${attempt} failed: ${(error as Error).message}`);
    if (attempt === 30) process.exit(1);
    await Bun.sleep(5000);
  }
}
