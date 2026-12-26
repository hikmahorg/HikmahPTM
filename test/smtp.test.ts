import { expect, test } from 'vitest';
import { deliver } from '../src/smtp';

const LOGIN = { user: 'office@school.example', password: 'pä55 word' };
const MESSAGE = { to: 'parent@example.com', replyTo: 'questions@school.example', subject: '123456 is your code – ok', text: `.\nZoë ${'long '.repeat(60)}`, html: '<p>Zoë</p>' };
const decode = (value: string) => new TextDecoder().decode(Uint8Array.from(atob(value), (c) => c.charCodeAt(0)));

/** A mail server that gives these answers in turn, a few bytes at a time, and keeps what it was sent. */
function server(answers: string[]) {
  const sent: string[] = [];
  let buffer = '';
  let push!: ReadableStreamDefaultController<Uint8Array>;
  const answer = () => {
    const next = answers.shift();
    if (next === undefined) return push.close();
    for (const piece of next.match(/[^]{1,7}/g)!) push.enqueue(new TextEncoder().encode(piece));
  };
  const readable = new ReadableStream<Uint8Array>({ start: (controller) => void (push = controller) });
  const writable = new WritableStream<Uint8Array>({
    write(chunk) {
      buffer += new TextDecoder().decode(chunk);
      const end = sent.at(-1) === 'DATA' ? '\r\n.\r\n' : '\r\n';
      if (!buffer.endsWith(end)) return;
      sent.push(buffer.slice(0, -end.length));
      buffer = '';
      if (sent.at(-1) !== 'QUIT') answer();
    },
  });
  answer();
  return { sent, connection: { readable, writable } as unknown as Socket };
}
const GOOD = ['220-hello\r\n220 ready\r\n', '250-host\r\n250-AUTH PLAIN LOGIN\r\n250 HELP\r\n', '235 ok\r\n', '250 ok\r\n', '250 ok\r\n', '354 go\r\n', '250 queued\r\n'];

test('an email is handed to the mail server', async () => {
  const { sent, connection } = server([...GOOD]);
  await deliver(connection, LOGIN, MESSAGE);
  expect(sent.toSpliced(6, 1)).toEqual([
    'EHLO school.example',
    expect.stringMatching(/^AUTH PLAIN /),
    'MAIL FROM:<office@school.example>',
    'RCPT TO:<parent@example.com>',
    'DATA',
    expect.stringContaining('To: <parent@example.com>\r\n'),
  ]);
  expect(decode(sent[1].slice(11))).toBe('\0office@school.example\0pä55 word');
  const email = sent[5];
  expect(email).toContain('\r\nReply-To: <questions@school.example>\r\n');
  expect(decode(email.match(/Subject: =\?utf-8\?B\?(.*)\?=/)![1])).toBe(MESSAGE.subject);
  const bodies = email.split('base64\r\n\r\n').slice(1).map((part) => decode(part.split('\r\n--')[0].replaceAll('\r\n', '')));
  expect(bodies).toEqual([MESSAGE.text, MESSAGE.html]);
  expect(Math.max(...email.split('\r\n').map((line) => line.length))).toBeLessThan(100);
});

test.each([
  [0, '554 no\r\n', 'did not accept the connection'],
  [2, '535 Incorrect authentication data\r\n', 'Check SMTP_USER and SMTP_PASSWORD. It said: 535 Incorrect'],
  [4, '550-No such\r\n550 user\r\n', 'will not send to parent@example.com. It said: 550-No such 550 user'],
  [6, '451 Too many emails this hour\r\n', 'Too many emails this hour'],
])('a refusal at step %i is reported', async (step, refusal, words) => {
  const { connection, sent } = server(GOOD.with(step, refusal));
  const error = await deliver(connection, LOGIN, MESSAGE).catch((e) => e);
  expect(error.message).toContain(words);
  expect(error.message).not.toContain(LOGIN.password);
  expect(sent).toHaveLength(step);
});

test('a server that hangs up is reported', async () => {
  await expect(deliver(server(GOOD.slice(0, 3)).connection, LOGIN, MESSAGE)).rejects.toThrow('It closed the connection.');
});

test('an address cannot add commands of its own', async () => {
  for (const to of ['a@example.com>\r\nRCPT TO:<b@example.com', 'a>b@example.com']) {
    const { connection, sent } = server([...GOOD]);
    await expect(deliver(connection, LOGIN, { ...MESSAGE, to })).rejects.toThrow('is not an email address');
    expect(sent).toEqual([]);
  }
});
