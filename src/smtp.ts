import { connect } from 'cloudflare:sockets';
import { env } from 'cloudflare:workers';

export interface Message {
  to: string;
  /** Where an answer goes, if not to the mailbox that sends the email. */
  replyTo?: string;
  subject: string;
  text: string;
  html: string;
}

/** Why an email could not be sent, in words the office can act on. Never contains the password. */
export class MailError extends Error {}

type Connection = Pick<Socket, 'readable' | 'writable'>;
const TIMEOUT = 20_000;
const FROM_NAME = 'Hikmah Parent Consultations';

/** Sends one email through the domain's own mail server. Throws a MailError if the server does not accept it. */
export async function sendMail(message: Message): Promise<void> {
  const missing = (['SMTP_HOST', 'SMTP_USER', 'SMTP_PASSWORD'] as const).filter((name) => !env[name]?.trim());
  if (missing.length) throw new MailError(`Email is not set up yet. Missing in Cloudflare: ${missing.join(', ')}.`);
  const host = env.SMTP_HOST!.trim();
  // Only a computer running `npm run mail` answers on localhost. Every real server is reached over TLS,
  // which also checks that the certificate belongs to it before the password is sent.
  const local = host === 'localhost';
  const port = local ? 1025 : 465;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let socket: Socket | undefined;
  try {
    socket = connect({ hostname: host, port }, { secureTransport: local ? 'off' : 'on', allowHalfOpen: false });
    socket.closed.catch(() => {}); // the same failure is reported by the reads and writes below
    const { opened } = socket;
    const work = (async () => {
      await opened.catch((error) => {
        throw new MailError(`Could not connect to ${host} on port ${port}. Check SMTP_HOST. (${error instanceof Error ? error.message : error})`);
      });
      await deliver(socket!, { user: env.SMTP_USER!.trim(), password: env.SMTP_PASSWORD! }, message);
    })();
    const late = new Promise<never>((_, reject) => {
      timer = setTimeout(() => reject(new MailError(`${host} did not answer in time. Check SMTP_HOST.`)), TIMEOUT);
    });
    await Promise.race([work, late]);
  } catch (error) {
    if (error instanceof MailError) throw error;
    throw new MailError(`The connection to ${host} failed. (${error instanceof Error ? error.message : error})`);
  } finally {
    clearTimeout(timer);
    socket?.close().catch(() => {});
  }
}

/** The conversation with the mail server (RFC 5321), over a connection that is already open. */
export async function deliver(connection: Connection, login: { user: string; password: string }, message: Message): Promise<void> {
  // One line per address, so an address can never add commands or headers of its own.
  for (const address of [login.user, message.to]) {
    if (!/^[^\s<>@]+@[^\s<>@]+$/.test(address)) throw new MailError(`"${address}" is not an email address.`);
  }
  const reader = connection.readable.getReader();
  const writer = connection.writable.getWriter();
  const decoder = new TextDecoder();
  let received = '';

  async function reply(expected: number, problem: string): Promise<void> {
    for (;;) {
      // "250-..." means that more lines follow, and "250 ..." is the last one.
      const answer = received.match(/^(?:\d{3}-[^\n]*\n)*(\d{3})(?: [^\n]*)?\n/);
      if (answer) {
        received = received.slice(answer[0].length);
        if (Number(answer[1]) !== expected) throw new MailError(`${problem} It said: ${answer[0].replace(/\s+/g, ' ').trim().slice(0, 300)}`);
        return;
      }
      if (received.length > 20_000) throw new MailError('That does not look like a mail server.');
      const { value, done } = await reader.read();
      if (done) throw new MailError(`${problem} It closed the connection.`);
      received += decoder.decode(value, { stream: true });
    }
  }
  const say = (line: string) => writer.write(new TextEncoder().encode(`${line}\r\n`));

  await reply(220, 'The mail server did not accept the connection.');
  await say(`EHLO ${login.user.split('@')[1]}`);
  await reply(250, 'The mail server did not accept the connection.');
  await say(`AUTH PLAIN ${base64(`\0${login.user}\0${login.password}`)}`);
  await reply(235, 'The mail server refused the sign-in. Check SMTP_USER and SMTP_PASSWORD.');
  await say(`MAIL FROM:<${login.user}>`);
  await reply(250, `The mail server will not send from ${login.user}.`);
  await say(`RCPT TO:<${message.to}>`);
  await reply(250, `The mail server will not send to ${message.to}.`);
  await say('DATA');
  await reply(354, 'The mail server did not accept the email.');
  await say(`${compose(login.user, message)}\r\n.`);
  await reply(250, 'The mail server did not accept the email.');
  await say('QUIT').catch(() => {}); // already accepted, so a server that hangs up first does no harm
}

function compose(from: string, { to, replyTo, subject, text, html }: Message): string {
  const boundary = crypto.randomUUID();
  // Base64 keeps lines short and never starts one with a dot, which would need escaping.
  const part = (type: string, body: string) => [
    `--${boundary}`,
    `Content-Type: ${type}; charset=utf-8`,
    'Content-Transfer-Encoding: base64',
    '',
    base64(body).replace(/.{76}(?=.)/g, '$&\r\n'),
  ];
  return [
    `From: ${FROM_NAME} <${from}>`,
    `To: <${to}>`,
    ...(replyTo ? [`Reply-To: <${replyTo}>`] : []),
    `Subject: =?utf-8?B?${base64(subject)}?=`,
    `Date: ${new Date().toUTCString().replace('GMT', '+0000')}`,
    `Message-ID: <${crypto.randomUUID()}@${from.split('@')[1]}>`,
    'Auto-Submitted: auto-generated',
    'MIME-Version: 1.0',
    `Content-Type: multipart/alternative; boundary="${boundary}"`,
    '',
    ...part('text/plain', text),
    ...part('text/html', html),
    `--${boundary}--`,
  ].join('\r\n');
}

const base64 = (value: string) => btoa(String.fromCharCode(...new TextEncoder().encode(value)));
