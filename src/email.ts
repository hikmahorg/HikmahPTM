import { type Body, EMAIL, text, UserError } from './input';
import { MailError, sendMail } from './smtp';

const NO_REPLY = 'Please do not reply to this email. If you need help, contact the school office.';
const page = (body: string) => `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d1d1b">
<p>Assalamu alaikum,</p>
${body}
<p>Hikmah</p>
<p style="font-size:13px;color:#626b66">${NO_REPLY}</p>
</div>`;

/** Emails a sign-in code. Throws if the mail server does not accept it. */
export async function sendCode(to: string, code: string): Promise<void> {
  const life = 'It works for 10 minutes. Please do not share it. If you did not ask for it, you can ignore this email.';
  await sendMail({
    to,
    subject: `${code} is your sign-in code`,
    text: `Assalamu alaikum,\n\nYour code to book parent consultations is ${code}.\n\n${life}\n\nHikmah\n\n${NO_REPLY}`,
    html: page(`<p>Your code to book parent consultations is:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#1f4030;margin:16px 0">${code}</p>
<p>${life}</p>`),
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
    if (error instanceof MailError) throw new UserError(502, error.message);
    throw error;
  }
}
