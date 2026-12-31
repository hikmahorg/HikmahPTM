// Emails the booking link to every parent who has not had it. The office starts it once, and it carries on by itself
// a few emails at a time, so that the mail server's hourly limit is kept and sign-in codes still get through.
import { overview } from './admin';
import { batch, q, run, sql } from './db';
import { emailLink } from './email';
import { OWN_FAMILIES } from './families';
import { type Body, integer, UserError } from './input';
import { MailError } from './smtp';

const MINUTE = 60 * 1000;
const LIMITS = [50, 200, 500];
/** Leaves room under the limit for a burst of sign-in codes. */
const SHARE = 0.8;
/** Kept low because Cloudflare's free plan allows little work each time. */
const PER_RUN = 5;
const TRIES = 3;
const PAUSE = 5 * MINUTE;

const WAITING = `SELECT COUNT(*) AS waiting FROM invite_queue WHERE tries < ${TRIES}`;

export async function startMailing(body: Body, link: string): Promise<void> {
  const limit = integer(body.hourlyLimit, 'the hourly limit');
  if (!LIMITS.includes(limit)) throw new UserError(400, 'Please choose the hourly limit from the list.');
  const emails = new Set(
    (await overview()).families
      .filter((family) => family.children.some((child) => child.status !== 'away'))
      .flatMap((family) => family.contacts.filter((contact) => contact.email && !contact.invited_at).map((contact) => contact.email.toLowerCase())),
  );
  if (!emails.size) throw new UserError(409, 'Every parent with an email address has already been emailed.');
  // Anything still in the queue is on its way, so pressing twice never emails anyone twice.
  await batch([
    sql('DELETE FROM invite_queue WHERE sending_at = 0 AND NOT (SELECT active FROM mailing)'),
    sql('INSERT INTO invite_queue (email) SELECT value FROM json_each(?) WHERE NOT (SELECT active FROM mailing) ON CONFLICT DO NOTHING', [JSON.stringify([...emails])]),
    sql(`UPDATE mailing SET active = 1, hourly_limit = ?, link = ?, total = (${WAITING}), paused_until = 0, error = '' WHERE active = 0`, [limit, link]),
  ]);
}

/** Stops at once. An email that is already being sent still goes out. */
export async function stopMailing(): Promise<void> {
  await batch([sql("UPDATE mailing SET active = 0, error = ''"), sql('DELETE FROM invite_queue WHERE sending_at = 0')]);
}

/** Sends the next few emails, if there are any and the hourly limit allows it. */
export async function sendSome(): Promise<void> {
  const now = Date.now();
  const [mailing] = await q<{ hourly_limit: number; link: string }>('SELECT hourly_limit, link FROM mailing WHERE active = 1 AND paused_until <= ?', [now]);
  if (!mailing) return;
  // One that never finished may have been sent, so it is not tried again. The office still sees it as not emailed.
  await run('DELETE FROM invite_queue WHERE sending_at > 0 AND sending_at < ?', [now - 5 * MINUTE]);

  const [used] = await q<{ hour: number; recent: number }>(
    `SELECT (SELECT COUNT(*) FROM invites WHERE at > ?1) + (SELECT COUNT(*) FROM code_requests WHERE at > ?1) + (SELECT COUNT(*) FROM notices WHERE sent_at > ?1)
              + (SELECT COUNT(*) FROM bookings b JOIN appointments a ON a.booking_id = b.id JOIN teachers t ON t.id = a.teacher_id
                  WHERE t.email <> '' AND b.created_at > datetime(?1 / 1000, 'unixepoch')) AS hour,
            (SELECT COUNT(*) FROM invites WHERE at > ?2) AS recent`,
    [now - 60 * MINUTE, now - 6 * MINUTE],
  );
  const share = mailing.hourly_limit * SHARE;
  // Spread evenly over the hour, as parents ask for their codes soon after the email arrives.
  const allowed = Math.min(PER_RUN, share - used.hour, share / 10 - used.recent);
  for (let sent = 0; sent < allowed; sent++) {
    if (!(await sendNext(mailing.link))) break;
  }
  await run(`UPDATE mailing SET active = 0 WHERE (${WAITING}) = 0`);
}

/** Sends one email. Returns whether to go on to the next. */
async function sendNext(link: string): Promise<boolean> {
  // Taking it from the queue is one step, so two runs at once never send the same one.
  const [next] = await q<{ email: string }>(
    `UPDATE invite_queue SET sending_at = ? WHERE email = (SELECT email FROM invite_queue
       WHERE sending_at = 0 AND tries < ${TRIES} AND (SELECT active FROM mailing) ORDER BY tries, rowid LIMIT 1) RETURNING email`,
    [Date.now()],
  );
  if (!next) return false;
  const [[contact], children] = await batch<[{ name: string; email: string }, { first_name: string }]>([
    sql('SELECT name, email FROM contacts WHERE lower(email) = ? ORDER BY family_id, position LIMIT 1', [next.email]),
    sql(`SELECT first_name FROM children WHERE family_id IN ${OWN_FAMILIES} AND active = 1 ORDER BY id`, [next.email]),
  ]);
  try {
    // They may have been taken off the list since this began.
    if (contact && children.length) await emailLink(contact, children, link);
  } catch (error) {
    console.error(error);
    await batch([
      sql('UPDATE invite_queue SET tries = tries + 1, sending_at = 0 WHERE email = ?', [next.email]),
      sql('UPDATE mailing SET paused_until = ?, error = ?', [Date.now() + PAUSE, error instanceof MailError ? error.message : 'Something went wrong.']),
    ]);
    return false;
  }
  await batch([sql('DELETE FROM invite_queue WHERE email = ?', [next.email]), sql("UPDATE mailing SET error = ''")]);
  return true;
}
