// A pretend mail server for your own computer: it prints each email instead of sending it.
import { createServer } from 'node:net';

const decode = (part) => Buffer.from(part, 'base64').toString();

createServer((socket) => {
  let input = '';
  let inMessage = false;
  const say = (line) => socket.write(`${line}\r\n`);
  socket.on('error', () => {});
  socket.on('data', (chunk) => {
    input += chunk;
    for (;;) {
      const end = input.indexOf(inMessage ? '\r\n.\r\n' : '\r\n');
      if (end < 0) return;
      const line = input.slice(0, end);
      input = input.slice(end + (inMessage ? 5 : 2));
      if (inMessage) {
        inMessage = false;
        console.log(`\nTo: ${line.match(/^To: <(.*)>/m)[1]}\nSubject: ${decode(line.match(/^Subject: =\?utf-8\?B\?(.*)\?=/m)[1])}`);
        console.log(decode(line.split('\r\n\r\n')[2].split('\r\n--')[0]));
        say('250 Accepted');
      } else if (line.startsWith('EHLO')) say('250-localhost\r\n250 AUTH PLAIN');
      else if (line.startsWith('AUTH')) say('235 Signed in');
      else if (line === 'DATA') {
        inMessage = true;
        say('354 Go ahead');
      } else if (line === 'QUIT') socket.end('221 Bye\r\n');
      else say('250 OK');
    }
  });
  say('220 localhost');
}).listen(1025, 'localhost', () => console.log('Emails from the portal will be shown here.'));
