// The school's list of families: imported from the student list, or edited one family at a time.
import type { PoolConnection } from 'mysql2/promise';
import { guarded } from './admin';
import type { Subject } from './bookings';
import { q, run, transaction } from './db';
import { type Body, integer, text, UserError } from './input';
import { ukPhone } from './phone';

const EMAIL = /^[^@\s,;]+@[^@\s,;]+\.[a-z]{2,}$/i;
const tidy = (value: string) => value.replace(/\s+/g, ' ').trim();
const letters = (value: string) => value.toLowerCase().replace(/[^\p{L}]/gu, '');

interface Contact {
  name: string;
  mobile: string;
  mobile2: string;
  email: string;
}

interface Child {
  schoolId: string;
  first: string;
  last: string;
  classes: Partial<Record<Subject, string>>;
}

interface Family {
  contacts: Contact[];
  children: Child[];
}

interface ClassInfo {
  name: string;
  subject: Subject;
  teacher: string;
  count: number;
}

/** CSV with quoted fields, and commas and line breaks inside quotes. */
export function parseCsv(csv: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let field = '';
  let quoted = false;
  const endRow = () => {
    row.push(field);
    if (row.some((value) => value.trim())) rows.push(row);
    row = [];
    field = '';
  };
  const source = csv.replace(/^\ufeff/, '').replace(/\r\n?/g, '\n');
  for (let i = 0; i < source.length; i++) {
    const char = source[i];
    if (quoted) {
      if (char !== '"') field += char;
      else if (source[i + 1] === '"') field += source[i++];
      else quoted = false;
    } else if (char === '"') quoted = true;
    else if (char === ',') {
      row.push(field);
      field = '';
    } else if (char === '\n') endRow();
    else field += char;
  }
  endRow();
  return rows;
}

/** Class names as the attendance portal writes them: "is 2" is IS2 and "I2A7" is I2A 7. */
function classCode(raw: string): { name: string; subject: Subject } | null {
  const name = tidy(raw).toUpperCase();
  if (/^I2A/.test(name)) return { name: name.replace(/^I2A\s*/, 'I2A ').trim(), subject: 'i2a' };
  if (/^IS/.test(name)) return { name: name.replace(/^IS\s*(?=\d)/, 'IS'), subject: 'is' };
  return null;
}

/** Reads the same student list file that the attendance portal imports. */
function readList(csv: string) {
  const [header, ...lines] = parseCsv(csv);
  if (!lines.length) throw new UserError(400, 'That file looks empty. Please choose the student list, saved as CSV.');
  const head = header.map((value) => tidy(value).toLowerCase());
  const missing = ['id', 'name', 'surname', 'classes', 'teachers'].filter((name) => !head.includes(name));
  if (missing.length) throw new UserError(400, `The file is missing these columns: ${missing.join(', ')}.`);

  const families = new Map<string, Family>();
  const classes = new Map<string, ClassInfo & { votes: Map<string, number> }>();
  const problems: string[] = [];
  const seen = new Set<string>();

  for (const line of lines) {
    const cell = (index: number) => tidy(line[index] ?? '');
    const column = (name: string) => cell(head.indexOf(name));
    const first = column('name').slice(0, 80);
    const last = column('surname').slice(0, 80);
    if (!first && !last) continue;
    const child = `${first} ${last}`.trim();
    const schoolId = (column('id') || `name:${letters(child)}`).slice(0, 60);
    if (seen.has(schoolId)) {
      problems.push(`${child}: listed twice with ID ${schoolId}, so only the first is used`);
      continue;
    }
    seen.add(schoolId);

    const teachers = column('teachers').split(',').map(tidy);
    const own: Child['classes'] = {};
    column('classes').split(',').forEach((raw, index) => {
      if (!raw.trim()) return;
      const code = classCode(raw);
      if (!code || code.name.length > 60 || own[code.subject]) {
        problems.push(`${child}: class "${tidy(raw)}" was not used`);
        return;
      }
      own[code.subject] = code.name;
      const info = classes.get(code.name) ?? { ...code, teacher: '', count: 0, votes: new Map<string, number>() };
      info.count++;
      const teacher = (teachers[index] ?? '').slice(0, 80);
      if (teacher) info.votes.set(teacher, (info.votes.get(teacher) ?? 0) + 1);
      classes.set(code.name, info);
    });
    if (!own.is) problems.push(`${child}: no Islamic Studies class`);
    if (!own.i2a) problems.push(`${child}: no Ilm to Amal class`);

    const contacts: Contact[] = [];
    for (const n of [1, 2, 3]) {
      const phone = (name: string) => {
        const raw = column(`c${n} ${name}`);
        const number = ukPhone(raw);
        if (raw && !number) problems.push(`${child}: contact ${n}'s number "${raw}" does not look right`);
        return number ?? '';
      };
      const numbers = [...new Set([phone('mob'), phone('mob2'), phone('tel')].filter(Boolean))];
      const email = column(`c${n} email`);
      if (email && !EMAIL.test(email)) problems.push(`${child}: contact ${n}'s email "${email}" does not look right`);
      const contact = {
        name: cell(head.findIndex((h) => h.startsWith(`contact ${n}`))).slice(0, 80),
        mobile: numbers[0] ?? '',
        mobile2: numbers[1] ?? '',
        email: EMAIL.test(email) && email.length <= 120 ? email : '',
      };
      const repeated = contacts.some((k) => letters(k.name) === letters(contact.name) && k.mobile === contact.mobile);
      if ((contact.name || contact.mobile || contact.email) && !repeated) contacts.push(contact);
    }
    if (!contacts.some((k) => k.mobile)) problems.push(`${child}: no mobile number, so the parents cannot open their link`);

    // Brothers and sisters share a main contact. A child without one is a family alone.
    const main = contacts[0];
    const key = main?.email.toLowerCase() || main?.mobile || contacts[1]?.email.toLowerCase() || contacts[1]?.mobile || `child:${schoolId}`;
    const family = families.get(key) ?? { contacts: [], children: [] };
    if (contacts.length > family.contacts.length) family.contacts = contacts;
    family.children.push({ schoolId, first, last, classes: own });
    families.set(key, family);
  }
  if (!families.size) throw new UserError(400, 'There are no children in that file.');

  const classList: ClassInfo[] = [...classes.values()].map(({ votes, ...info }) => ({
    ...info,
    // The name given most often, so one typing mistake does not change a class's teacher.
    teacher: [...votes].sort((a, b) => b[1] - a[1])[0]?.[0] ?? '',
  }));
  return { families: [...families.values()], classes: classList, problems, schoolIds: seen };
}

async function saveContacts(familyId: number, contacts: Contact[], connection: PoolConnection): Promise<void> {
  await run('DELETE FROM contacts WHERE family_id = ?', [familyId], connection);
  for (const [index, k] of contacts.entries()) {
    await run(
      'INSERT INTO contacts (family_id, position, name, mobile, mobile2, email) VALUES (?, ?, ?, ?, ?, ?)',
      [familyId, index + 1, k.name, k.mobile, k.mobile2, k.email],
      connection,
    );
  }
}

const addFamily = async (connection: PoolConnection) =>
  (await run('INSERT INTO families (token) VALUES (?)', [crypto.randomUUID()], connection)).insertId;

/** Checks a student list and, when asked to apply it, brings families, children and classes up to date with it. */
export async function importList(body: Body) {
  if (typeof body.csv !== 'string') throw new UserError(400, 'Please choose a file.');
  const list = readList(body.csv);
  const current = await q<{ id: number; school_id: string; name: string; booked: number }>(
    `SELECT s.id, s.school_id, CONCAT(s.first_name, ' ', s.last_name) AS name, b.id IS NOT NULL AS booked
       FROM children s LEFT JOIN bookings b ON b.child_id = s.id WHERE s.active = 1 AND s.school_id IS NOT NULL`,
  );
  const leaving = current.filter((child) => !list.schoolIds.has(child.school_id));

  if (body.apply === true) {
    await transaction(async (connection) => {
      const teacherIds = new Map(
        (await q<{ id: number; name: string }>('SELECT id, name FROM teachers', [], connection)).map((t) => [letters(t.name), t.id]),
      );
      const classIds = new Map<string, number>();
      for (const { name, subject, teacher } of list.classes) {
        if (teacher && !teacherIds.has(letters(teacher))) {
          teacherIds.set(letters(teacher), (await run('INSERT INTO teachers (name) VALUES (?)', [teacher], connection)).insertId);
        }
        // A class with no teacher in the file keeps the one it already has.
        await run(
          `INSERT INTO classes (name, subject, teacher_id) VALUES (?, ?, ?)
           ON DUPLICATE KEY UPDATE teacher_id = COALESCE(VALUES(teacher_id), teacher_id)`,
          [name, subject, teacherIds.get(letters(teacher)) ?? null],
          connection,
        );
        const [{ id }] = await q<{ id: number }>('SELECT id FROM classes WHERE subject = ? AND name = ?', [subject, name], connection);
        classIds.set(name, id);
      }

      const known = new Map(
        (await q<{ school_id: string; family_id: number }>('SELECT school_id, family_id FROM children WHERE school_id IS NOT NULL', [], connection)).map(
          (child) => [child.school_id, child.family_id],
        ),
      );
      const used = new Set<number>();
      for (const family of list.families) {
        // A family is recognised by its children, so its link still works after the parents' details change.
        const familyId =
          family.children.map((child) => known.get(child.schoolId)).find((id) => id !== undefined && !used.has(id)) ??
          (await addFamily(connection));
        used.add(familyId);
        await saveContacts(familyId, family.contacts, connection);
        for (const child of family.children) {
          await run(
            `INSERT INTO children (school_id, first_name, last_name, family_id, is_class_id, i2a_class_id) VALUES (?, ?, ?, ?, ?, ?)
             ON DUPLICATE KEY UPDATE first_name = VALUES(first_name), last_name = VALUES(last_name), family_id = VALUES(family_id),
               is_class_id = VALUES(is_class_id), i2a_class_id = VALUES(i2a_class_id), active = 1`,
            [
              child.schoolId,
              child.first,
              child.last,
              familyId,
              classIds.get(child.classes.is ?? '') ?? null,
              classIds.get(child.classes.i2a ?? '') ?? null,
            ],
            connection,
          );
        }
      }
      for (const child of leaving) await run('UPDATE children SET active = 0 WHERE id = ?', [child.id], connection);
    });
  }
  return {
    children: list.schoolIds.size,
    families: list.families.length,
    classes: list.classes,
    problems: list.problems,
    leaving: leaving.map((child) => ({ name: child.name, booked: child.booked === 1 })),
  };
}

function listOf(value: unknown): Body[] {
  return Array.isArray(value) ? value.filter((item) => typeof item === 'object' && item !== null) : [];
}

/** Adds a family, or saves changes to one. Children left out of an existing family come off the list. */
export async function saveFamily(body: Body): Promise<void> {
  const contacts = listOf(body.contacts).map((k) => {
    const phone = (value: unknown) => {
      const raw = text(value, 'the mobile number', 30, false);
      const number = ukPhone(raw);
      if (raw && !number) throw new UserError(400, `${raw} does not look like a UK phone number.`);
      return number ?? '';
    };
    const email = text(k.email, 'the email address', 120, false);
    if (email && !EMAIL.test(email)) throw new UserError(400, `${email} does not look like an email address.`);
    return { name: text(k.name, 'each parent’s name', 80), mobile: phone(k.mobile), mobile2: phone(k.mobile2), email };
  });
  const children = listOf(body.children).map((s) => ({
    id: s.id === undefined ? null : integer(s.id, 'a child'),
    schoolId: text(s.schoolId, 'the school ID', 60, false) || null,
    first: text(s.firstName, 'each child’s first name', 80),
    last: text(s.lastName, 'each child’s surname', 80, false),
    isClass: s.isClassId === null ? null : integer(s.isClassId, 'an Islamic Studies class'),
    i2aClass: s.i2aClassId === null ? null : integer(s.i2aClassId, 'an Ilm to Amal class'),
  }));
  if (!contacts.length || contacts.length > 3) throw new UserError(400, 'Please add at least one parent.');
  if (!contacts.some((k) => k.mobile || k.mobile2)) throw new UserError(400, 'Please add a mobile number, as a parent needs it to open their link.');
  if (!children.length) throw new UserError(400, 'Please add at least one child.');

  await guarded(
    transaction(async (connection) => {
      const familyId = body.id === undefined ? await addFamily(connection) : integer(body.id, 'a family');
      const own = await q<{ id: number; first_name: string; booked: number }>(
        `SELECT s.id, s.first_name, b.id IS NOT NULL AS booked FROM children s LEFT JOIN bookings b ON b.child_id = s.id
          WHERE s.family_id = ? AND s.active = 1`,
        [familyId],
        connection,
      );
      if (children.some((s) => s.id !== null && !own.some((o) => o.id === s.id))) {
        throw new UserError(409, 'This family has changed. Please refresh the page.');
      }
      for (const gone of own.filter((o) => !children.some((s) => s.id === o.id))) {
        if (gone.booked) throw new UserError(409, `${gone.first_name} still has a booking. Cancel it first.`);
        await run('UPDATE children SET active = 0 WHERE id = ?', [gone.id], connection);
      }
      await saveContacts(familyId, contacts, connection);
      for (const s of children) {
        // A child who left keeps their school ID, so let go of it if they are being added back.
        if (s.id === null) await run('UPDATE children SET school_id = NULL WHERE school_id = ? AND active = 0', [s.schoolId], connection);
        const values = [s.schoolId, s.first, s.last, s.isClass, s.i2aClass];
        if (s.id === null) {
          await run(
            'INSERT INTO children (school_id, first_name, last_name, is_class_id, i2a_class_id, family_id) VALUES (?, ?, ?, ?, ?, ?)',
            [...values, familyId],
            connection,
          );
        } else {
          await run(
            'UPDATE children SET school_id = ?, first_name = ?, last_name = ?, is_class_id = ?, i2a_class_id = ? WHERE id = ?',
            [...values, s.id],
            connection,
          );
        }
      }
    }),
    { duplicate: 'Another child already has that school ID.', missing: 'That class or family no longer exists. Please refresh the page.' },
  );
}

/** Replaces a family's link, for when it has gone to the wrong person. The old one stops working at once. */
export async function newLink(body: Body): Promise<void> {
  await run('UPDATE families SET token = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?', [
    crypto.randomUUID(),
    integer(body.familyId, 'a family'),
  ]);
}
