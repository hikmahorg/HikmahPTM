import app from './app';
import { sendSome } from './mailing';
import { sendNotices } from './notices';

export default {
  fetch: app.fetch,
  /** Runs every minute, as set in wrangler.jsonc. Notices go first, and a problem with them does not hold up the rest. */
  scheduled: async () => {
    await sendNotices().catch(console.error);
    await sendSome();
  },
} satisfies ExportedHandler<Cloudflare.Env>;
