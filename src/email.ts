import { env } from 'cloudflare:workers';

/** The domain is set up for sending in Cloudflare. wrangler.jsonc lets this Worker send from this address only. */
const FROM = { email: 'no-reply@hikmahmk.org.uk', name: 'Hikmah Parent Consultations' };

/** Emails a sign-in code. Throws if Cloudflare does not accept it. */
export async function sendCode(to: string, code: string): Promise<void> {
  await env.EMAIL.send({
    from: FROM,
    to,
    subject: `${code} is your sign-in code`,
    text: `Assalamu alaikum,\n\nYour code to book parent consultations is ${code}.\n\nIt works for 10 minutes. Please do not share it. If you did not ask for it, you can ignore this email.\n\nHikmah\n\nPlease do not reply to this email. If you need help, contact the school office.`,
    html: `<div style="font-family:Arial,sans-serif;font-size:16px;line-height:1.5;color:#1d1d1b">
<p>Assalamu alaikum,</p>
<p>Your code to book parent consultations is:</p>
<p style="font-size:32px;font-weight:bold;letter-spacing:6px;color:#1f4030;margin:16px 0">${code}</p>
<p>It works for 10 minutes. Please do not share it. If you did not ask for it, you can ignore this email.</p>
<p>Hikmah</p>
<p style="font-size:13px;color:#626b66">Please do not reply to this email. If you need help, contact the school office.</p>
</div>`,
  });
}
