import { api, ask, date, h, icon, inBreak, minutesOf, range, select, SUBJECTS, time, timesOn } from './common.js';

const app = document.getElementById('app');
const dialog = document.getElementById('dialog');
const VIEWS = { plan: 'Day plan', bookings: 'All bookings', families: 'Families', setup: 'Setup' };

let data;
let view = 'plan';
let dayId;
let planColumn = ''; // one column's key, or '' for all of them
let setupTab = 'booking';
let tasksOpen = true;
let unsaved = () => false; // whether the page on screen has changes that are not saved
const filter = { search: '', day: '', teacher: '', check: '' };
const familyFilter = { search: '', status: '' };

const OUTDATED = 'This child has left or changed teacher since booking, so this visit needs checking.';
const NOT_EMAILED = 'The email to this teacher could not be sent, so please tell them about this visit.';
const AWAY = 'The teacher is now away on this day, so this visit needs moving or cancelling. The parent has not been told.';
const needsCheck = (a) => a.outdated || a.away || a.email_failed;
const isAway = (dayId, teacherId) => data.absences.some((x) => x.day_id === dayId && x.teacher_id === teacherId);
const classesOf = (a) => [a.is_class, a.i2a_class].filter(Boolean).join(', ');

const brand = () =>
  h('div', { class: 'brand' }, h('img', { src: '/static/brand/tree.png', alt: '', width: 42, height: 31 }),
    h('span', {}, h('span', { class: 'brand-name' }, 'HIKMAH'), h('span', { class: 'brand-sub' }, 'Consultations admin')));

/** Shows how something went, over the page so it is seen wherever they have scrolled to. An error stays until it is closed. */
let toastTimer;
function toast(text, ok = true, action) {
  clearTimeout(toastTimer);
  document.querySelector('.toast')?.remove();
  const box = h('div', { class: `toast ${ok ? '' : 'bad'}`, role: ok ? 'status' : 'alert' }, h('span', {}, text),
    action && h('button', { class: 'link', onclick: () => { box.remove(); action.run(); } }, action.label),
    h('button', { class: 'close', 'aria-label': 'Close', onclick: () => box.remove() }, icon('close')));
  document.body.append(box);
  if (ok) toastTimer = setTimeout(() => box.remove(), 7000);
}

/** Shows an error where it can be seen: inside the open window, or over the page. */
function fail(text) {
  if (!dialog.open) return toast(text, false);
  dialog.querySelector('.err.failed')?.remove();
  const box = h('p', { class: 'err failed', role: 'alert' }, text);
  dialog.querySelector('.stack').append(box);
  box.scrollIntoView({ block: 'nearest' });
}

const titled = (title, ...extra) => h('div', { class: 'between' }, h('div', {}, h('h2', {}, title), extra),
  h('button', { type: 'button', class: 'close', 'aria-label': 'Close', onclick: () => dialog.close() }, icon('close')));

async function load() {
  data = await api('GET', 'admin/overview');
  if (!data.days.some((d) => d.id === dayId)) {
    const now = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
    dayId = (data.days.find((d) => d.day >= now) ?? data.days.at(-1))?.id;
  }
}

/** Runs a change, then reloads everything and shows how it went. Returns whether it worked. */
async function change(method, path, body, done, action) {
  try {
    await api(method, `admin/${path}`, body);
    dialog.close();
    await load();
  } catch (error) {
    if (error.status === 401) signIn(error.message);
    else fail(error.message);
    return false;
  }
  render();
  if (done) toast(done, true, action);
  return true;
}

/** Leaves the page on screen, unless they want to go back and save first. */
async function show(next, prepare) {
  if (unsaved() && !(await ask('Leave without saving?', 'You have changes on this page that are not saved.', 'Leave without saving', 'Stay here'))) return;
  prepare?.();
  view = next;
  render();
  scrollTo(0, 0);
}

function signIn(error) {
  if (dialog.open) dialog.close();
  data = undefined;
  unsaved = () => false;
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
  a.away ? h('span', { class: 'pill bad', title: AWAY }, 'Teacher away') : null,
  a.email_failed ? h('span', { class: 'pill bad', title: NOT_EMAILED }, 'Teacher not emailed') : null,
];

function details(a) {
  dialog.className = '';
  const others = data.appointments.filter((x) => x.booking_id === a.booking_id && x.id !== a.id);
  const row = (label, value) => value && [h('dt', {}, label), h('dd', {}, value)];
  dialog.replaceChildren(h('div', { class: 'stack' },
    titled(a.child_name),
    h('dl', {},
      row('When', `${date(a.day)}, ${range(a.start_min, a.minutes)}`),
      row('Teacher', [a.teacher_name, a.room].filter(Boolean).join(', ')),
      row('Subject', SUBJECTS[a.subject]),
      others.map((o) => row('Also', `${date(o.day, 'short')}, ${range(o.start_min, o.minutes)} with ${o.teacher_name}`)),
      row('Classes', classesOf(a)),
      row('Booked by', a.parent_name),
      row('Mobile', h('a', { href: `tel:${a.phone.replace(/[^\d+]/g, '')}` }, a.phone)),
      row('Note', a.notes)),
    a.outdated ? h('p', { class: 'err' }, OUTDATED) : null,
    a.away ? h('p', { class: 'err' }, AWAY) : null,
    a.email_failed ? h('p', { class: 'err' }, NOT_EMAILED) : null,
    h('div', {}, h('button', {
      class: 'btn sm danger',
      onclick: async () => {
        const sure = await ask(`Cancel ${others.length ? 'both visits' : 'the visit'} for ${a.child_name}?`,
          'The time is offered to other parents straight away. The parent is not told automatically.', 'Yes, cancel', 'Keep booking');
        if (sure) change('DELETE', `bookings/${a.booking_id}`, undefined, `The booking for ${a.child_name} is cancelled.`);
      },
    }, 'Cancel booking'))));
  dialog.showModal();
}

const openSetup = (tab) => show('setup', () => { setupTab = tab; });
const plural = (count, one, many = `${one}s`) => `${count} ${count === 1 ? one : many}`;

/** What the office still has to do, each with a button that goes straight to it. */
function tasks() {
  const noEmail = data.teachers.filter((t) => !t.email).length;
  const noRoom = data.teachers.filter((t) => !t.room).length;
  const noTeacher = data.classes.filter((c) => !c.teacher_id).length;
  const toCheck = data.appointments.filter(needsCheck).length;
  const notEmailed = data.families.filter(notEmailedYet).length;
  const list = [
    !data.families.length && ['Import your student list', 'Import', () => show('families')],
    !data.days.length && ['Add the consultation days', 'Add days', () => openSetup('days')],
    toCheck > 0 && [`${plural(toCheck, 'booking needs', 'bookings need')} checking`, 'See them', () => show('bookings', () => { Object.assign(filter, { search: '', day: '', teacher: '', check: '1' }); })],
    data.failedEmails > 0 && [`${plural(data.failedEmails, 'sign-in email')} could not be sent in the last day`, 'Test email', () => openSetup('email')],
    noTeacher > 0 && [`${plural(noTeacher, 'class has', 'classes have')} no teacher, so parents cannot book`, 'Set teachers', () => openSetup('classes')],
    noRoom > 0 && [`${plural(noRoom, 'teacher has', 'teachers have')} no room set`, 'Add rooms', () => openSetup('teachers')],
    noEmail > 0 && [`${plural(noEmail, 'teacher has', 'teachers have')} no email, so they are not told about bookings`, 'Add emails', () => openSetup('teachers')],
    !data.settings.booking_open && ['Booking is closed to parents', 'Open booking', () => openSetup('booking')],
    notEmailed > 0 && [`${plural(notEmailed, 'family has', 'families have')} a parent who has not been emailed the link`, 'See them', () => show('families', () => { Object.assign(familyFilter, { search: '', status: 'notemailed' }); })],
  ].filter(Boolean);
  if (!list.length) return null;
  return h('details', { class: 'tasks noprint', open: tasksOpen, ontoggle: (event) => { tasksOpen = event.target.open; } },
    h('summary', {}, `To do (${list.length})`),
    h('ul', {}, list.map(([text, label, run]) => h('li', {}, h('span', {}, text), h('button', { class: 'link', onclick: run }, label)))));
}

/** The time at the school, as minutes, if the day on screen is today. */
function minutesNow(day) {
  const [today, clock] = new Date().toLocaleString('sv-SE', { timeZone: 'Europe/London' }).split(' ');
  return today === day.day ? minutesOf(clock) : -1;
}

/** How long this teacher's visits are. If they have both kinds, the shorter one, so that either can be blocked or booked. */
function visitLength(teacher) {
  const { single_minutes: single, combined_minutes: combined } = data.settings;
  const teaches = (classId) => data.classes.find((c) => c.id === classId)?.teacher_id === teacher.id;
  const lengths = data.families.flatMap((f) => f.children).map((s) => [s.is_class_id, s.i2a_class_id].filter(teaches).length)
    .filter(Boolean).map((subjects) => (subjects === 2 ? combined : single));
  return lengths.length ? Math.min(...lengths) : single;
}

/** One teacher's day: the visits, the blocked times and the free times between them. */
function teacherTimes(teacher, day) {
  const mine = (x) => x.day_id === day.id && x.teacher_id === teacher.id;
  const at = new Map();
  for (const b of data.blocked.filter(mine)) at.set(b.start_min, true);
  for (const a of data.appointments.filter(mine)) for (let start = a.start_min; start < a.start_min + a.minutes; start++) at.set(start, a);
  return timesOn(day, visitLength(teacher), (start) => at.get(start));
}

/** Teachers with more visits still to be booked than free times, and how many visits do not fit. */
function shortOfTime() {
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/London' }).format(new Date());
  const visits = data.families.flatMap((f) => f.children).flatMap((s) => s.visits);
  return data.teachers.map((teacher) => {
    const days = data.days.filter((d) => d.day >= today && !isAway(d.id, teacher.id));
    const free = days.flatMap((d) => teacherTimes(teacher, d)).filter((slot) => !slot.by && !slot.short).length;
    return { name: teacher.name, short: visits.filter((v) => v.teacherId === teacher.id).length - free };
  }).filter((t) => t.short > 0).sort((a, b) => b.short - a.short);
}

/**
 * The columns of the day plan, one for each class. Classes that share a teacher and children, such as IS1 and I2A 1,
 * share a column, as the parents come once for both. In class order: IS1, IS2, I2A 2, and so on.
 */
function planColumns() {
  const children = data.families.flatMap((f) => f.children);
  const numberOf = (c) => Number(c.name.match(/\d+$/)?.[0] ?? Infinity);
  const order = (a, b) => (numberOf(a) === numberOf(b) ? 0 : numberOf(a) - numberOf(b)) || b.subject.localeCompare(a.subject) || a.name.localeCompare(b.name, 'en', { numeric: true });
  const columns = [];
  for (const c of data.classes.filter((x) => x.teacher_id).sort(order)) {
    const together = columns.find((column) => column.teacher.id === c.teacher_id
      && column.classes.some((x) => children.some((s) => [s.is_class_id, s.i2a_class_id].includes(x.id) && [s.is_class_id, s.i2a_class_id].includes(c.id))));
    if (together) together.classes.push(c);
    else columns.push({ key: `c${c.id}`, teacher: data.teachers.find((t) => t.id === c.teacher_id), classes: [c] });
  }
  // A teacher who has lost their classes can still have visits that were booked before.
  for (const teacher of data.teachers) {
    if (!columns.some((column) => column.teacher.id === teacher.id) && data.appointments.some((a) => a.teacher_id === teacher.id)) columns.push({ key: `t${teacher.id}`, teacher, classes: [] });
  }
  for (const column of columns) column.name = column.classes.map((c) => c.name).join(' and ') || column.teacher.name;
  return columns;
}

/** The column a visit belongs in. If the child has changed class since, it stays with the teacher they booked. */
function columnOf(a, columns) {
  const theirs = columns.filter((column) => column.teacher.id === a.teacher_id);
  return theirs.find((column) => column.classes.some((c) => a.subject !== (c.subject === 'is' ? 'i2a' : 'is') && c.name === (c.subject === 'is' ? a.is_class : a.i2a_class))) ?? theirs[0];
}

function planView() {
  const day = data.days.find((d) => d.id === dayId);
  if (!day || !data.teachers.length) {
    return [h('h1', {}, 'Day plan'), h('p', { class: 'muted' }, 'Your plan for each day will show here once these are done.'), tasks()];
  }
  const all = planColumns();
  if (!all.some((column) => column.key === planColumn)) planColumn = '';
  const homes = new Map(data.appointments.filter((a) => a.day_id === dayId).map((a) => [a.id, columnOf(a, all)]));
  const missing = ({ teacher, key }) => isAway(dayId, teacher.id) && ![...homes.values()].some((home) => home.key === key);
  // A teacher who is away takes up no room, unless a visit is still booked with them or they were asked for.
  const columns = all.filter((column) => (planColumn ? column.key === planColumn : !missing(column)));
  // Each teacher's times by when they start, as teachers can have visits of different lengths.
  for (const column of columns) column.times = new Map(teacherTimes(column.teacher, day).map((slot) => [slot.start, slot]));
  const appointments = data.appointments.filter((a) => a.day_id === dayId && columns.includes(homes.get(a.id)));
  // A teacher with two classes has one set of times, so theirs are counted once.
  const teachers = data.teachers.filter((t) => columns.some((column) => column.teacher.id === t.id));
  const free = teachers.filter((t) => !isAway(dayId, t.id)).flatMap((t) => teacherTimes(t, day)).filter((slot) => !slot.by && !slot.short).length;
  const now = minutesNow(day);

  const cell = (column, { start, end, by, short }) => {
    const { teacher } = column;
    const props = { rowspan: end - start, style: `height:${(end - start) * 8}px` };
    if (by?.id && homes.get(by.id) !== column) {
      return h('td', props, h('button', { class: 'cell elsewhere', title: `${teacher.name} is with another class`, onclick: () => details(by) }, `${time(start)} With ${homes.get(by.id).name}`));
    }
    if (by?.id) {
      return h('td', props, h('button', { class: `cell booked ${by.subject}`, onclick: () => details(by) },
        h('b', {}, by.child_name), h('div', { class: 'sub' }, [time(start), by.parent_name, column.classes.length !== 1 && by.subject !== 'both' && SUBJECTS[by.subject]].filter(Boolean).join(', ')),
        planColumn && h('div', {}, [by.phone, classesOf(by), by.notes].filter(Boolean).join(' · ')), checkPill(by)));
    }
    if (isAway(dayId, teacher.id)) return h('td', { ...props, class: 'away' });
    if (short) return h('td', props);
    return h('td', props, h('button', {
      class: `cell ${by ? 'blocked' : 'free'}`,
      title: by ? 'Open this time again' : 'Block this time, for example for a break',
      'aria-label': `${column.name}, ${time(start)}, ${by ? 'blocked. Open again' : 'free. Block'}`,
      onclick: () => block(teacher, start, end - start, !by),
    }, `${time(start)} `, h('span', {}, by ? 'Blocked' : 'Block this time')));
  };
  const rows = [];
  for (let start = day.start_min; start < day.end_min; start++) {
    if (inBreak(day, start)) {
      if (start === day.break_start) rows.push(h('tr', { class: 'break' }, h('th', { scope: 'row', class: now >= start && now < day.break_end && 'now' }, time(start)), h('td', { colspan: Math.max(1, columns.length) }, `Salah break until ${time(day.break_end)}`)));
      continue;
    }
    rows.push(h('tr', { class: start % 60 === 0 && 'hour' },
      start % 10 === 0 && h('th', { scope: 'row', rowspan: 10, class: now >= start && now < start + 10 && 'now' }, time(start)),
      columns.map((column) => column.times.has(start) && cell(column, column.times.get(start)))));
  }
  const awayOnDay = data.teachers.filter((t) => isAway(dayId, t.id));
  const classNames = (t) => all.filter((column) => column.teacher.id === t.id && column.classes.length).map((column) => column.name).join(' and ');
  const one = planColumn ? columns[0] : null;
  const stat = (label, value) => h('div', { class: 'stat' }, h('span', { class: 'small muted' }, label), h('strong', {}, value));
  const children = data.families.flatMap((f) => f.children).filter((s) => s.status !== 'away');
  return [
    h('div', { class: 'head' },
      h('div', {}, h('h1', {}, 'Day plan'), h('p', { class: 'muted' }, [date(day.day), one && one.name, one && one.classes.length > 0 && one.teacher.name].filter(Boolean).join(', '))),
      h('div', { class: 'actions noprint' },
        h('button', { class: 'btn sm', disabled: !appointments.length, title: !appointments.length && 'Nothing is booked yet', onclick: () => printSheets(day, appointments, one) }, one ? 'Print booked times' : 'Print each teacher’s times'),
        h('button', { class: 'btn sm sec', onclick: () => print() }, 'Print day plan'))),
    tasks(),
    h('div', { class: 'planbar noprint' },
      h('div', { class: 'segments', role: 'group', 'aria-label': 'Day' }, data.days.map((d) =>
        h('button', { class: 'chip', 'aria-pressed': String(d.id === dayId), onclick: () => { dayId = d.id; render(); } }, date(d.day, 'short')))),
      select({ 'aria-label': 'Class', onchange: (event) => { planColumn = event.target.value; render(); } },
        [['', 'All classes'], ...all.map((column) => [column.key, column.classes.length ? `${column.name}, ${column.teacher.name}` : column.name])], planColumn)),
    awayOnDay.length > 0 && h('p', { class: 'note noprint' }, `Away this day: ${awayOnDay.map((t) => (classNames(t) ? `${t.name} (${classNames(t)})` : t.name)).join(', ')}. Parents cannot book them. `,
      h('button', { class: 'link', onclick: () => openSetup('away') }, 'Change')),
    h('div', { class: 'stats noprint' },
      stat('Children booked, all days', `${children.filter((s) => s.status === 'booked').length} of ${children.length}`),
      stat('Visits this day', appointments.length),
      stat('Free times this day', free),
      stat('First and last visit', appointments.length
        ? `${time(appointments[0].start_min)}–${time(Math.max(...appointments.map((a) => a.start_min + a.minutes)))}`
        : 'None yet')),
    h('div', { class: 'key noprint' }, h('span', {}, h('i', { class: 'both' }), 'Both subjects together'), h('span', {}, h('i'), 'One subject'),
      h('span', {}, h('i', { class: 'blocked' }), 'Blocked'), h('span', {}, 'Press a booking for details, or an empty time to block it for a break.')),
    h('div', { class: 'tablebox planbox' }, h('table', { class: 'plan' },
      h('thead', {}, h('tr', {}, h('th', {}, 'Time'), columns.map(({ name, classes, teacher: t }) => h('th', { scope: 'col' }, name, classes.length > 0 && h('small', { class: 'teacher' }, t.name),
        isAway(dayId, t.id) ? h('small', {}, 'Away') : t.room ? h('small', {}, t.room) : h('small', { class: 'noprint' }, 'No room set'))))),
      h('tbody', {}, rows))),
  ];
}

/** Prints a page for each teacher with their booked visits, to hand out on the day, or one page for one column of the plan. Teachers with no visits are left out. */
function printSheets(day, appointments, column) {
  const visitsWith = Map.groupBy(appointments, (a) => a.teacher_id);
  const row = (a) => h('tr', {},
    h('td', { class: 'nowrap' }, h('strong', {}, range(a.start_min, a.minutes))),
    h('td', {}, h('strong', {}, a.child_name), h('div', {}, classesOf(a))),
    h('td', {}, SUBJECTS[a.subject]),
    h('td', {}, a.parent_name, h('div', {}, a.phone)),
    h('td', {}, a.notes));
  const pause = () => h('tr', { class: 'break' }, h('td', { colspan: 5 }, `${time(day.break_start)} to ${time(day.break_end)}: Salah break`));
  const sheets = h('div', { class: 'sheets' }, data.teachers.filter((t) => visitsWith.has(t.id)).map((t) => {
    const visits = visitsWith.get(t.id);
    const before = visits.filter((a) => a.start_min < day.break_start);
    return h('section', {},
      h('h1', {}, t.name),
      h('p', {}, [column?.classes.length > 0 && column.name, date(day.day), t.room, plural(visits.length, 'visit')].filter(Boolean).join(', ')),
      h('table', {}, h('thead', {}, h('tr', {}, ['Time', 'Child', 'Subject', 'Parent', 'Note'].map((text) => h('th', { scope: 'col' }, text)))),
        h('tbody', {}, before.map(row), day.break_end > 0 && pause(), visits.slice(before.length).map(row))));
  }));
  document.body.append(sheets);
  addEventListener('afterprint', () => sheets.remove(), { once: true });
  print();
}

function block(teacher, start, minutes, blocked) {
  const body = { dayId, teacherId: teacher.id, start, minutes };
  change('POST', 'blocks', { ...body, blocked }, `${time(start)} with ${teacher.name} is ${blocked ? 'blocked' : 'open again'}.`,
    { label: 'Undo', run: () => change('POST', 'blocks', { ...body, blocked: !blocked }) });
}

// ---------------------------------------------------------------- All bookings

function filtered() {
  const words = filter.search.toLowerCase().split(/\s+/).filter(Boolean);
  return data.appointments.filter((a) => {
    const text = [a.child_name, a.parent_name, a.phone, a.phone.replace(/\s/g, ''), a.is_class, a.i2a_class].join(' ').toLowerCase();
    return (!filter.check || needsCheck(a)) && (!filter.day || a.day_id === Number(filter.day)) && (!filter.teacher || a.teacher_id === Number(filter.teacher)) && words.every((w) => text.includes(w));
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
    ...filtered().map((a) => [a.day, time(a.start_min), time(a.start_min + a.minutes), a.teacher_name, a.room, SUBJECTS[a.subject],
      a.child_name, a.is_class ?? '', a.i2a_class ?? '', a.parent_name, a.phone, a.notes]),
  ]);

function bookingRows(list) {
  if (!list.length) return [h('tr', {}, h('td', { colspan: 7, class: 'muted' }, data.appointments.length ? 'No bookings match. Try clearing the search.' : 'No bookings yet. They will show here as soon as parents book.'))];
  return list.map((a) => h('tr', {},
    h('td', { class: 'nowrap' }, h('strong', {}, range(a.start_min, a.minutes)), h('div', { class: 'small muted' }, date(a.day, 'short'))),
    h('td', { 'data-label': 'Child' }, h('strong', {}, a.child_name), ' ', checkPill(a), h('div', { class: 'small muted' }, classesOf(a))),
    h('td', { 'data-label': 'Teacher' }, a.teacher_name, h('div', { class: 'small muted' }, a.room)),
    h('td', { 'data-label': 'Subject' }, SUBJECTS[a.subject]),
    h('td', { 'data-label': 'Booked by' }, a.parent_name, h('div', { class: 'small muted nowrap' }, a.phone)),
    h('td', { class: 'small', 'data-label': 'Note' }, a.notes),
    h('td', { class: 'noprint' }, h('button', { class: 'btn sm sec', 'aria-label': `Details of ${a.child_name}’s visit`, onclick: () => details(a) }, 'Details'))));
}

function bookingsView() {
  const body = h('tbody');
  const count = h('p', { class: 'muted', 'aria-live': 'polite' });
  const fill = () => {
    const list = filtered();
    body.replaceChildren(...bookingRows(list));
    count.textContent = list.length === data.appointments.length ? plural(list.length, 'visit') : `Showing ${list.length} of ${plural(data.appointments.length, 'visit')}`;
  };
  const update = (name) => (event) => {
    filter[name] = event.target.value;
    fill();
  };
  fill();
  return [
    h('div', { class: 'head' }, h('div', {}, h('h1', {}, 'All bookings'), count), h('div', { class: 'actions noprint' },
      h('button', { class: 'btn sm sec', onclick: () => print() }, 'Print'),
      h('button', { class: 'btn sm sec', onclick: download }, 'Download for Excel'))),
    h('div', { class: 'filters noprint' },
      h('label', { class: 'field' }, 'Search', h('input', { type: 'search', placeholder: 'Child, parent, phone or class', value: filter.search, oninput: update('search') })),
      h('label', { class: 'field' }, 'Day', select({ onchange: update('day') }, [['', 'All days'], ...data.days.map((d) => [d.id, date(d.day, 'short')])], filter.day)),
      h('label', { class: 'field' }, 'Teacher', select({ onchange: update('teacher') }, [['', 'All teachers'], ...data.teachers.map((t) => [t.id, t.name])], filter.teacher))),
    // Only when some need it, or while that filter is on, so it can always be turned off.
    (filter.check || data.appointments.some(needsCheck)) && h('div', { class: 'chips noprint' },
      [['', 'All'], ['1', 'Needs checking']].map(([value, label]) =>
        h('button', { class: 'chip', 'aria-pressed': String(filter.check === value), onclick: () => { filter.check = value; render(); } }, label))),
    h('div', { class: 'tablebox' }, h('table', { class: 'cards' },
      h('thead', {}, h('tr', {}, ['Time', 'Child', 'Teacher', 'Subject', 'Booked by', 'Note'].map((t) => h('th', { scope: 'col' }, t)), h('th', { class: 'noprint' }))), body)),
  ];
}

// ---------------------------------------------------------------- Families

const childName = (s) => `${s.first_name} ${s.last_name}`.trim();
const waiting = (family) => family.children.filter((s) => s.status === 'waiting').length;
/** Families where every child's teachers are away have nothing to book, so they are not chased. */
const nothingToBook = (family) => family.children.every((s) => s.status === 'away');
const notEmailedYet = (f) => !nothingToBook(f) && f.contacts.some((k) => k.email && !k.invited_at);
const CHILD_STATUS = { booked: ['done', 'Booked'], waiting: ['todo', 'Not booked'], away: ['todo', 'Teacher away'] };
const childPill = (s) => {
  const [look, label] = s.status === 'waiting' && s.booked ? ['todo', 'One more to book'] : CHILD_STATUS[s.status];
  return h('span', { class: `pill ${look}` }, label);
};
const mobileOf = (k) => k.mobile || k.mobile2;

const STATUSES = {
  '': ['All', () => true],
  waiting: ['Not booked', (f) => waiting(f) > 0],
  booked: ['Booked', (f) => waiting(f) === 0 && !nothingToBook(f)],
  away: ['Teacher away', nothingToBook],
  notemailed: ['Not emailed', notEmailedYet],
  noemail: ['No email address', (f) => !f.contacts.some((k) => k.email)],
};

function shownFamilies() {
  const words = familyFilter.search.toLowerCase().split(/\s+/).filter(Boolean);
  return data.families.filter((f) => {
    const text = [...f.children.map(childName), ...f.contacts.flatMap((k) => [k.name, k.mobile, k.mobile.replace(' ', ''), k.email])].join(' ').toLowerCase();
    return STATUSES[familyFilter.status][1](f) && words.every((w) => text.includes(w));
  });
}

/** The button that emails a parent the booking link, and when that was last done. */
function invite(family, contact) {
  const sent = contact.invited_at;
  const button = h('button', {
    class: 'btn sm sec',
    'aria-label': `Email the booking link to ${contact.name}`,
    onclick: async () => {
      if (sent && !(await ask('Send the link again?', `${contact.name} has already been emailed.`, 'Send again'))) return;
      button.disabled = true; // the mail server can take several seconds
      button.textContent = 'Sending…';
      try {
        await api('POST', 'admin/invite', { familyId: family.id, email: contact.email });
        // Another parent in the family can share the address.
        for (const k of data.families.flatMap((f) => f.contacts)) if (k.email.toLowerCase() === contact.email.toLowerCase()) k.invited_at = Date.now();
        toast(`The link is emailed to ${contact.name}.`);
      } catch (error) {
        if (error.status === 401) return signIn(error.message);
        toast(`The email to ${contact.name} was not sent. ${error.message}`, false);
      }
      box.replaceWith(invite(family, contact));
    },
  }, sent ? 'Email again' : 'Email link');
  const box = h('span', { class: 'actions' },
    sent && h('span', { class: 'pill done' }, `Emailed ${new Date(sent).toLocaleDateString('en-GB', { day: 'numeric', month: 'short', timeZone: 'Europe/London' })}`), button);
  return box;
}

/** Every address that "Email all parents" would send to. */
const toEmail = () => new Set(data.families.filter(notEmailedYet).flatMap((f) => f.contacts.filter((k) => k.email && !k.invited_at).map((k) => k.email.toLowerCase())));

/** The most emails that all of the portal may send in an hour. Most of it is used for this, and the rest is kept for sign-in codes. */
const HOURLY = [['50', '50 an hour, or not sure'], ['200', '200 an hour'], ['500', '500 an hour or more']];

function emailAll() {
  const count = toEmail().size;
  const short = shortOfTime();
  const limit = select({}, HOURLY, String(data.mailing.hourly_limit));
  const send = h('button', { class: 'btn' }, `Email ${plural(count, 'parent')}`);
  const howLong = h('p', { class: 'small muted', 'aria-live': 'polite' });
  const estimate = () => {
    // The same pace as the server keeps.
    const hours = count / Math.min(Number(limit.value) * 0.8, 300);
    howLong.textContent = `This takes about ${hours < 1 ? plural(Math.max(5, Math.ceil(hours * 12) * 5), 'minute') : plural(Math.ceil(hours), 'hour')}, or longer while many parents are signing in. You can close this page, and stop it at any time.`;
  };
  limit.addEventListener('change', estimate);
  estimate();
  dialog.className = '';
  dialog.replaceChildren(h('form', {
    class: 'stack',
    onsubmit: (event) => {
      event.preventDefault();
      send.disabled = true;
      change('POST', 'mailing', { hourlyLimit: Number(limit.value) }, 'The emails are on their way.').then(() => { send.disabled = false; });
    },
  },
    titled('Email all parents'),
    h('p', {}, `The booking link goes to ${plural(count, 'parent')} who ${count === 1 ? 'has' : 'have'} not had it yet. Nobody is emailed twice.`),
    !data.settings.booking_open && h('p', { class: 'err' }, 'Booking is closed, so parents cannot book yet. You can open it in Setup.'),
    !data.days.length && h('p', { class: 'err' }, 'There are no consultation days yet, so parents cannot book.'),
    data.days.length > 0 && short.length > 0 && h('div', { class: 'err' }, `${plural(short.length, 'teacher does', 'teachers do')} not have enough free time for every child, so some parents will not find a time:`,
      h('ul', {}, short.map((t) => h('li', {}, `${t.name}, short by ${plural(t.short, 'visit')}`)))),
    field('How many emails does your mail server allow?', limit),
    howLong,
    h('div', { class: 'choices' }, h('button', { type: 'button', class: 'btn sec', onclick: () => dialog.close() }, 'Go back'), send)));
  dialog.showModal();
}

/** How far "Email all parents" has got. */
function mailingCard() {
  const { active, total, left, failed, paused_until: paused, error } = data.mailing;
  if (!active && !failed.length) return null;
  const stop = (done) => change('DELETE', 'mailing', undefined, done);
  const problem = failed.length > 0 && h('p', { class: 'err' }, `Could not be sent to: ${failed.join(', ')}. Please check ${failed.length === 1 ? 'this address' : 'these addresses'}.`);
  if (!active) return h('section', { class: 'card mailing', 'aria-label': 'Emails to parents' }, problem, h('div', {}, h('button', { class: 'btn sm sec', onclick: () => stop() }, 'Close')));
  const sent = Math.max(0, total - left - failed.length);
  return h('section', { class: 'card mailing', 'aria-label': 'Emails to parents' },
    h('div', { class: 'between' }, h('div', {}, h('h2', {}, 'Emailing all parents'), h('p', { class: 'small muted' }, `${sent} of ${total} sent. This carries on if you close the page.`)),
      h('button', { class: 'btn sm danger', onclick: async () => {
        if (await ask('Stop emailing?', 'Parents who have been emailed keep their link. You can email the rest later.', 'Yes, stop', 'Carry on')) stop('Emailing has stopped.');
      } }, 'Stop')),
    h('progress', { max: total, value: sent, 'aria-label': 'Emails sent' }),
    error && h('p', { class: 'err' }, `The last email could not be sent. ${error} It tries again by itself${paused > Date.now() ? ` at ${new Date(paused).toLocaleTimeString('en-GB', { hour: '2-digit', minute: '2-digit', timeZone: 'Europe/London' })}` : ' soon'}.`),
    problem);
}

let updateFamilies; // redraws what the emails change, without touching a search being typed

function familyRows() {
  const list = shownFamilies();
  if (!list.length) return [h('tr', {}, h('td', { colspan: 3, class: 'muted' }, data.families.length ? 'No families match. Try another search or show all.' : 'No families yet. Import your student list to begin.'))];
  return list.map((f) => h('tr', {},
    h('td', {}, f.children.map((s) => h('div', { class: 'kid' }, h('strong', {}, childName(s)), childPill(s)))),
    h('td', { 'data-label': 'Parents' }, f.contacts.map((k) => h('div', { class: 'contact' },
      h('div', {}, k.name, h('div', { class: 'small muted' }, [mobileOf(k) || 'No mobile', k.email || 'No email'].join(' · '))), k.email && invite(f, k)))),
    h('td', {}, h('button', { class: 'btn sm sec', 'aria-label': `Edit ${f.children.map(childName).join(' and ')}`, onclick: () => editFamily(f) }, 'Edit'))));
}

function familiesView() {
  const body = h('tbody', {}, familyRows());
  const mailing = h('div', { class: 'mailingbox' }, mailingCard());
  updateFamilies = () => {
    mailing.replaceChildren(...[mailingCard()].filter(Boolean));
    if (!body.querySelector('button:disabled')) body.replaceChildren(...familyRows());
  };
  const count = toEmail().size;
  const update = (event) => {
    familyFilter.search = event.target.value;
    body.replaceChildren(...familyRows());
  };
  const statuses = Object.entries(STATUSES).map(([key, [label, test]]) => [key, label, data.families.filter(test).length])
    .filter(([key, , count]) => !key || count || key === familyFilter.status);
  const file = h('input', {
    type: 'file', accept: '.csv,text/csv', hidden: true,
    onchange: () => { checkList(file.files[0]); file.value = ''; },
  });
  const children = data.families.flatMap((f) => f.children);
  const toBook = children.filter((s) => s.status !== 'away');
  return [
    h('div', { class: 'head' },
      h('div', {}, h('h1', {}, 'Families'), h('p', { class: 'muted' }, `${plural(data.families.length, 'family', 'families')}, ${toBook.filter((s) => s.status === 'booked').length} of ${toBook.length} children booked`)),
      h('div', { class: 'actions' }, file,
        count > 0 && !data.mailing.active && h('button', { class: 'btn sm', onclick: emailAll }, `Email all parents (${count})`),
        h('button', { class: `btn sm ${children.length ? 'sec' : ''}`, onclick: () => file.click() }, 'Import student list'),
        h('button', { class: 'btn sm sec', onclick: () => editFamily() }, 'Add a family'),
        h('button', {
          class: 'btn sm sec',
          onclick: () => saveCsv('parents.csv', [['Children', 'Parent', 'Mobile', 'Email'],
            ...shownFamilies().flatMap((f) => f.contacts.map((k) => [f.children.map(childName).join(', '), k.name, mobileOf(k), k.email]))]),
        }, 'Download list'))),
    mailing,
    h('div', { class: 'note share' },
      h('p', {}, 'Every parent uses the same link: ', h('strong', {}, location.origin), '. They sign in with an email address listed here.'),
      h('button', {
        class: 'btn sm sec',
        onclick: () => navigator.clipboard.writeText(location.origin).then(() => toast('The link is copied.'), () => toast(`Please copy the link by hand: ${location.origin}`, false)),
      }, 'Copy link')),
    data.failedEmails > 0 && h('p', { class: 'err', role: 'alert' }, `${plural(data.failedEmails, 'sign-in email')} could not be sent in the last day. Send a test email in Setup to see why.`),
    h('label', { class: 'field' }, 'Search', h('input', { type: 'search', placeholder: 'Child, parent, phone or email', value: familyFilter.search, oninput: update })),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Show' }, statuses.map(([key, label, count]) =>
      h('button', { class: 'chip', 'aria-pressed': String(key === familyFilter.status), onclick: () => { familyFilter.status = key; render(); } }, `${label} (${count})`))),
    h('div', { class: 'tablebox' }, h('table', { class: 'cards families' },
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
    return toast(error.message, false);
  }
  const noTeacher = found.classes.filter((c) => !c.teacher).map((c) => c.name);
  const booked = found.leaving.filter((s) => s.booked).map((s) => s.name);
  dialog.className = 'wide';
  dialog.replaceChildren(h('div', { class: 'stack' },
    titled('Check before importing'),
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
  const box = (label, name, value, props = {}) =>
    h('label', { class: 'field' }, label, h('input', { name, value: value ?? '', maxlength: 80, ...props }));
  const classBox = (subject, name, value) => h('label', { class: 'field' }, `${SUBJECTS[subject]} class`, select({ name },
    [['', 'None'], ...data.classes.filter((c) => c.subject === subject).map((c) => [c.id, c.name])], value));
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
    titled(family ? 'Edit family' : 'Add a family'),
    h('p', { class: 'small muted' }, 'The next student list import replaces these details for children with a school ID, so update the spreadsheet too.'),
    h('h3', {}, 'Parents'), parents,
    h('div', {}, h('button', { type: 'button', class: 'btn sm sec', onclick: () => parents.append(parentLine()) }, 'Add a parent')),
    h('h3', {}, 'Children'), children,
    h('div', {}, h('button', { type: 'button', class: 'btn sm sec', onclick: () => children.append(childLine()) }, 'Add a child')),
    h('div', { class: 'actions' }, h('button', { class: 'btn sm' }, 'Save family'), h('button', { type: 'button', class: 'btn sm sec', onclick: () => dialog.close() }, 'Cancel'))));
  dialog.showModal();
}

// ---------------------------------------------------------------- Setup

const TABS = { booking: 'Booking', days: 'Days', teachers: 'Teachers', away: 'Teachers away', classes: 'Classes', email: 'Test email' };

const field = (label, input) => h('label', { class: 'field' }, h('span', {}, label), input);
const named = (label, input) => { input.setAttribute('aria-label', label); return field(label, input); };

const LISTS = {
  teachers: {
    noun: 'teacher', key: 'name', heads: ['Name', 'Room', 'Email'], wide: true,
    line(item) {
      const name = h('input', { required: true, maxlength: 80, value: item?.name ?? '' });
      const room = h('input', { maxlength: 60, value: item?.room ?? '' });
      const email = h('input', { type: 'email', maxlength: 120, value: item?.email ?? '' });
      return { inputs: [name, room, email], read: () => ({ name: name.value.trim(), room: room.value.trim(), email: email.value.trim() }) };
    },
  },
  classes: {
    noun: 'class', key: 'name', heads: ['Class', 'Teacher'],
    line(item, subject) {
      const name = h('input', { required: true, maxlength: 60, value: item?.name ?? '' });
      const teacher = select({}, [['', 'No teacher yet'], ...data.teachers.map((t) => [t.id, t.name])], item?.teacher_id);
      return { inputs: [name, teacher], read: () => ({ subject, name: name.value.trim(), teacherId: teacher.value ? Number(teacher.value) : null }) };
    },
  },
  days: {
    noun: 'day', key: 'day', heads: ['Date', 'Start', 'Finish', 'Break from', 'Break to'],
    line(item) {
      const day = h('input', { type: 'date', required: true, value: item?.day ?? '' });
      const start = h('input', { type: 'time', step: 600, required: true, value: item ? time(item.start_min) : '' });
      const end = h('input', { type: 'time', step: 600, required: true, value: item ? time(item.end_min) : '' });
      const breaks = [item?.break_start, item?.break_end].map((at) => h('input', { type: 'time', step: 600, value: at ? time(at) : '' }));
      return {
        inputs: [day, start, end, ...breaks],
        read: () => {
          const [breakStart, breakEnd] = breaks.map((input) => (input.value ? minutesOf(input.value) : 0));
          return { day: day.value, start: minutesOf(start.value), end: minutesOf(end.value), breakStart, breakEnd };
        },
      };
    },
  },
};

/** A list that is edited in place, with one button that saves every line that changed. */
function listEditor(resource, subject) {
  const { noun, key, heads, wide, line } = LISTS[resource];
  const items = () => data[resource].filter((item) => !subject || item.subject === subject);
  const rows = new Set();
  const list = h('div', { class: 'lines' });
  const status = h('span', { class: 'small muted', 'aria-live': 'polite' });
  const save = h('button', { class: 'btn sm' }, 'Save changes');
  const bar = h('div', { class: 'savebar' });
  const changed = () => [...rows].filter((row) => !row.id || row.saved !== JSON.stringify(row.read()));
  const mark = () => {
    const waiting = changed();
    for (const row of rows) row.element.classList.toggle('changed', waiting.includes(row));
    save.hidden = !waiting.length;
    bar.classList.toggle('waiting', waiting.length > 0);
    status.textContent = waiting.length ? `${plural(waiting.length, 'line')} not saved yet` : '';
  };

  const add = (item) => {
    const { inputs, read } = line(item, subject);
    const row = { id: item?.id, read, saved: JSON.stringify(read()) };
    const drop = () => { rows.delete(row); row.element.remove(); mark(); };
    row.element = h('div', { class: `line ${wide ? 'wideend' : ''}`, style: `--fields:${heads.length}`, oninput: mark },
      inputs.map((input, i) => named(heads[i], input)),
      h('button', {
        type: 'button', class: 'link quiet', 'aria-label': `Remove ${item?.[key] ?? `this new ${noun}`}`,
        onclick: async () => {
          if (!row.id) return drop();
          const past = resource === 'days' ? ' If the day has passed, its bookings are cleared too.' : '';
          if (!(await ask(`Remove this ${noun}?`, `It is removed straight away.${past}`, 'Yes, remove'))) return;
          try {
            await api('DELETE', `admin/${resource}/${row.id}`);
            drop(); // the rest of the page stays, so other changes are not lost
            toast(`The ${noun} is removed.`);
            await load();
          } catch (error) {
            if (error.status === 401) return signIn(error.message);
            toast(error.message, false);
          }
        },
      }, 'Remove'));
    rows.add(row);
    list.append(row.element);
    return inputs[0];
  };

  items().forEach(add);
  bar.append(h('button', { type: 'button', class: 'btn sm sec', onclick: () => { add().focus(); mark(); } }, `Add a ${noun}`), save, status);
  mark();
  const form = h('form', {
    class: 'stack',
    onsubmit: async (event) => {
      event.preventDefault();
      if (save.disabled) return;
      save.disabled = true;
      save.textContent = 'Saving…';
      let failed = 0;
      let count = 0;
      for (const row of changed()) {
        row.element.querySelector('.err')?.remove();
        const values = row.read();
        try {
          await api('POST', `admin/${resource}`, { ...values, id: row.id });
          row.saved = JSON.stringify(values);
          row.fresh = !row.id && values[key];
          count++;
        } catch (error) {
          if (error.status === 401) return signIn(error.message);
          failed++;
          row.element.append(h('p', { class: 'err', role: 'alert' }, error.message));
        }
      }
      await load().catch(() => {});
      // A line just added needs its id, so that saving it again changes it rather than adding another.
      for (const row of rows) if (row.fresh) row.id = items().find((item) => item[key] === row.fresh)?.id;
      save.disabled = false;
      save.textContent = 'Save changes';
      mark();
      if (failed) list.querySelector('.err').scrollIntoView({ block: 'center' });
      else if (count) toast('Your changes are saved.');
    },
  }, items().length ? h('div', { class: `line heads ${wide ? 'wideend' : ''}`, style: `--fields:${heads.length}`, 'aria-hidden': 'true' }, heads.map((t) => h('span', {}, t)), h('span')) : null,
    list, bar);
  return { form, changed: () => changed().length > 0 };
}

const card = (heading, hint, ...content) =>
  h('section', { class: 'card' }, h('div', {}, h('h2', {}, heading), hint && h('p', { class: 'small muted' }, hint)), content);

function options(legend, name, choices, value) {
  return h('fieldset', { class: 'options' }, h('legend', {}, legend), choices.map(([key, label]) =>
    h('label', { class: 'option' }, h('input', { type: 'radio', name, value: key, checked: key === value }), label)));
}

const LENGTHS = Array.from({ length: 27 }, (_, i) => [String(i + 4), `${i + 4} minutes`]);

function bookingSettings() {
  const { settings } = data;
  const save = h('button', { class: 'btn sm' }, 'Save changes');
  const read = () => {
    const values = new FormData(form);
    return { title: values.get('title').trim(), open: values.get('open') === '1', singleMinutes: Number(values.get('single')), combinedMinutes: Number(values.get('combined')) };
  };
  const form = h('form', {
    class: 'stack',
    oninput: () => { save.disabled = !changed(); },
    onsubmit: (event) => {
      event.preventDefault();
      change('POST', 'settings', read(), 'Your changes are saved.');
    },
  },
    options('Can parents book?', 'open', [['1', 'Open: parents can book'], ['0', 'Closed']], String(settings.booking_open)),
    field('Each visit when a child has two different teachers', select({ name: 'single' }, LENGTHS, String(settings.single_minutes))),
    field('One visit when the same teacher takes both subjects', select({ name: 'combined' }, LENGTHS, String(settings.combined_minutes))),
    h('p', { class: 'small muted' }, 'Bookings already made keep their length.'),
    h('label', { class: 'field' }, 'Title parents see', h('input', { name: 'title', required: true, maxlength: 80, value: settings.title })),
    h('div', {}, save));
  const before = JSON.stringify(read());
  const changed = () => JSON.stringify(read()) !== before;
  save.disabled = true;
  return { form, changed };
}

/** One day with the teachers who are away on it. Each change is saved straight away. */
function awayDay(day) {
  const away = data.teachers.filter((t) => isAway(day.id, t.id));
  const set = (teacher, gone) => change('POST', 'absences', { dayId: day.id, teacherId: teacher.id, away: gone },
    `${teacher.name} is ${gone ? 'away' : 'available again'} on ${date(day.day)}.`, { label: 'Undo', run: () => set(teacher, !gone) });
  const choice = select({ 'aria-label': `Teacher who is away on ${date(day.day)}`, required: true },
    [['', 'Choose a teacher'], ...data.teachers.filter((t) => !away.includes(t)).map((t) => [t.id, t.name])]);
  return h('section', { class: 'stack awayday', 'aria-label': date(day.day) },
    h('h3', {}, date(day.day)),
    away.length ? h('ul', {}, away.map((t) => h('li', {}, h('span', {}, t.name),
      h('button', { class: 'link', 'aria-label': `${t.name} is available again on ${date(day.day)}`, onclick: () => set(t, false) }, 'Available again')))) : h('p', { class: 'small muted' }, 'All teachers are available.'),
    h('form', {
      class: 'actions',
      onsubmit: async (event) => {
        event.preventDefault();
        const teacher = data.teachers.find((t) => t.id === Number(choice.value));
        const booked = data.appointments.filter((a) => a.day_id === day.id && a.teacher_id === teacher.id).length;
        if (booked && !(await ask(`Mark ${teacher.name} as away?`,
          `${plural(booked, 'visit is', 'visits are')} already booked with them on this day. Nothing is cancelled and parents are not told, so please contact them. The visits are marked in All bookings.`, 'Yes, mark as away'))) return;
        set(teacher, true);
      },
    }, choice, h('button', { class: 'btn sm sec' }, 'Mark as away')));
}

function emailTest() {
  const to = h('input', { type: 'email', required: true, maxlength: 120, placeholder: 'you@example.com' });
  const send = h('button', { class: 'btn sm' }, 'Send a test email');
  return h('form', {
    class: 'stack',
    onsubmit: async (event) => {
      event.preventDefault();
      send.disabled = true; // the mail server can take several seconds
      send.textContent = 'Sending…';
      try {
        await api('POST', 'admin/test-email', { email: to.value });
        toast(`The mail server accepted the test email to ${to.value}. Now check that it arrives.`);
      } catch (error) {
        if (error.status === 401) return signIn(error.message);
        toast(error.message, false);
      }
      send.disabled = false;
      send.textContent = 'Send a test email';
    },
  }, h('label', { class: 'field' }, 'Your email address', to), h('div', {}, send));
}

function setupView() {
  const editors = [];
  const editor = (made) => { editors.push(made); return made.form; };
  const page = {
    booking: () => card('Booking', '', editor(bookingSettings())),
    days: () => card('Consultation days', 'Start, finish and break times go in 10-minute steps. Leave the break empty if there is none. Parents see it as the Salah break and cannot book during it. Removing a day that has passed clears its bookings.', editor(listEditor('days'))),
    teachers: () => card('Teachers', 'Parents who have booked see the room. Teachers with an email address are emailed when a visit is booked or cancelled.', editor(listEditor('teachers'))),
    away: () => card('Teachers who are away', 'Parents cannot book a teacher on a day they are away, and are told that the teacher is not available. If a child has another teacher, that visit can still be booked.',
      data.days.length ? data.days.map(awayDay) : h('p', { class: 'note' }, 'Add the consultation days first.')),
    classes: () => ['is', 'i2a'].map((subject) => card(`${SUBJECTS[subject]} classes`, 'A new teacher applies to new bookings only.', editor(listEditor('classes', subject)))),
    email: () => card('Send a test email', 'Check that the portal can email parents. It should arrive within a few minutes, so look in your junk folder too.', emailTest()),
  }[setupTab]();
  unsaved = () => editors.some((e) => e.changed());
  return [
    h('h1', {}, 'Setup'),
    h('div', { class: 'chips', role: 'group', 'aria-label': 'Setup pages' }, Object.entries(TABS).map(([key, label]) =>
      h('button', { class: 'chip', 'aria-pressed': String(key === setupTab), onclick: () => openSetup(key) }, label))),
    h('div', { class: 'setup' }, page),
  ];
}

// ---------------------------------------------------------------- Page

function render() {
  unsaved = () => false;
  const content = { plan: planView, bookings: bookingsView, families: familiesView, setup: setupView }[view]();
  // Drawing the plan again would otherwise jump back to the first teacher and the first time.
  const { scrollLeft = 0, scrollTop = 0 } = app.querySelector('.planbox') ?? {};
  app.replaceChildren(h('div', { class: 'admin' },
    h('aside', { class: 'side' }, brand(), h('nav', { 'aria-label': 'Admin' },
      Object.entries(VIEWS).map(([key, label]) => h('button', { 'aria-current': view === key && 'page', onclick: () => show(key) }, icon(key), label)),
      h('button', { class: 'leave', onclick: async () => { await api('POST', 'admin/logout', {}).catch(() => {}); signIn(); } }, icon('logout'), 'Log out'))),
    h('main', { class: 'main' }, content)));
  app.querySelector('.planbox')?.scrollTo(scrollLeft, scrollTop);
}

addEventListener('beforeunload', (event) => { if (unsaved()) event.preventDefault(); });

// The plan keeps itself current. Setup is left alone, so half-typed changes are never lost.
setInterval(async () => {
  const live = () => view === 'plan' || (view === 'families' && data.mailing.active);
  if (!data || !live() || dialog.open || document.hidden) return;
  const from = view;
  try {
    await load();
    if (view !== from || dialog.open) return;
    if (view === 'plan') render();
    else if (data.mailing.active) updateFamilies();
    else {
      render(); // the counts have changed too
      if (!data.mailing.failed.length) toast('All parents have been emailed.');
    }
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
