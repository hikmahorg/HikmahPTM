import { q, run } from './db';
import { emailNotice, type Notice } from './email';
import { MailError } from './smtp';

const PER_RUN = 3;
const TRIES = 3;
const PAUSE = 5 * 60 * 1000;

/** Sends the next few notices that are due. */
export async function sendNotices(): Promise<void> {
  for (let i = 0; i < PER_RUN; i++) {
    const now = Date.now();
    // Taking one is a single step, so two runs at once never send the same one. One that never finished may have
    // been sent, so it keeps its `sending_at` and is not tried again.
    const [next] = await q<Notice & { id: number }>(
      `UPDATE notices SET sending_at = ?1, tries = tries + 1 WHERE id = (SELECT id FROM notices
         WHERE sent_at = 0 AND sending_at = 0 AND tries < ${TRIES} AND send_after <= ?1 ORDER BY id LIMIT 1) RETURNING id, email, name, subject, body, link`,
      [now],
    );
    if (!next) return;
    try {
      await emailNotice(next);
    } catch (error) {
      console.error(error);
      await run('UPDATE notices SET sending_at = 0, send_after = ?, error = ? WHERE id = ?', [now + PAUSE, error instanceof MailError ? error.message : 'Something went wrong.', next.id]);
      return;
    }
    await run("UPDATE notices SET sent_at = ?, error = '' WHERE id = ?", [Date.now(), next.id]);
  }
}
