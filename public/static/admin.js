import { api, date, h, minutesOf, range, select, SUBJECTS, time } from './common.js';

const app = document.getElementById('app');
const dialog = document.getElementById('dialog');
const VIEWS = { plan: 'Day plan', bookings: 'All bookings', families: 'Families', setup: 'Setup' };

let data;
let view = 'plan';
let dayId;
let message = null; // { ok, text }
const filter = { search: '', day: '', teacher: '' };
const familyFilter = { search: '', status: '' };

const OUTDATED = 'This child has left or changed teacher since booking, so this visit needs checking.';
const classesOf = (a) => [a.is_class, a.i2a_class].filter(Boolean).join(', ');

const brand = () =>
  h('div', { class: 'brand' }, h('img', { src: '/static/brand/tree.png', alt: '', width: 42, height: 31 }),
    h('span', {}, h('span', { class: 'brand-name' }, 'HIKMAH'), h('span', { class: 'brand-sub' }, 'Consultations admin')));

async function load() {
  data = await api('GET', 'admin/overview');
  if (!data.days.some((d) => d.id === dayId)) {
    const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
    dayId = (data.days.find((d) => d.day >= now) ?? data.days.at(-1))?.id;
  }
}

/** Runs a change, then reloads everything and shows how it went. */
async function change(method, path, body, done) {
  try {
    await api(method, `admin/${path}`, body);
    message = done ? { ok: true, text: done } : null;
  } catch (error) {
    if (error.status === 401) return signIn(error.message);
    // Drawing the page again would throw away what was typed, so leave the form as it is.
    if (view === 'setup' || dialog.open) return alert(error.message);
    message = { ok: false, text: error.message };
  }
  dialog.close();
  await load();
  render();
}

function signIn(error) {
  if (dialog.open) dialog.close();
  data = undefined;
  const input = h('input', { type: 'password', required: true, autocomplete: 'current-password' });
  app.replaceChildren(h('main', { class: 'wrap' }, brand(), h('h1', {}, 'Sign in'),
    error && h('p', { class: 'err', role: 'alert' }, error),
    h('form', {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault();
        try {
          await api('POST', 'admin/login', { password: input.value });
          await load();
          render();
        } catch (failure) {
          signIn(failure.message);
        }
      },
    }, h('label', { class: 'field' }, 'Admin password', input), h('button', { class: 'btn' }, 'Sign in'))));
  input.focus();
}

// ---------------------------------------------------------------- Day plan

const checkPill = (a) => [
  a.outdated ? h('span', { class: 'pill bad', title: OUTDATED }, 'Check') : null,
  a.email_failed ? h('span', { class: 'pill bad', title: 'The email to this teacher could not be sent, so please tell them about this visit.' }, 'Teacher not emailed') : null,
];

function details(a) {
  dialog.className = '';
  const others = data.appointments.filter((x) => x.booking_id === a.booking_id && x.id !== a.id);
  const row = (label, value) => value && [h('dt', {}, label), h('dd', {}, value)];
  dialog.replaceChildren(h('div', { class: 'stack' },
    h('h2', {}, a.child_name),
    h('dl', {},
      row('When', `${date(a.day)}, ${range(a.start_min, a.slots)}`),
      row('Teacher', [a.teacher_name, a.room].filter(Boolean).join(', ')),
      row('Subject', SUBJECTS[a.subject]),
      others.map((o) => row('Also', `${date(o.day, 'short')}, ${range(o.start_min, o.slots)} with ${o.teacher_name}`)),
      row('Classes', classesOf(a)),
      row('Booked by', a.parent_name),
      row('Mobile', h('a', { href: `tel:${a.phone.replace(/[^\d+]/g, '')}` }, a.phone)),
      row('Note', a.notes)),
    a.outdated ? h('p', { class: 'err' }, OUTDATED) : null,
    h('div', { class: 'actions' },
      h('button', { class: 'btn sm', onclick: () => dialog.close() }, 'Close'),
      h('button', {
        class: 'btn sm danger',
        onclick: () => {
          const what = others.length ? 'both consultations' : 'the consultation';
          if (!confirm(`Cancel ${what} for ${a.child_name}? The parent is not told automatically.`)) return;
          dialog.close();
          change('DELETE', `bookings/${a.booking_id}`, undefined, `The booking for ${a.child_name} is cancelled.`);
        },
      }, 'Cancel booking'))));
  dialog.showModal();
}

function planView() {
  const day = data.days.find((d) => d.id === dayId);
  if (!day || !data.teachers.length) {
    return [h('h1', {}, 'Day plan'), h('p', { class: 'note' }, 'Import your student list in Families, then add the consultation days in Setup.')];
  }
  const appointments = data.appointments.filter((a) => a.day_id === dayId);
  const at = new Map();
  for (const a of appointments) for (let i = 0; i < a.slots; i++) at.set(`${a.teacher_id}:${a.start_min + i * 10}`, a);
  const blocked = new Set(data.blocked.filter((b) => b.day_id === dayId).map((b) => `${b.teacher_id}:${b.start_min}`));
  const total = ((day.end_min - day.start_min) / 10) * data.teachers.length;

  const cell = (teacher, start) => {
    const key = `${teacher.id}:${start}`;
    const a = at.get(key);
    if (a && a.start_min !== start) return null; // covered by the row above
    if (a) {
      return h('td', { rowspan: a.slots }, h('button', { class: `cell booked ${a.subject}`, onclick: () => details(a) },
        h('b', {}, a.child_name), `${a.parent_name}${a.subject === 'both' ? '' : `, ${SUBJECTS[a.subject]}`}`, checkPill(a)));
    }
    const isBlocked = blocked.has(key);
    return h('td', {}, h('button', {
      class: `cell ${isBlocked ? 'blocked' : 'free'}`,
      title: isBlocked ? 'Open this slot again' : 'Block this slot, for example for a break',
      'aria-label': `${teacher.name}, ${time(start)}, ${isBlocked ? 'blocked. Open again' : 'free. Block'}`,
      onclick: () => change('POST', 'blocks', { dayId, teacherId: teacher.id, start, blocked: !isBlocked }),
    }, isBlocked ? 'Blocked' : 'Free'));
  };
  const rows = [];
  for (let start = day.start_min; start < day.end_min; start += 10) {
    rows.push(h('tr', {}, h('th', { scope: 'row' }, time(start)), data.teachers.map((teacher) => cell(teacher, start))));
  }
  const stat = (label, value) => h('div', { class: 'stat' }, h('strong', {}, value), h('span', { class: 'small muted' }, label));
  return [
    h('div', { class: 'head' },
      h('div', {}, h('h1', {}, 'Day plan'), h('p', { class: 'muted' }, date(day.day))),
      h('button', { class: 'btn sm sec noprint', onclick: () => print() }, 'Print')),
    data.days.length > 1 && h('div', { class: 'chips noprint' }, data.days.map((d) =>
      h('button', { class: 'chip', 'aria-pressed': String(d.id === dayId), onclick: () => { dayId = d.id; render(); } }, date(d.day, 'short')))),
    h('div', { class: 'stats noprint' },
      stat('Children', new Set(appointments.map((a) => a.booking_id)).size),
      stat('Consultations', appointments.length),
      stat('Slots still free', total - at.size - blocked.size),
      stat('First and last', appointments.length
        ? `${time(appointments[0].start_min)}–${time(Math.max(...appointments.map((a) => a.start_min + a.slots * 10)))}`
        : 'None yet')),
    h('div', { class: 'key noprint' }, h('span', {}, h('i', { class: 'both' }), 'Both subjects together'), h('span', {}, h('i'), 'One subject'),
      h('span', {}, h('i', { class: 'blocked' }), 'Blocked'), h('span', {}, 'Click a booking for details, or a free slot to block it.')),
    h('div', { class: 'tablebox' }, h('table', { class: 'plan' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Time'), data.teachers.map((t) => h('th', { scope: 'col' }, t.name, h('small', {}, t.room))))),
      h('tbody', {}, rows))),
  ];
}

// ---------------------------------------------------------------- All bookings

function filtered() {
  const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean);
  return data.appointments.filter((a) => {
    const text = [a.child_name, a.parent_name, a.phone, a.phone.replace(/\s/g, ''), a.is_class, a.i2a_class].join(' ').toLowerCase();
    return (!filter.day || a.day_id === Number(filter.day)) && (!filter.teacher || a.teacher_id === Number(filter.teacher)) && words.every((w) => text.includes(w));
  });
}

function saveCsv(name, rows) {
  // A leading = + - or @ would run as a formula in Excel, so those cells are marked as text.
  const cell = (value) => `"${String(value).replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
  // The byte order mark tells Excel the file is UTF-8, so names with accents open correctly.
  const url = URL.createObjectURL(new Blob(['\ufeff', rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  h('a', { href: url, download: name }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

const download = () =>
  saveCsv('consultations.csv', [
    ['Date', 'Start', 'Finish', 'Teacher', 'Room', 'Subject', 'Child', 'Islamic Studies class', 'Ilm to Amal class', 'Booked by', 'Mobile', 'Note'],
    ...filtered().map((a) => [a.day, time(a.start_min), time(a.start_min + a.slots * 10), a.teacher_name, a.room, SUBJECTS[a.subject],
      a.child_name, a.is_class ?? '', a.i2a_class ?? '', a.parent_name, a.phone, a.notes]),
  ]);

function bookingRows() {
  const list = filtered();
  if (!list.length) return [h('tr', {}, h('td', { colspan: 7, class: 'muted' }, 'No bookings match.'))];
  return list.map((a) => h('tr', {},
    h('td', { class: 'nowrap' }, h('strong', {}, range(a.start_min, a.slots)), h('div', { class: 'small muted' }, date(a.day, 'short'))),
    h('td', { class: 'nowrap' }, a.teacher_name, h('div', { class: 'small muted' }, a.room)),
    h('td', {}, SUBJECTS[a.subject]),
    h('td', {}, a.child_name, ' ', checkPill(a), h('div', { class: 'small muted' }, classesOf(a))),
    h('td', {}, a.parent_name, h('div', { class: 'small muted' }, a.phone)),
    h('td', { class: 'small' }, a.notes),
    h('td', { class: 'noprint' }, h('button', { class: 'btn sm sec', onclick: () => details(a) }, 'Open'))));
}

function bookingsView() {
  const body = h('tbody', {}, bookingRows());
  const update = (name) => (event) => {
    filter[name] = event.target.value;
    body.replaceChildren(...bookingRows());
  };
  return [
    h('div', { class: 'head' }, h('h1', {}, 'All bookings'), h('div', { class: 'actions noprint' },
      h('button', { class: 'btn sm sec', onclick: () => print() }, 'Print'),
      h('button', { class: 'btn sm sec', onclick: download }, 'Download for Excel'))),
    h('div', { class: 'filters noprint' },
      h('label', { class: 'field' }, 'Search', h('input', { type: 'search', placeholder: 'Child, parent, phone or class', value: filter.search, oninput: update('search') })),
      h('label', { class: 'field' }, 'Day', select({ onchange: update('day') }, [['', 'All days'], ...data.days.map((d) => [d.id, date(d.day, 'short')])], filter.day)),
      h('label', { class: 'field' }, 'Teacher', select({ onchange: update('teacher') }, [['', 'All teachers'], ...data.teachers.map((t) => [t.id, t.name])], filter.teacher))),
    h('div', { class: 'tablebox' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Time', 'Teacher', 'Subject', 'Child', 'Booked by', 'Note'].map((t) => h('th', { scope: 'col' }, t)), h('th', { class: 'noprint' }))), body)),
  ];
}

// ---------------------------------------------------------------- Families

const childName = (s) => `${s.first_name} ${s.last_name}`.trim();
const waiting = (family) => family.children.filter((s) => !s.booked).length;
const mobileOf = (k) => k.mobile || k.mobile2;

function shownFamilies() {
  const words = familyFilter.search.toLowerCase().split(/\s+/).filter(Boolean);
  return data.families.filter((f) => {
    const text = [...f.children.map(childName), ...f.contacts.flatMap((k) => [k.name, k.mobile, k.mobile.replace(' ', ''), k.email])].join(' ').toLowerCase();
    const status = { '': true, waiting: waiting(f) > 0, booked: waiting(f) === 0, noemail: !f.contacts.some((k) => k.email), notemailed: f.contacts.some((k) => k.email && !k.invited_at) }[familyFilter.status];
    return status && words.every((w) => text.includes(w));
  });
}

/** The button that emails a parent the booking link, and when that was last done. */
function invite(family, contact) {
  const sent = contact.invited_at;
  const button = h('button', {
    class: 'btn sm sec',
    'aria-label': `Email the booking link to ${contact.name}`,
    onclick: async () => {
      if (sent && !confirm(`${contact.name} has already been emailed. Send the link again?`)) return;
      button.disabled = true; // the mail server can take several seconds
      button.textContent = 'Sending…';
      try {
        await api('POST', 'admin/invite', { familyId: family.id, email: contact.email });
        // Another parent in the family can share the address.
        for (const k of data.families.flatMap((f) => f.contacts)) if (k.email.toLowerCase() === contact.email.toLowerCase()) k.invited_at = Date.now();
      } catch (error) {
        if (error.status === 401) return signIn(error.message);
        alert(`The email to ${contact.name} was not sent. ${error.message}`);
      }
      box.replaceWith(invite(family, contact));
    },
  }, sent ? 'Email again' : 'Email link');
  const box = h('span', { class: 'actions' }, button,
    sent && h('span', { class: 'pill done' }, `Emailed ${new Date(sent).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' })}`));
  return box;
}

function familyRows() {
  const list = shownFamilies();
  if (!list.length) return [h('tr', {}, h('td', { colspan: 3, class: 'muted' }, data.families.length ? 'No families match.' : 'No families yet. Import your student list to begin.'))];
  return list.map((f) => h('tr', {},
    h('td', {}, f.children.map((s) => h('div', {}, childName(s), ' ', h('span', { class: `pill ${s.booked ? 'done' : 'todo'}` }, s.booked ? 'Booked' : 'Not booked')))),
    h('td', {}, f.contacts.map((k) => h('div', { class: 'editor' }, h('span', {}, `${k.name} `, h('span', { class: 'small muted' }, [mobileOf(k) || 'No mobile', k.email || 'No email'].join(', '))), k.email && invite(f, k)))),
    h('td', {}, h('button', { class: 'btn sm sec', onclick: () => editFamily(f) }, 'Edit'))));
}

function familiesView() {
  const body = h('tbody', {}, familyRows());
  const update = (name) => (event) => {
    familyFilter[name] = event.target.value;
    body.replaceChildren(...familyRows());
  };
  const file = h('input', {
    type: 'file', accept: '.csv,text/csv', hidden: true,
    onchange: () => { checkList(file.files[0]); file.value = ''; },
  });
  const children = data.families.flatMap((f) => f.children);
  return [
    h('div', { class: 'head' },
      h('div', {}, h('h1', {}, 'Families'), h('p', { class: 'muted' }, `${data.families.length} families, ${children.length} children, ${children.filter((s) => !s.booked).length} not booked yet`)),
      h('div', { class: 'actions' }, file,
        h('button', { class: 'btn sm', onclick: () => file.click() }, 'Import student list'),
        h('button', { class: 'btn sm sec', onclick: () => editFamily() }, 'Add a family'),
        h('button', {
          class: 'btn sm sec',
          onclick: () => saveCsv('parents.csv', [['Children', 'Parent', 'Mobile', 'Email'],
            ...shownFamilies().flatMap((f) => f.contacts.map((k) => [f.children.map(childName).join(', '), k.name, mobileOf(k), k.email]))]),
        }, 'Download list'))),
    h('p', { class: 'note' }, 'All parents use the same link: ', h('strong', {}, location.origin), '. They enter an email address listed here, are emailed a code, and see only their own children.'),
    data.failedEmails > 0 && h('p', { class: 'err', role: 'alert' }, `${data.failedEmails} sign-in ${data.failedEmails === 1 ? 'email' : 'emails'} could not be sent in the last day. Send a test email in Setup to see why.`),
    h('div', { class: 'filters' },
      h('label', { class: 'field' }, 'Search', h('input', { type: 'search', placeholder: 'Child, parent, phone or email', value: familyFilter.search, oninput: update('search') })),
      h('label', { class: 'field' }, 'Show', select({ onchange: update('status') },
        [['', 'All families'], ['waiting', 'Not booked yet'], ['booked', 'Fully booked'], ['notemailed', 'Not emailed yet'], ['noemail', 'No email address']], familyFilter.status))),
    h('div', { class: 'tablebox' }, h('table', {},
      h('thead', {}, h('tr', {}, ['Children', 'Parents', ''].map((t) => h('th', { scope: 'col' }, t)))), body)),
  ];
}

async function checkList(file) {
  if (!file) return;
  // Excel on Windows can save CSV in an older encoding, which would garble accented names.
  const bytes = await file.arrayBuffer();
  let csv;
  try {
    csv = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  } catch {
    csv = new TextDecoder('windows-1252').decode(bytes);
  }
  let found;
  try {
    found = await api('POST', 'admin/import', { csv });
  } catch (error) {
    if (error.status === 401) return signIn(error.message);
    return alert(error.message);
  }
  const noTeacher = found.classes.filter((c) => !c.teacher).map((c) => c.name);
  const booked = found.leaving.filter((s) => s.booked).map((s) => s.name);
  dialog.className = 'wide';
  dialog.replaceChildren(h('div', { class: 'stack' },
    h('h2', {}, 'Check before importing'),
    h('p', {}, `${found.children} children in ${found.families} families and ${found.classes.length} classes. Nothing has changed yet.`),
    noTeacher.length ? h('p', { class: 'note' }, `No teacher in the file for ${noTeacher.join(', ')}. Set one in Setup if they have none.`) : null,
    found.leaving.length ? h('p', { class: 'note' }, `Not in this file, so they will be taken off the list: ${found.leaving.map((s) => s.name).join(', ')}.${booked.length ? ` Still booked: ${booked.join(', ')}.` : ''}`) : null,
    found.problems.length ? h('div', {}, h('h3', {}, `To check (${found.problems.length})`), h('ul', { class: 'problems' }, found.problems.map((p) => h('li', {}, p)))) : null,
    h('div', { class: 'actions' },
      h('button', { class: 'btn sm', onclick: () => change('POST', 'import', { csv, apply: true }, 'The student list is imported.') }, 'Import'),
      h('button', { class: 'btn sm sec', onclick: () => dialog.close() }, 'Cancel'))));
  dialog.showModal();
}

function editFamily(family) {
  const line = (fields, removable) => {
    const row = h('div', { class: 'person' }, fields, removable && h('button', { type: 'button', class: 'btn sm danger', onclick: () => row.remove() }, 'Remove'));
    return row;
  };
  const box = (label, name, value, props = {}) => h('input', { placeholder: label, 'aria-label': label, name, value: value ?? '', maxlength: 80, ...props });
  const classBox = (subject, name, value) => select({ name, 'aria-label': `${SUBJECTS[subject]} class` },
    [['', `No ${SUBJECTS[subject]} class`], ...data.classes.filter((c) => c.subject === subject).map((c) => [c.id, c.name])], value);
  const parentLine = (k) => line([box('Name', 'name', k?.name, { required: true }), box('Mobile', 'mobile', k?.mobile, { type: 'tel' }),
    box('Second mobile', 'mobile2', k?.mobile2, { type: 'tel' }), box('Email', 'email', k?.email, { type: 'email', maxlength: 120 })], true);
  const childLine = (s) => {
    const row = line([box('First name', 'firstName', s?.first_name, { required: true }), box('Surname', 'lastName', s?.last_name),
      box('School ID', 'schoolId', s?.school_id, { maxlength: 60 }), classBox('is', 'isClassId', s?.is_class_id), classBox('i2a', 'i2aClassId', s?.i2a_class_id)], true);
    if (s) row.dataset.id = s.id;
    return row;
  };
  const parents = h('div', { class: 'stack' }, family ? family.contacts.map(parentLine) : parentLine());
  const children = h('div', { class: 'stack' }, family ? family.children.map(childLine) : childLine());
  const read = (list) => [...list.children].map((row) => ({
    ...Object.fromEntries([...row.querySelectorAll('[name]')].map((field) =>
      [field.name, field.tagName === 'SELECT' ? (field.value ? Number(field.value) : null) : field.value])),
    id: row.dataset.id ? Number(row.dataset.id) : undefined,
  }));
  dialog.className = 'wide';
  dialog.replaceChildren(h('form', {
    class: 'stack',
    onsubmit: (event) => {
      event.preventDefault();
      change('POST', 'families', { id: family?.id, contacts: read(parents), children: read(children) }, 'Family saved.');
    },
  },
    h('h2', {}, family ? 'Edit family' : 'Add a family'),
    h('p', { class: 'small muted' }, 'The next student list import replaces these details for children with a school ID, so update the spreadsheet too.'),
    h('h3', {}, 'Parents'), parents,
    h('div', {}, h('button', { type: 'button', class: 'btn sm sec', onclick: () => parents.append(parentLine()) }, 'Add a parent')),
    h('h3', {}, 'Children'), children,
    h('div', {}, h('button', { type: 'button', class: 'btn sm sec', onclick: () => children.append(childLine()) }, 'Add a child')),
    h('div', { class: 'actions' }, h('button', { class: 'btn sm' }, 'Save'), h('button', { type: 'button', class: 'btn sm sec', onclick: () => dialog.close() }, 'Close'))));
  dialog.showModal();
}

// ---------------------------------------------------------------- Setup

/** One editable line. Without an item it is the line for adding a new one. */
function editor(resource, item, name, fields, read) {
  return h('form', {
    class: 'editor',
    onsubmit: (event) => {
      event.preventDefault();
      change('POST', resource, { ...read(), id: item?.id }, item ? `${name} saved.` : `${name} added.`);
    },
  }, fields,
    h('button', { class: `btn sm ${item ? 'sec' : ''}` }, item ? 'Save' : 'Add'),
    item && h('button', {
      type: 'button',
      class: 'btn sm danger',
      onclick: () => confirm(`Remove this ${name.toLowerCase()}?`) && change('DELETE', `${resource}/${item.id}`, undefined, `${name} removed.`),
    }, 'Remove'));
}

function teacherEditor(teacher) {
  const name = h('input', { required: true, maxlength: 80, placeholder: 'Teacher’s name', 'aria-label': 'Teacher’s name', value: teacher?.name ?? '' });
  const room = h('input', { maxlength: 60, placeholder: 'Room', 'aria-label': 'Room', value: teacher?.room ?? '' });
  const email = h('input', { type: 'email', maxlength: 120, placeholder: 'Email', 'aria-label': 'Email', value: teacher?.email ?? '' });
  return editor('teachers', teacher, 'Teacher', [name, room, email], () => ({ name: name.value, room: room.value, email: email.value }));
}

function classEditor(subject, item) {
  const name = h('input', { required: true, maxlength: 60, placeholder: 'Class name', 'aria-label': 'Class name', value: item?.name ?? '' });
  const teacher = select({ 'aria-label': 'Teacher' }, [['', 'No teacher yet'], ...data.teachers.map((t) => [t.id, t.name])], item?.teacher_id);
  return editor('classes', item, 'Class', [name, teacher], () => ({ subject, name: name.value, teacherId: teacher.value ? Number(teacher.value) : null }));
}

function dayEditor(item) {
  const day = h('input', { type: 'date', required: true, 'aria-label': 'Date', value: item?.day ?? '' });
  const start = h('input', { type: 'time', step: 600, required: true, 'aria-label': 'Start', value: item ? time(item.start_min) : '' });
  const end = h('input', { type: 'time', step: 600, required: true, 'aria-label': 'Finish', value: item ? time(item.end_min) : '' });
  return editor('days', item, 'Day', [day, start, end], () => ({ day: day.value, start: minutesOf(start.value), end: minutesOf(end.value) }));
}

function setupView() {
  const { settings } = data;
  const title = h('input', { required: true, maxlength: 80, value: settings.title });
  const open = select({}, [['1', 'Open: parents can book'], ['0', 'Closed']], String(settings.booking_open));
  const combined = select({}, [['2', '20 minutes (two slots together)'], ['1', '10 minutes (one slot)']], String(settings.combined_slots));
  const card = (heading, hint, ...content) => h('section', { class: 'card' }, h('div', {}, h('h2', {}, heading), h('p', { class: 'small muted' }, hint)), content);
  const classes = (subject) => [...data.classes.filter((c) => c.subject === subject).map((c) => classEditor(subject, c)), classEditor(subject)];
  const testTo = h('input', { type: 'email', required: true, maxlength: 120, placeholder: 'you@example.com' });
  return [
    h('h1', {}, 'Setup'),
    h('div', { class: 'setup' },
      card('Booking', 'The link to send parents is in Families.',
        h('form', {
          class: 'stack',
          onsubmit: (event) => {
            event.preventDefault();
            change('POST', 'settings', { title: title.value, open: open.value === '1', combinedSlots: Number(combined.value) }, 'Settings saved.');
          },
        },
          h('label', { class: 'field' }, 'Title parents see', title),
          h('label', { class: 'field' }, 'Booking', open),
          h('label', { class: 'field' }, 'Visit length when one teacher takes both subjects', combined, h('small', {}, 'Bookings already made keep their length.')),
          h('button', { class: 'btn sm' }, 'Save settings'))),
      card('Email', 'Send yourself a test to check that the portal can email parents. It should arrive within a few minutes, so check your junk folder too.',
        h('form', {
          class: 'stack',
          onsubmit: async (event) => {
            event.preventDefault();
            const button = event.submitter;
            button.disabled = true; // the mail server can take several seconds
            await change('POST', 'test-email', { email: testTo.value }, `The mail server accepted the test email to ${testTo.value}. Now check that it arrives.`);
            button.disabled = false;
          },
        }, h('label', { class: 'field' }, 'Your email address', testTo), h('button', { class: 'btn sm' }, 'Send a test email'))),
      card('Consultation days', 'Date, start and finish. Times are split into 10-minute slots. Removing a day that has passed clears its bookings.', data.days.map((d) => dayEditor(d)), dayEditor()),
      card('Teachers', 'The room is shown to parents who have booked. Teachers with an email address here are emailed when a visit with them is booked or cancelled.', data.teachers.map((t) => teacherEditor(t)), teacherEditor()),
      card('Islamic Studies classes', 'A new teacher applies to new bookings only.', classes('is')),
      card('Ilm to Amal classes', 'A new teacher applies to new bookings only.', classes('i2a'))),
  ];
}

// ---------------------------------------------------------------- Page

function render() {
  const content = { plan: planView, bookings: bookingsView, families: familiesView, setup: setupView }[view]();
  // Drawing the plan again would otherwise jump back to the first teacher.
  const scrolled = app.querySelector('.tablebox')?.scrollLeft ?? 0;
  app.replaceChildren(h('div', { class: 'admin' },
    h('aside', { class: 'side' }, brand(), h('nav', { 'aria-label': 'Admin' },
      Object.entries(VIEWS).map(([key, label]) => h('button', {
        'aria-current': view === key && 'page', onclick: () => { view = key; message = null; render(); },
      }, label)),
      h('button', { onclick: async () => { await api('POST', 'admin/logout', {}).catch(() => {}); signIn(); } }, 'Log out'))),
    h('main', { class: 'main' },
      message && h('p', { class: `${message.ok ? 'ok' : 'err'} noprint`, role: message.ok ? 'status' : 'alert' }, message.text), content)));
  const box = app.querySelector('.tablebox');
  if (box) box.scrollLeft = scrolled;
}

// The plan keeps itself current. Setup is left alone, so half-typed changes are never lost.
setInterval(async () => {
  if (!data || view !== 'plan' || dialog.open || document.hidden) return;
  try {
    await load();
    if (view === 'plan' && !dialog.open) render();
  } catch (error) {
    if (error.status === 401) signIn('Please sign in again.');
  }
}, 20_000);

try {
  await load();
  render();
} catch (error) {
  signIn(error.status === 401 ? undefined : error.message);
}
