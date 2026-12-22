import { api, date, h, minutesOf, range, select, SUBJECTS, time } from './common.js';

const app = document.getElementById('app');
const dialog = document.getElementById('dialog');
const VIEWS = { plan: 'Day plan', bookings: 'All bookings', setup: 'Setup' };

let data;
let view = 'plan';
let dayId;
let message = null; // { ok, text }
const filter = { search: '', day: '', teacher: '' };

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
    // Drawing Setup again would throw away what was typed, so leave the form as it is.
    if (view === 'setup') return alert(error.message);
    message = { ok: false, text: error.message };
  }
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

function details(a) {
  const others = data.appointments.filter((x) => x.booking_id === a.booking_id && x.id !== a.id);
  const row = (label, value) => value && [h('dt', {}, label), h('dd', {}, value)];
  dialog.replaceChildren(h('div', { class: 'stack' },
    h('h2', {}, a.child_name),
    h('dl', {},
      row('When', `${date(a.day)}, ${range(a.start_min, a.slots)}`),
      row('Teacher', [a.teacher_name, a.room].filter(Boolean).join(', ')),
      row('Subject', SUBJECTS[a.subject]),
      others.map((o) => row('Also', `${date(o.day, 'short')}, ${range(o.start_min, o.slots)} with ${o.teacher_name}`)),
      row('Classes', `${a.is_class}, ${a.i2a_class}`),
      row('Parent', a.parent_name),
      row('Mobile', h('a', { href: `tel:${a.phone.replace(/[^\d+]/g, '')}` }, a.phone)),
      row('Email', a.email && h('a', { href: `mailto:${a.email}` }, a.email)),
      row('Note', a.notes)),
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
    return [h('h1', {}, 'Day plan'), h('p', { class: 'note' }, 'Add your teachers, classes and consultation days in Setup first.')];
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
        h('b', {}, a.child_name), `${a.parent_name}${a.subject === 'both' ? '' : `, ${SUBJECTS[a.subject]}`}`));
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
    const text = [a.child_name, a.parent_name, a.phone, a.phone.replace(/\s/g, ''), a.email, a.is_class, a.i2a_class].join(' ').toLowerCase();
    return (!filter.day || a.day_id === Number(filter.day)) && (!filter.teacher || a.teacher_id === Number(filter.teacher)) && words.every((w) => text.includes(w));
  });
}

function download() {
  // A leading = + - or @ would run as a formula in Excel, so those cells are marked as text.
  const cell = (value) => `"${String(value).replace(/^[=+\-@]/, "'$&").replaceAll('"', '""')}"`;
  const rows = [
    ['Date', 'Start', 'Finish', 'Teacher', 'Room', 'Subject', 'Child', 'Islamic Studies class', 'Ilm to Amal class', 'Parent', 'Mobile', 'Email', 'Note'],
    ...filtered().map((a) => [a.day, time(a.start_min), time(a.start_min + a.slots * 10), a.teacher_name, a.room, SUBJECTS[a.subject],
      a.child_name, a.is_class, a.i2a_class, a.parent_name, a.phone, a.email, a.notes]),
  ];
  // The byte order mark tells Excel the file is UTF-8, so names with accents open correctly.
  const url = URL.createObjectURL(new Blob(['\ufeff', rows.map((r) => r.map(cell).join(',')).join('\r\n')], { type: 'text/csv' }));
  h('a', { href: url, download: 'consultations.csv' }).click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function bookingRows() {
  const list = filtered();
  if (!list.length) return [h('tr', {}, h('td', { colspan: 7, class: 'muted' }, 'No bookings match.'))];
  return list.map((a) => h('tr', {},
    h('td', { class: 'nowrap' }, h('strong', {}, range(a.start_min, a.slots)), h('div', { class: 'small muted' }, date(a.day, 'short'))),
    h('td', { class: 'nowrap' }, a.teacher_name, h('div', { class: 'small muted' }, a.room)),
    h('td', {}, SUBJECTS[a.subject]),
    h('td', {}, a.child_name, h('div', { class: 'small muted' }, `${a.is_class}, ${a.i2a_class}`)),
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
      h('thead', {}, h('tr', {}, ['Time', 'Teacher', 'Subject', 'Child', 'Parent', 'Note'].map((t) => h('th', { scope: 'col' }, t)), h('th', { class: 'noprint' }))), body)),
  ];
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
  return editor('teachers', teacher, 'Teacher', [name, room], () => ({ name: name.value, room: room.value }));
}

function classEditor(subject, item) {
  const name = h('input', { required: true, maxlength: 60, placeholder: 'Class name', 'aria-label': 'Class name', value: item?.name ?? '' });
  const teacher = select({ required: true, 'aria-label': 'Teacher' }, [['', 'Teacher'], ...data.teachers.map((t) => [t.id, t.name])], item?.teacher_id);
  return editor('classes', item, 'Class', [name, teacher], () => ({ subject, name: name.value, teacherId: Number(teacher.value) }));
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
  return [
    h('h1', {}, 'Setup'),
    h('div', { class: 'setup' },
      card('Booking', `Send parents this link: ${location.origin}`,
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
      card('Consultation days', 'Date, start and finish. Times are split into 10-minute slots.', data.days.map((d) => dayEditor(d)), dayEditor()),
      card('Teachers', 'The room is shown to parents who have booked.', data.teachers.map((t) => teacherEditor(t)), teacherEditor()),
      card('Islamic Studies classes', 'A new teacher applies to new bookings only.', classes('is')),
      card('Ilm to Amal classes', 'A new teacher applies to new bookings only.', classes('i2a'))),
  ];
}

// ---------------------------------------------------------------- Page

function render() {
  const content = { plan: planView, bookings: bookingsView, setup: setupView }[view]();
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
