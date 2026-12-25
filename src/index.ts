import app from './app';
import { sendSome } from './mailing';

export default {
  fetch: app.fetch,
  /** Runs every minute, as set in wrangler.jsonc. */
  scheduled: () => sendSome(),
} satisfies ExportedHandler<Cloudflare.Env>;
