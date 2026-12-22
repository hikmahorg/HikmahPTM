// Fills an empty database with made-up families, teachers and days, for trying the portal out.
import { today } from './bookings';
import { migrate, pool, q, run } from './db';
import { importList } from './roster';

await migrate();
if ((await q('SELECT id FROM teachers LIMIT 1')).length) {
  console.error('This database already has teachers, so nothing was changed.');
  process.exit(1);
}

// The same columns as the school's student list. The numbers are from the range kept for made-up ones.
await importList({
  apply: true,
  csv: `ID,Name,Surname,Classes,Teachers,Contact 1,C1 Email,C1 Mob,Contact 2,C2 Email,C2 Mob
S1,Child One,Sample,"IS1, I2A 1","Teacher A, Teacher A",Parent One,one@example.com,07700 900001,Parent Two,,07700 900002
S2,Child Two,Sample,"IS2, I2A 2","Teacher B, Teacher D",Parent One,one@example.com,07700 900001,Parent Two,,07700 900002
S3,Child Three,Example,"IS2, I2A 3","Teacher B, Teacher C",Parent Three,,07700 900003,,,
S4,Child Four,Example,"IS1, I2A 1","Teacher A, Teacher A",Parent Four,,07700 900004,,,`,
});
for (const [index, room] of ['Room 1', 'Room 2', 'Room 3', 'Main hall'].entries()) {
  await run('UPDATE teachers SET room = ? WHERE name = ?', [room, `Teacher ${'ABCD'[index]}`]);
}

// The next two Sundays that are at least two weeks away.
const sunday = new Date(`${today()}T12:00:00Z`);
sunday.setUTCDate(sunday.getUTCDate() + 14 + ((7 - sunday.getUTCDay()) % 7));
for (let week = 0; week < 2; week++) {
  await run('INSERT INTO days (day, start_min, end_min) VALUES (?, ?, ?)', [sunday.toISOString().slice(0, 10), 10 * 60, 13 * 60]);
  sunday.setUTCDate(sunday.getUTCDate() + 7);
}
console.log('Sample data added. Family links, with the 4 digits that open them:');
for (const f of await q<{ token: string; name: string; mobile: string }>(
  'SELECT f.token, k.name, k.mobile FROM families f JOIN contacts k ON k.family_id = f.id WHERE k.position = 1',
)) {
  console.log(`  ${f.name}: http://localhost:${Bun.env.PORT || 3000}/#${f.token} (${f.mobile.slice(-4)})`);
}
await pool.end();
