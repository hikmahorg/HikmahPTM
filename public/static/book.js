import { api, date, h, range, select, SUBJECTS, time } from './common.js';

const app = document.getElementById('app');
const details = { childName: '', isClassId: '', i2aClassId: '', parentName: '', phone: '', email: '', notes: '' };
let portal;
let step = 'details';
let dayId;
let picks = {}; // subject -> { dayId, start }
let message = '';
let sending = false;

/** The consultations this child needs. One teacher for both subjects means one longer visit. */
function visits() {
  const find = (id) => portal.classes.find((c) => c.id === Number(id));
  const is = find(details.isClassId);
  const i2a = find(details.i2aClassId);
  if (!is || !i2a) return [];
  if (is.teacher_id === i2a.teacher_id) return [{ subject: 'both', teacher: is, slots: portal.combinedSlots }];
  return [
    { subject: 'is', teacher: is, slots: 1 },
    { subject: 'i2a', teacher: i2a, slots: 1 },
  ];
}

async function refresh() {
  portal = await api('GET', 'availability');
  if (!portal.days.some((d) => d.id === dayId)) dayId = portal.days[0]?.id;
  const taken = new Set(portal.taken.map((s) => `${s.day_id}:${s.teacher_id}:${s.start_min}`));
  portal.isTaken = (day, teacher, start) => taken.has(`${day}:${teacher}:${start}`);

  const needed = visits();
  for (const subject of Object.keys(picks)) {
    const visit = needed.find((v) => v.subject === subject);
    if (!visit) delete picks[subject];
    else if (state(visit, portal.days.find((d) => d.id === picks[subject].dayId), picks[subject].start) !== 'free') {
      delete picks[subject];
      message = 'The time you chose has just been booked by someone else. Please choose another.';
    }
  }
}

/** Whether a visit could start at this time: free, booked, short (runs into a booking) or clash (your other visit). */
function state(visit, day, start) {
  if (!day || start < day.start_min || start >= day.end_min) return 'booked';
  const times = Array.from({ length: visit.slots }, (_, i) => start + i * 10);
  if (portal.isTaken(day.id, visit.teacher.teacher_id, start)) return 'booked';
  if (times.some((t) => t >= day.end_min || portal.isTaken(day.id, visit.teacher.teacher_id, t))) return 'short';
  const other = Object.entries(picks).find(([subject]) => subject !== visit.subject)?.[1];
  return other && other.dayId === day.id && times.includes(other.start) ? 'clash' : 'free';
}

function field(label, name, props = {}, hint) {
  const { tag = 'input', ...rest } = props;
  return h(
    'label',
    { class: 'field' },
    label,
    h(tag, { ...rest, value: details[name], oninput: (event) => (details[name] = event.target.value) }),
    hint && h('small', {}, hint),
  );
}

function classField(subject, name) {
  const options = portal.classes.filter((c) => c.subject === subject).map((c) => [c.id, `${c.name} (${c.teacher_name})`]);
  return h(
    'label',
    { class: 'field' },
    `${SUBJECTS[subject]} class`,
    select(
      { required: true, onchange: (event) => (details[name] = event.target.value) },
      [['', 'Choose a class'], ...options],
      details[name],
    ),
  );
}

function detailsStep() {
  return [
    h('div', { class: 'hello' },
      h('h1', {}, portal.title),
      h('p', { class: 'muted' }, 'Book a 10-minute consultation for each subject. If one teacher takes both, you will see them once and cover both together.')),
    h('form', {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault();
        message = '';
        try {
          await refresh();
          step = 'times';
        } catch (error) {
          message = error.message;
        }
        render(true);
      },
    },
      h('h2', {}, 'Your child'),
      field('Child’s full name', 'childName', { required: true, maxlength: 80, autocomplete: 'off' }),
      classField('is', 'isClassId'),
      classField('i2a', 'i2aClassId'),
      h('h2', {}, 'You'),
      field('Your name', 'parentName', { required: true, maxlength: 80, autocomplete: 'name' }),
      field('Mobile number', 'phone', { required: true, type: 'tel', maxlength: 30, autocomplete: 'tel' }, 'So the school can reach you if anything changes.'),
      field('Email (optional)', 'email', { type: 'email', maxlength: 120, autocomplete: 'email' }),
      field('Anything we should know? (optional)', 'notes', { tag: 'textarea', maxlength: 500 }),
      h('button', { class: 'btn' }, 'Choose a time')),
    h('p', { class: 'small muted' }, 'More than one child? Book for each child in turn, using the same mobile number.'),
  ];
}

function slotButton(visit, day, start) {
  const status = state(visit, day, start);
  const pick = picks[visit.subject];
  const chosen = pick?.dayId === day.id && pick.start === start;
  const label = { free: visit.slots > 1 ? `to ${time(start + visit.slots * 10)}` : 'Free', booked: 'Booked', short: 'Too short', clash: 'Other visit' }[status];
  return h('button', {
    type: 'button',
    class: `slot ${status === 'booked' ? 'booked' : status === 'free' ? '' : 'unfit'}`,
    disabled: status !== 'free',
    'aria-pressed': String(chosen),
    onclick: () => {
      if (chosen) delete picks[visit.subject];
      else picks[visit.subject] = { dayId: day.id, start };
      message = '';
      render();
    },
  }, h('b', {}, time(start)), h('span', {}, chosen ? 'Your choice' : label));
}

function timesStep() {
  const needed = visits();
  const day = portal.days.find((d) => d.id === dayId);
  const starts = [];
  for (let t = day.start_min; t < day.end_min; t += 10) starts.push(t);
  const ready = needed.every((v) => picks[v.subject]);
  return [
    h('div', { class: 'hello' },
      h('h1', {}, 'Choose your time'),
      h('p', { class: 'muted' }, needed.length === 1
        ? `${needed[0].teacher.teacher_name} teaches ${details.childName} both subjects, so you have one ${needed[0].slots * 10}-minute visit covering both.`
        : `${details.childName} has two teachers, so please choose two different times.`)),
    portal.days.length > 1 && h('div', { class: 'chips', role: 'group', 'aria-label': 'Day' },
      portal.days.map((d) => h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(d.id === dayId), onclick: () => { dayId = d.id; render(); },
      }, date(d.day, 'short')))),
    portal.days.length === 1 && h('p', {}, h('strong', {}, date(day.day))),
    needed.map((visit) => {
      const buttons = starts.map((start) => slotButton(visit, day, start));
      return h('section', { class: 'card', 'aria-label': SUBJECTS[visit.subject] },
        h('div', {}, h('h2', {}, SUBJECTS[visit.subject]), h('p', { class: 'muted' }, `${visit.teacher.teacher_name}, ${visit.slots * 10} minutes`)),
        starts.some((start) => state(visit, day, start) === 'free')
          ? null
          : h('p', { class: 'note' }, 'There are no times left with this teacher on this day. Please try another day or contact the school office.'),
        h('div', { class: 'slots' }, buttons));
    }),
    h('div', { class: 'footer' },
      message && h('p', { class: 'err', role: 'alert' }, message),
      needed.filter((v) => picks[v.subject]).map((v) => {
        const pick = picks[v.subject];
        return h('p', { class: 'small' }, h('strong', {}, `${SUBJECTS[v.subject]}: `),
          `${date(portal.days.find((d) => d.id === pick.dayId).day, 'short')}, ${range(pick.start, v.slots)}`);
      }),
      h('div', { class: 'two' },
        h('button', { type: 'button', class: 'btn sec', onclick: () => { step = 'details'; message = ''; render(true); } }, 'Back'),
        h('button', { type: 'button', class: 'btn', disabled: !ready || sending, onclick: confirm }, sending ? 'Booking…' : 'Confirm booking'))),
  ];
}

async function confirm() {
  sending = true;
  message = '';
  render();
  try {
    const { token } = await api('POST', 'bookings', {
      ...details,
      isClassId: Number(details.isClassId),
      i2aClassId: Number(details.i2aClassId),
      appointments: Object.entries(picks).map(([subject, pick]) => ({ subject, ...pick })),
    });
    // The part after # stays in the browser, so the secret is not written to server logs.
    location.href = `/booking?new#${token}`;
  } catch (error) {
    sending = false;
    await refresh().catch(() => {});
    message = error.message;
    render();
  }
}

function render(moved = false) {
  let content;
  if (!portal.open || !portal.days.length || !portal.classes.length) {
    content = [h('h1', {}, portal.title), h('p', { class: 'note' }, 'Booking is not open at the moment. Please contact the school office.')];
  } else {
    // The class list can change while the page is open.
    if (step === 'times' && !visits().length) step = 'details';
    content = [
      h('div', { class: 'seg', 'aria-hidden': 'true' }, h('div', { class: 'on' }), h('div', { class: step === 'times' ? 'on' : '' })),
      step === 'details' && message && h('p', { class: 'err', role: 'alert' }, message),
      ...(step === 'details' ? detailsStep() : timesStep()),
    ].flat();
  }
  const focused = [...app.querySelectorAll('button')].indexOf(document.activeElement);
  app.replaceChildren(...content.filter(Boolean));
  if (moved) scrollTo(0, 0);
  // Drawing the page again would otherwise lose a keyboard user's place among the times.
  else if (focused >= 0) app.querySelectorAll('button')[focused]?.focus({ preventScroll: true });
}

// Keep the times current, so a slot booked by another parent greys out without a refresh.
setInterval(async () => {
  if (step !== 'times' || sending || document.hidden) return;
  try {
    await refresh();
    if (!sending && step === 'times') render();
  } catch {
    // The next check will catch up, and the server still refuses a slot that has gone.
  }
}, 10_000);

try {
  await refresh();
  render();
} catch (error) {
  app.replaceChildren(h('p', { class: 'err', role: 'alert' }, error.message));
}
