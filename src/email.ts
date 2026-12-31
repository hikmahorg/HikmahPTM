import { batch, q, sql } from './db';
import { type Body, EMAIL, integer, text, UserError } from './input';
import { MailError, sendMail } from './smtp';

const NO_REPLY = 'Please do not reply to this email. If you need help, contact the school office.';
/** Where parents' questions go, as nobody reads the mailbox that sends these emails. */
const OFFICE = 'info@hikmahmk.org.uk';
const QUESTIONS = `This mailbox is not monitored. If you have any questions, please email ${OFFICE}.`;
const QUESTIONS_HTML = QUESTIONS.replace(OFFICE, `<a href="mailto:${OFFICE}" style="color:#1f4030">${OFFICE}</a>`);
const page = (body: string, name = '', footer = NO_REPLY) => `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d1d1b">
<p>Assalamu alaikum${name},</p>
${body}
<p>Hikmah</p>
<p style="font-size:13px;color:#626b66">${footer}</p>
</div>`;

/** Emails a sign-in code. Throws if the mail server does not accept it. */
export async function sendCode(to: string, code: string): Promise<void> {
  const life = 'It works for 10 minutes. Please do not share it. If you did not ask for it, you can ignore this email.';
  await sendMail({
    to,
    replyTo: OFFICE,
    subject: `${code} is your sign-in code`,
    text: `Assalamu alaikum,\n\nYour code to book parent consultations is ${code}.\n\n${life}\n\nHikmah\n\n${QUESTIONS}`,
    html: page(`<p>Your code to book parent consultations is:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#1f4030;margin:16px 0">${code}</p>
<p>${life}</p>`, '', QUESTIONS_HTML),
  });
}

export interface VisitDetails {
  id: number;
  subject: 'is' | 'i2a' | 'both';
  day: string;
  start_min: number;
  minutes: number;
  teacher: string;
  email: string;
  room: string;
  child: string;
  is_class: string | null;
  i2a_class: string | null;
  parent: string;
  notes: string;
}

/** Tells a teacher that one of their visits was booked or cancelled. */
export async function sendVisit(news: 'booked' | 'cancelled', visit: VisitDetails): Promise<void> {
  const clock = (minutes: number) => `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
  const day = new Date(`${visit.day}T12:00:00Z`).toLocaleDateString('en-GB', { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' });
  const subjects = [
    visit.subject !== 'i2a' && `Islamic Studies${visit.is_class ? ` (${visit.is_class})` : ''}`,
    visit.subject !== 'is' && `Ilm to Amal${visit.i2a_class ? ` (${visit.i2a_class})` : ''}`,
  ].filter(Boolean);
  const intro = news === 'booked' ? 'A parent has booked a consultation with you.' : 'This consultation has been cancelled, so the time is free again.';
  const rows = [
    ['When', `${day}, ${clock(visit.start_min)} to ${clock(visit.start_min + visit.minutes)}`],
    ['Child', visit.child.trim()],
    ['Subject', subjects.join(' and ')],
    ['Parent', visit.parent],
    ['Room', visit.room],
    ['Note', visit.notes],
  ].filter(([, value]) => value);
  await sendMail({
    to: visit.email,
    // No names here, as a subject can show on a locked phone.
    subject: `Consultation ${news}: ${day}, ${clock(visit.start_min)}`,
    text: `Assalamu alaikum ${visit.teacher},\n\n${intro}\n\n${rows.map(([label, value]) => `${label}: ${value}`).join('\n')}\n\nJazakAllah khair,\nHikmah\n\n${NO_REPLY}`,
    html: page(
      `<p>${intro}</p>
<table style="font-size:16px;line-height:1.5">${rows.map(([label, value]) => `<tr><td style="padding:2px 16px 2px 0;color:#626b66;vertical-align:top">${label}</td><td>${escape(value)}</td></tr>`).join('')}</table>
<p>JazakAllah khair,</p>`,
      ` ${escape(visit.teacher)}`,
    ),
  });
}

/** Lets the office check that email works, and see what the mail server says if it does not. */
export async function sendTestEmail(body: Body): Promise<void> {
  const to = text(body.email, 'an email address', 120);
  if (!EMAIL.test(to)) throw new UserError(400, `${to} does not look like an email address.`);
  const words = 'This is a test from the parent consultations portal. If you can read it, the portal can send email.';
  try {
    await sendMail({ to, subject: 'Test from the consultations portal', text: `Assalamu alaikum,\n\n${words}\n\nHikmah\n\n${NO_REPLY}`, html: page(`<p>${words}</p>`) });
  } catch (error) {
    throw forOffice(error);
  }
}

/** Emails one parent the link to book, naming their children and the address to sign in with. */
export async function sendInvite(body: Body, link: string): Promise<void> {
  const familyId = integer(body.familyId, 'a family');
  const email = text(body.email, 'an email address', 120).toLowerCase();
  // Only an address the school has for this family, so this cannot be used to email anyone else.
  const [contact] = await q<{ name: string; email: string }>('SELECT name, email FROM contacts WHERE family_id = ? AND lower(email) = ? LIMIT 1', [familyId, email]);
  const children = await q<{ first_name: string }>('SELECT first_name FROM children WHERE family_id = ? AND active = 1 ORDER BY id', [familyId]);
  if (!contact || !children.length) throw new UserError(409, 'This family has changed. Please refresh the page.');
  try {
    await emailLink(contact, children, link);
  } catch (error) {
    throw forOffice(error);
  }
}

/** Emails a parent the link and notes when, so that they are not emailed again by mistake. */
export async function emailLink(contact: { name: string; email: string }, children: { first_name: string }[], link: string): Promise<void> {
  const names = new Intl.ListFormat('en-GB').format(children.map((s) => s.first_name));
  const ask = `Please book your parent consultation for ${names} here:`;
  const how = `Enter this email address (${contact.email}) and we will email you a code to sign in.`;
  await sendMail({
    to: contact.email,
    replyTo: OFFICE,
    subject: 'Book your parent consultation',
    text: `Assalamu alaikum ${contact.name},\n\n${ask}\n${link}\n\n${how}\n\nJazakAllah khair,\nHikmah\n\n${QUESTIONS}`,
    html: page(
      `<p>${escape(ask)}</p>
<p style="margin:20px 0"><a href="${link}" style="background:#1f4030;color:#ffffff;padding:12px 22px;border-radius:24px;text-decoration:none;font-weight:bold">Book a time</a></p>
<p>Or go to <a href="${link}" style="color:#1f4030">${link}</a></p>
<p>${escape(how)}</p>
<p>JazakAllah khair,</p>`,
      ` ${escape(contact.name)}`,
      QUESTIONS_HTML,
    ),
  });
  const email = contact.email.toLowerCase();
  await batch([
    sql('INSERT INTO invites (email, at) VALUES (?, ?) ON CONFLICT (email) DO UPDATE SET at = excluded.at', [email, Date.now()]),
    sql('DELETE FROM invite_queue WHERE email = ?', [email]),
  ]);
}

export interface Notice {
  email: string;
  name: string;
  subject: string;
  body: string;
  link: string;
}

/** Emails a parent a message from the office, with a button that opens the portal. */
export async function emailNotice({ email, name, subject, body, link }: Notice): Promise<void> {
  const how = `To sign in, enter this email address (${email}) and we will email you a code.`;
  const paragraphs = body.split(/\n{2,}/).map((part) => `<p>${escape(part).replace(/\n/g, '<br>')}</p>`);
  await sendMail({
    to: email,
    replyTo: OFFICE,
    subject,
    text: `Assalamu alaikum ${name},\n\n${body}\n\n${link}\n\n${how}\n\nJazakAllah khair,\nHikmah\n\n${QUESTIONS}`,
    html: page(
      `${paragraphs.join('\n')}
<p style="margin:20px 0"><a href="${escape(link)}" style="background:#1f4030;color:#ffffff;padding:12px 22px;border-radius:24px;text-decoration:none;font-weight:bold">Choose a time</a></p>
<p>${escape(how)}</p>
<p>JazakAllah khair,</p>`,
      ` ${escape(name)}`,
      QUESTIONS_HTML,
    ),
  });
}

/** Tells someone in the office, who is waiting for an email to be sent, why it was not. */
const forOffice = (error: unknown) => (error instanceof MailError ? new UserError(502, error.message) : error);

const escape = (value: string) => value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`);
