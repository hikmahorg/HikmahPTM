// The school's list of families: imported from the student list, or edited one family at a time.
import { guarded } from './admin';
import type { Subject } from './bookings';
import { batch, q, run, sql } from './db';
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

/** Replaces each family's contacts. Lists go to the database as one JSON value each, so a whole school is a few statements. */
function saveContacts(families: { token: string; contacts: Contact[] }[]): D1PreparedStatement[] {
  const rows = families.flatMap(({ token, contacts }) => contacts.map((k, index) => ({ ...k, token, position: index + 1 })));
  return [
    sql('DELETE FROM contacts WHERE family_id IN (SELECT id FROM families WHERE token IN (SELECT value FROM json_each(?)))', [
      JSON.stringify(families.map((family) => family.token)),
    ]),
    sql(
      `INSERT INTO contacts (family_id, position, name, mobile, mobile2, email)
       SELECT f.id, j.value ->> 'position', j.value ->> 'name', j.value ->> 'mobile', j.value ->> 'mobile2', j.value ->> 'email'
         FROM json_each(?) j JOIN families f ON f.token = j.value ->> 'token'`,
      [JSON.stringify(rows)],
    ),
  ];
}

/** Checks a student list and, when asked to apply it, brings families, children and classes up to date with it. */
export async function importList(body: Body) {
  if (typeof body.csv !== 'string') throw new UserError(400, 'Please choose a file.');
  const list = readList(body.csv);
  const current = await q<{ id: number; school_id: string; name: string; booked: number }>(
    `SELECT s.id, s.school_id, s.first_name || ' ' || s.last_name AS name, b.id IS NOT NULL AS booked
       FROM children s LEFT JOIN bookings b ON b.child_id = s.id WHERE s.active = 1 AND s.school_id IS NOT NULL`,
  );
  const leaving = current.filter((child) => !list.schoolIds.has(child.school_id));
  if (body.apply === true) await applyList(list, leaving.map((child) => child.id));
  return {
    children: list.schoolIds.size,
    families: list.families.length,
    classes: list.classes,
    problems: list.problems,
    leaving: leaving.map((child) => ({ name: child.name, booked: child.booked === 1 })),
  };
}

async function applyList(list: ReturnType<typeof readList>, leaving: number[]): Promise<void> {
  const [teachers, known] = await batch<[{ name: string }, { school_id: string; token: string }]>([
    sql('SELECT name FROM teachers'),
    sql('SELECT s.school_id, f.token FROM children s JOIN families f ON f.id = s.family_id WHERE s.school_id IS NOT NULL'),
  ]);

  // One teacher typed slightly differently is still one teacher.
  const teacherNames = new Map(teachers.map((t) => [letters(t.name), t.name]));
  const newTeachers: string[] = [];
  const classes = list.classes.map(({ name, subject, teacher }) => {
    if (teacher && !teacherNames.has(letters(teacher))) {
      teacherNames.set(letters(teacher), teacher);
      newTeachers.push(teacher);
    }
    return { name, subject, teacher: teacherNames.get(letters(teacher)) ?? null };
  });

  // A family is recognised by its children, so its link still works after the parents' details change.
  const tokens = new Map(known.map((child) => [child.school_id, child.token]));
  const used = new Set<string>();
  const newTokens: string[] = [];
  const families = list.families.map((family) => {
    let token = family.children.map((child) => tokens.get(child.schoolId)).find((value) => value !== undefined && !used.has(value));
    if (!token) newTokens.push((token = crypto.randomUUID()));
    used.add(token);
    return { ...family, token };
  });
  const children = families.flatMap(({ token, children }) => children.map((child) => ({ ...child, token })));

  await batch([
    sql('INSERT INTO teachers (name) SELECT value FROM json_each(?)', [JSON.stringify(newTeachers)]),
    // A class with no teacher in the file keeps the one it already has.
    sql(
      `INSERT INTO classes (name, subject, teacher_id)
       SELECT j.value ->> 'name', j.value ->> 'subject', (SELECT id FROM teachers WHERE name = j.value ->> 'teacher') FROM json_each(?) j WHERE true
       ON CONFLICT (subject, name) DO UPDATE SET teacher_id = COALESCE(excluded.teacher_id, teacher_id)`,
      [JSON.stringify(classes)],
    ),
    sql('INSERT INTO families (token) SELECT value FROM json_each(?)', [JSON.stringify(newTokens)]),
    ...saveContacts(families),
    sql(
      `INSERT INTO children (school_id, first_name, last_name, family_id, is_class_id, i2a_class_id)
       SELECT j.value ->> 'schoolId', j.value ->> 'first', j.value ->> 'last', (SELECT id FROM families WHERE token = j.value ->> 'token'),
              (SELECT id FROM classes WHERE subject = 'is' AND name = j.value ->> '$.classes.is'),
              (SELECT id FROM classes WHERE subject = 'i2a' AND name = j.value ->> '$.classes.i2a')
         FROM json_each(?) j WHERE true
       ON CONFLICT (school_id) DO UPDATE SET first_name = excluded.first_name, last_name = excluded.last_name, family_id = excluded.family_id,
         is_class_id = excluded.is_class_id, i2a_class_id = excluded.i2a_class_id, active = 1`,
      [JSON.stringify(children)],
    ),
    sql('UPDATE children SET active = 0 WHERE id IN (SELECT value FROM json_each(?))', [JSON.stringify(leaving)]),
  ]);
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

  const id = body.id === undefined ? null : integer(body.id, 'a family');
  const [[family], own] = await batch<[{ token: string }, { id: number; first_name: string; booked: number }]>([
    sql('SELECT token FROM families WHERE id = ?', [id]),
    sql(
      `SELECT s.id, s.first_name, b.id IS NOT NULL AS booked FROM children s LEFT JOIN bookings b ON b.child_id = s.id
        WHERE s.family_id = ? AND s.active = 1`,
      [id],
    ),
  ]);
  if ((id !== null && !family) || children.some((s) => s.id !== null && !own.some((o) => o.id === s.id))) {
    throw new UserError(409, 'This family has changed. Please refresh the page.');
  }
  const gone = own.filter((o) => !children.some((s) => s.id === o.id));
  const booked = gone.find((o) => o.booked);
  if (booked) throw new UserError(409, `${booked.first_name} still has a booking. Cancel it first.`);

  const token = family?.token ?? crypto.randomUUID();
  const statements = [
    ...(family ? [] : [sql('INSERT INTO families (token) VALUES (?)', [token])]),
    ...gone.map((o) => sql('UPDATE children SET active = 0 WHERE id = ?', [o.id])),
    ...saveContacts([{ token, contacts }]),
  ];
  for (const s of children) {
    const values = [s.schoolId, s.first, s.last, s.isClass, s.i2aClass];
    if (s.id === null) {
      statements.push(
        // A child who left keeps their school ID, so let go of it if they are being added back.
        sql('UPDATE children SET school_id = NULL WHERE school_id = ? AND active = 0', [s.schoolId]),
        sql(
          `INSERT INTO children (school_id, first_name, last_name, is_class_id, i2a_class_id, family_id)
           VALUES (?, ?, ?, ?, ?, (SELECT id FROM families WHERE token = ?))`,
          [...values, token],
        ),
      );
    } else {
      statements.push(
        sql('UPDATE children SET school_id = ?, first_name = ?, last_name = ?, is_class_id = ?, i2a_class_id = ? WHERE id = ?', [...values, s.id]),
      );
    }
  }
  await guarded(batch(statements), {
    duplicate: 'Another child already has that school ID.',
    reference: 'That class no longer exists. Please refresh the page.',
  });
}

/** Replaces a family's link, for when it has gone to the wrong person. The old one stops working at once. */
export async function newLink(body: Body): Promise<void> {
  await run('UPDATE families SET token = ?, failed_attempts = 0, locked_until = 0 WHERE id = ?', [
    crypto.randomUUID(),
    integer(body.familyId, 'a family'),
  ]);
}
