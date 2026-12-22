// Fills an empty database with made-up teachers, classes and days, for trying the portal out.
import { today } from './bookings';
import { migrate, pool, q, run } from './db';

await migrate();
if ((await q('SELECT id FROM teachers LIMIT 1')).length) {
  console.error('This database already has teachers, so nothing was changed.');
  process.exit(1);
}

const teachers: number[] = [];
for (const [name, room] of [['Teacher A', 'Room 1'], ['Teacher B', 'Room 2'], ['Teacher C', 'Room 3'], ['Teacher D', 'Main hall']]) {
  teachers.push((await run('INSERT INTO teachers (name, room) VALUES (?, ?)', [name, room])).insertId);
}
const [a, b, c, d] = teachers;
for (const [name, subject, teacher] of [
  ['IS 1', 'is', a], ['IS 2', 'is', b], ['IS 3', 'is', c],
  ['I2A 1', 'i2a', a], ['I2A 2', 'i2a', d], ['I2A 3', 'i2a', c],
] as const) {
  await run('INSERT INTO classes (name, subject, teacher_id) VALUES (?, ?, ?)', [name, subject, teacher]);
}

// The next two Sundays that are at least two weeks away.
const sunday = new Date(`${today()}T12:00:00Z`);
sunday.setUTCDate(sunday.getUTCDate() + 14 + ((7 - sunday.getUTCDay()) % 7));
for (let week = 0; week < 2; week++) {
  await run('INSERT INTO days (day, start_min, end_min) VALUES (?, ?, ?)', [sunday.toISOString().slice(0, 10), 10 * 60, 13 * 60]);
  sunday.setUTCDate(sunday.getUTCDate() + 7);
}
console.log('Sample data added.');
await pool.end();
