import { api, ask, date, dateTile, h, icon, range, sessions, SUBJECTS, time, timesOn } from './common.js';

const app = document.getElementById('app');
let portal;
let child; // the child being booked, or null while looking at the family's list
let step = 0; // which of the child's visits is being chosen; one past the last is the page to check and confirm
let notes = '';
let dayId;
let picks = {}; // subject -> { dayId, start }
let message = ''; // something went wrong
let notice = ''; // something went right
let sending = false;
let shown; // the page on screen, to notice when it changes

async function refresh() {
  portal = await api('GET', 'family');
  if (!portal.days.some((d) => d.id === dayId)) dayId = portal.days[0]?.id;
  const taken = new Set(portal.taken.map((s) => `${s.day_id}:${s.teacher_id}:${s.start_min}`));
  const mine = new Set(portal.mine.map((s) => `${s.day_id}:${s.start_min}`));
  const away = new Set(portal.away.map((a) => `${a.day_id}:${a.teacher_id}`));
  portal.isAway = (day, teacher) => away.has(`${day}:${teacher}`);
  portal.isTaken = (day, teacher, start) => taken.has(`${day}:${teacher}:${start}`);
  portal.isMine = (day, start) => mine.has(`${day}:${start}`);
  // A teacher with no times left on any day is set aside, so that the child's other visit can still be booked.
  for (const s of portal.children) {
    s.full = portal.days.length ? s.visits.filter((v) => portal.days.every((d) => !hasRoom(v, d))) : [];
    s.visits = s.visits.filter((v) => !s.full.includes(v));
  }
  if (child) child = bookable(child.id);

  const needed = child?.visits ?? [];
  for (const subject of Object.keys(picks)) {
    const visit = needed.find((v) => v.subject === subject);
    if (!visit || state(visit, portal.days.find((d) => d.id === picks[subject].dayId), picks[subject].start) !== 'free') {
      delete picks[subject];
      message = `The time you chose is no longer free.${visit ? ' Please choose another.' : ''}`;
    }
  }
  step = reachable(step);
}

/** The child, if they can be booked now. The office may have closed booking or changed teachers in the meantime. */
const bookable = (id) =>
  (portal.open && portal.days.length && portal.children.find((s) => s.id === id && s.visits.length)) || null;

/** The step asked for, or the first visit before it that still needs a time. */
function reachable(wanted) {
  const missing = (child?.visits ?? []).findIndex((v) => !picks[v.subject]);
  return missing < 0 ? Math.min(wanted, child?.visits.length ?? 0) : Math.min(wanted, missing);
}

/** Moves to a page of the booking. Each is a step in the browser's history, so the phone's own back button works. */
function go(nextChild, nextStep = 0) {
  child = nextChild;
  step = nextStep;
  message = notice = '';
  history.pushState({ childId: child.id, step }, '');
  render(true);
}

/** Whether a visit could start at this time: free, booked or clash (you are with another teacher). */
function state(visit, day, start) {
  const end = start + visit.minutes;
  if (!day || portal.isAway(day.id, visit.teacherId) || !sessions(day).some(([from, to]) => start >= from && end <= to)) return 'booked';
  const span = Array.from({ length: visit.minutes }, (_, i) => start + i);
  if (span.some((t) => portal.isTaken(day.id, visit.teacherId, t))) return 'booked';
  if (span.some((t) => portal.isMine(day.id, t))) return 'clash';
  return child.visits.some((v) => {
    const other = v.subject !== visit.subject && picks[v.subject];
    return other && other.dayId === day.id && start < other.start + v.minutes && other.start < end;
  }) ? 'clash' : 'free';
}

const minutes = (visit) => `${visit.minutes} minutes`;
const dayOf = (id) => portal.days.find((d) => d.id === id);

/** One visit with its date, as shown when checking a booking and once it is made. */
const visitLine = (day, start, visit, teacher, ...extra) =>
  h('div', { class: 'visit' }, dateTile(day),
    h('div', {},
      h('strong', {}, range(start, visit.minutes)),
      h('span', { class: 'sr' }, date(day)),
      h('span', {}, teacher),
      h('span', { class: 'small muted' }, SUBJECTS[visit.subject])),
    extra);

/** Whether every teacher this child needs is away, so there is nothing to book. */
const nothingToBook = (s) => !s.visits.length && !s.appointments.length && !s.full.length && s.unavailable.length > 0;

/** Says which teachers have no times left. */
const fullNotes = (s) => s.full.map((v) =>
  h('p', { class: 'note' }, 'There are no times left with ', h('strong', {}, v.teacherName), ` (${SUBJECTS[v.subject]}). Please contact the school office.`));

/** Says why there is no visit with a teacher who is away. */
const awayNotes = (s) => s.unavailable.map((v) =>
  h('p', { class: 'note' }, h('strong', {}, v.teacherName), ` (${SUBJECTS[v.subject]}) is not available on ${portal.days.length === 1 ? date(portal.days[0].day) : 'the consultation days'}, so there is no visit to book.`));

function childCard(s) {
  const booked = s.appointments.length > 0;
  const more = booked && bookable(s.id);
  const heading = h('div', { class: 'between' },
    h('div', {}, h('h2', {}, s.name), s.classes && h('p', { class: 'small muted' }, s.classes)),
    h('span', { class: `pill ${booked && !more ? 'done' : 'todo'}` }, more ? 'One more to book' : booked ? 'Booked' : nothingToBook(s) ? 'Nothing to book' : 'Not booked'));
  const choose = () => h('button', { type: 'button', class: 'btn', onclick: () => { picks = {}; notes = ''; go(s); } },
    s.visits.length > 1 ? `Choose ${s.visits.length} times` : 'Choose a time', icon('next'));
  if (booked) {
    return h('section', { class: 'card', 'aria-label': s.name }, heading,
      s.appointments.map((a) => [
        visitLine(a.day, a.start_min, a, [a.teacher_name, a.room].filter(Boolean).join(', ')),
        a.away > 0 && h('p', { class: 'err' }, `${a.teacher_name} is no longer available on this day. Please contact the school office.`),
      ]),
      awayNotes(s), fullNotes(s),
      more && [h('p', { class: 'note' }, s.visits.map((v) => `You can also book ${v.teacherName} for ${SUBJECTS[v.subject]}.`).join(' ')), choose()],
      h('button', { type: 'button', class: 'link quiet noprint', 'aria-label': `Cancel or change ${s.firstName}’s booking`, onclick: () => cancel(s) }, 'Cancel or change'));
  }
  if (nothingToBook(s)) return h('section', { class: 'card', 'aria-label': s.name }, heading, awayNotes(s));
  if (!s.visits.length && s.full.length) return h('section', { class: 'card', 'aria-label': s.name }, heading, awayNotes(s), fullNotes(s));
  if (!bookable(s.id)) {
    return h('section', { class: 'card', 'aria-label': s.name }, heading,
      h('p', { class: 'note' }, s.visits.length
        ? 'Booking is not open at the moment. Please contact the school office.'
        : 'No teacher is set for this child yet. Please contact the school office.'));
  }
  return h('section', { class: 'card', 'aria-label': s.name }, heading,
    h('ul', { class: 'teachers' }, s.visits.map((v) =>
      h('li', {}, h('strong', {}, v.teacherName), h('span', { class: 'small muted' }, `${SUBJECTS[v.subject]}, ${minutes(v)}`)))),
    awayNotes(s), fullNotes(s),
    choose());
}

function familyStep() {
  const toBook = portal.children.filter((s) => !nothingToBook(s));
  const total = toBook.length;
  const done = toBook.filter((s) => s.appointments.length && !bookable(s.id)).length;
  return [
    h('div', { class: 'hello' },
      h('h1', {}, portal.title),
      h('p', { class: 'muted' }, `${portal.parentName ? `Assalamu alaikum ${portal.parentName}. ` : ''}${!total ? '' : done === total ? 'Everything is booked. We look forward to seeing you.' : 'Please book for each child below.'}`)),
    notice && h('p', { class: 'ok withicon', role: 'status' }, icon('tick'), h('span', {}, notice)),
    message && h('p', { class: 'err', role: 'alert' }, message),
    total > 1 && h('div', { class: 'progress' },
      h('p', { class: 'small' }, h('strong', {}, `${done} of ${total}`), ' children booked'),
      h('div', { class: 'seg', 'aria-hidden': 'true' }, toBook.map((_, i) => h('div', { class: i < done ? 'on' : '' })))),
    portal.children.length ? portal.children.map(childCard) : h('p', { class: 'note' }, 'There are no children on your list. Please contact the school office.'),
    h('div', { class: 'between small muted' },
      h('p', {}, 'Is something wrong? Please contact the school office.'),
      h('button', { type: 'button', class: 'link quiet', onclick: signOut }, 'Sign out')),
  ].flat();
}

async function cancel(s) {
  const sure = await ask(`Cancel ${s.firstName}’s booking?`,
    'The times will be offered to other parents straight away. You can then choose new ones.', 'Yes, cancel it', 'Keep booking');
  if (!sure) return;
  message = notice = '';
  try {
    await api('DELETE', `family/bookings/${s.id}`);
    notice = `${s.firstName}’s booking is cancelled. You can choose new times below.`;
  } catch (error) {
    message = error.message;
  }
  await refresh().catch(() => {});
  render(true);
}

const pickedDay = (visit) => dayOf(picks[visit.subject].dayId);

function slotButton(visit, day, start) {
  const status = state(visit, day, start);
  const pick = picks[visit.subject];
  const chosen = pick?.dayId === day.id && pick.start === start;
  // A time that touches the visit already chosen with the other teacher saves the family waiting.
  const near = child.visits.some((v) => {
    const other = v !== visit && picks[v.subject];
    return other && other.dayId === day.id && (other.start + v.minutes === start || start + visit.minutes === other.start);
  });
  const label = {
    free: near ? 'No waiting' : `to ${time(start + visit.minutes)}`,
    booked: 'Booked',
    clash: 'Your other visit',
  }[status];
  return h('button', {
    type: 'button',
    class: `slot ${status === 'free' ? (near ? 'near' : '') : status === 'booked' ? 'booked' : 'unfit'}`,
    disabled: status !== 'free',
    'aria-pressed': String(chosen),
    onclick: () => {
      if (chosen) delete picks[visit.subject];
      else picks[visit.subject] = { dayId: day.id, start };
      message = '';
      render();
    },
  }, h('b', {}, time(start)), (chosen || label) && h('span', {}, chosen ? 'Your choice' : label));
}

/** Whether the teacher has any time left that day, for anyone. */
const hasRoom = (visit, day) => !portal.isAway(day.id, visit.teacherId)
  && timesOn(day, visit.minutes, (start) => portal.isTaken(day.id, visit.teacherId, start)).some((t) => !t.by && !t.short);

/** The times to show for a visit. Scraps of free time too short for it are left out. */
const startsOn = (visit, day) =>
  timesOn(day, visit.minutes, (start) => portal.isTaken(day.id, visit.teacherId, start)).filter((t) => !t.short).map((t) => t.start);
const freeOn = (visit, day) => startsOn(visit, day).filter((start) => state(visit, day, start) === 'free').length;
const hourName = (hour) => `${hour % 12 || 12} ${hour < 12 ? 'am' : 'pm'}`;

/** Where the parent is in the booking, with a way back. */
function stepHeader(title, ...intro) {
  const total = child.visits.length + 1;
  return h('div', { class: 'hello' },
    h('button', { type: 'button', class: 'link back', onclick: () => history.back() }, icon('back'), 'Back'),
    h('div', { class: 'seg', 'aria-hidden': 'true' }, Array.from({ length: total }, (_, i) => h('div', { class: i <= step ? 'on' : '' }))),
    h('p', { class: 'small muted' }, `${child.firstName}’s booking, step ${step + 1} of ${total}`),
    h('h1', {}, title), intro);
}

function timesStep() {
  const visit = child.visits[step];
  const isAway = (d) => portal.isAway(d.id, visit.teacherId);
  // The server only offers a visit when its teacher is there on at least one day.
  if (isAway(dayOf(dayId))) dayId = portal.days.find((d) => !isAway(d)).id;
  const day = dayOf(dayId);
  const hours = Map.groupBy(startsOn(visit, day), (start) => Math.floor(start / 60));
  const pick = picks[visit.subject];
  const before = child.visits.filter((v) => v !== visit && picks[v.subject]);
  return [
    stepHeader(`Choose a time with ${visit.teacherName}`,
      h('p', { class: 'muted' }, visit.subject === 'both'
        ? `One ${visit.minutes}-minute visit for both Islamic Studies and Ilm to Amal.`
        : `${SUBJECTS[visit.subject]}, ${minutes(visit)}.`)),
    before.map((v) => h('p', { class: 'note' }, `Your ${SUBJECTS[v.subject]} visit with ${v.teacherName}: `,
      h('strong', {}, `${date(pickedDay(v).day, 'short')}, ${range(picks[v.subject].start, v.minutes)}`), '.')),
    h('div', { class: 'days', role: 'group', 'aria-label': 'Day' }, portal.days.map((d) => {
      const free = freeOn(visit, d);
      return h('button', { type: 'button', class: 'day', 'aria-pressed': String(d.id === dayId), disabled: isAway(d), onclick: () => { dayId = d.id; render(); } },
        h('b', {}, date(d.day, 'short')), h('span', {}, isAway(d) ? 'Not available' : free ? `${free} ${free === 1 ? 'time' : 'times'} free` : 'Fully booked'));
    })),
    freeOn(visit, day)
      ? h('div', { class: 'key', 'aria-hidden': 'true' }, h('span', {}, h('i', { class: 'free' }), 'Free'), h('span', {}, h('i', { class: 'gone' }), 'Booked'),
          h('span', {}, h('i', { class: 'yours' }), 'Your choice'))
      : h('p', { class: 'note' }, `There are no times left with ${visit.teacherName} on this day. ${portal.days.length > 1 ? 'Please try another day or contact' : 'Please contact'} the school office.`),
    day.break_end > 0 && h('p', { class: 'small muted' }, `There is a Salah break from ${time(day.break_start)} to ${time(day.break_end)}.`),
    h('div', { class: 'card hours' }, [...hours].map(([hour, starts]) =>
      h('section', { 'aria-label': hourName(hour) }, h('h3', {}, hourName(hour)),
        h('div', { class: 'slots' }, starts.map((start) => slotButton(visit, day, start)))))),
    h('div', { class: 'footer' },
      message && h('p', { class: 'err', role: 'alert' }, message),
      h('p', { class: 'chosen', 'aria-live': 'polite' }, pick
        ? h('strong', {}, `${date(dayOf(pick.dayId).day)}, ${range(pick.start, visit.minutes)}`)
        : h('span', { class: 'muted' }, 'Tap a free time to choose it')),
      h('button', {
        type: 'button', class: 'btn', disabled: !pick,
        // Straight on to the next visit without a time, or to the last page when all have one.
        onclick: () => go(child, reachable(child.visits.length)),
      }, 'Continue', icon('next'))),
  ];
}

function checkStep() {
  const visits = child.visits.toSorted((a, b) =>
    pickedDay(a).day.localeCompare(pickedDay(b).day) || picks[a.subject].start - picks[b.subject].start);
  return [
    stepHeader('Check and confirm', h('p', { class: 'muted' }, `${visits.length > 1 ? 'These times are' : 'This time is'} not booked until you confirm.`)),
    h('section', { class: 'card', 'aria-label': 'Your visits' }, visits.map((v) =>
      visitLine(pickedDay(v).day, picks[v.subject].start, v, v.teacherName,
        h('button', { type: 'button', class: 'link', 'aria-label': `Change the time with ${v.teacherName}`, disabled: sending, onclick: () => { dayId = picks[v.subject].dayId; go(child, child.visits.indexOf(v)); } }, 'Change')))),
    fullNotes(child),
    h('label', { class: 'field' }, h('span', {}, 'Anything the teacher should know? ', h('small', {}, '(optional)')),
      h('textarea', { maxlength: 500, value: notes, oninput: (event) => (notes = event.target.value) })),
    h('div', { class: 'footer' },
      message && h('p', { class: 'err', role: 'alert' }, message),
      h('button', { type: 'button', class: 'btn', disabled: sending, onclick: book }, sending ? 'Booking…' : 'Confirm booking')),
  ];
}

async function book() {
  sending = true;
  message = '';
  render();
  const name = child.firstName;
  try {
    await api('POST', 'family/bookings', {
      childId: child.id,
      notes,
      appointments: Object.entries(picks).map(([subject, pick]) => ({ subject, ...pick })),
    });
    child = null;
    picks = {};
    history.replaceState(null, '');
    await refresh().catch(() => location.reload());
    const left = portal.children.filter((s) => s.visits.length).map((s) => s.firstName);
    notice = `${name}’s booking is confirmed. ${left.length ? `Next, please book for ${new Intl.ListFormat('en-GB').format(left)}.` : 'Come back at any time to see it.'}`;
  } catch (error) {
    if (error.status === 401) return location.reload();
    await refresh().catch(() => {});
    message = error.message;
  }
  sending = false;
  render();
}

function render(moved = false) {
  const page = child ? `${child.id}:${step}` : 'family';
  moved ||= page !== shown;
  shown = page;
  const content = !child ? familyStep() : step < child.visits.length ? timesStep() : checkStep();
  const controls = () => [...app.querySelectorAll('button, textarea')];
  const active = document.activeElement;
  const focused = controls().indexOf(active);
  const caret = active?.selectionStart;
  app.replaceChildren(...content.flat().filter(Boolean));
  if (moved) {
    scrollTo(0, 0);
    // Tells a screen reader that this is a new page.
    const title = app.querySelector('h1');
    title.tabIndex = -1;
    return title.focus({ preventScroll: true });
  }
  // Drawing the page again would otherwise lose a parent's place while typing or using a keyboard.
  const again = focused >= 0 && controls()[focused];
  if (!again) return;
  again.focus({ preventScroll: true });
  if (again.tagName === 'TEXTAREA') again.setSelectionRange(caret, caret);
}

addEventListener('popstate', ({ state: at }) => {
  if (!portal || sending) return;
  child = bookable(at?.childId);
  step = reachable(at?.step ?? 0);
  message = notice = '';
  render(true);
});

// Keep the times current, so a slot booked by another parent greys out without a refresh.
setInterval(async () => {
  if (!child || sending || document.hidden) return;
  try {
    await refresh();
    if (!sending) render();
  } catch {
    // The next check will catch up, and the server still refuses a slot that has gone.
  }
}, 10_000);

function signInCard(error, title, intro, field, button, submit, ...extra) {
  app.replaceChildren(
    h('div', { class: 'hello' }, h('h1', {}, title), h('p', { class: 'muted' }, intro)),
    h('form', {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault();
        const send = event.target.querySelector('.btn');
        if (send.disabled) return; // already on its way
        send.disabled = true;
        await submit();
      },
    }, field, error ? h('p', { class: 'err', role: 'alert' }, error) : null, h('button', { class: 'btn' }, button)), ...extra);
  field.querySelector('input').focus();
}

function emailPage(error, value = '') {
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', required: true, maxlength: 120, value });
  signInCard(error, 'Parent Consultations', 'Sign in to book a time with your child’s teachers. There is no password: we email you a code.',
    h('label', { class: 'field' }, 'Your email address', email, h('small', {}, 'Use the address the school has for you.')),
    'Email me a code', () => askCode(email.value.trim()));
}

async function askCode(email) {
  try {
    await api('POST', 'family/code', { email });
    codePage(email);
  } catch (error) {
    emailPage(error.message, email);
  }
}

function codePage(email, error) {
  const code = h('input', { class: 'digits', inputmode: 'numeric', pattern: '[0-9]{6}', maxlength: 6, required: true, autocomplete: 'one-time-code', title: '6 digits' });
  // Typing or pasting the last digit signs in, without needing the button.
  code.addEventListener('input', () => { if (/^\d{6}$/.test(code.value)) code.form.requestSubmit(); });
  signInCard(error, 'Check your email', ['If the school has ', h('strong', {}, email), ' for you, a 6-digit code is on its way.'],
    h('label', { class: 'field' }, 'Code from the email', code, h('small', {}, 'It works for 10 minutes.')),
    'Sign in', async () => {
      try {
        await api('POST', 'family/signin', { email, code: code.value });
      } catch (failure) {
        return codePage(email, failure.message);
      }
      await start();
    },
    h('div', { class: 'stack small muted' },
      h('p', {}, 'Nothing after a few minutes? Check your junk folder and that the address above is right, then contact the school office.'),
      h('button', { type: 'button', class: 'link', onclick: () => emailPage('', email) }, 'Change address or send a new code')));
}

async function signOut() {
  await api('POST', 'family/signout', {}).catch(() => {});
  location.reload();
}

async function start() {
  try {
    child = null;
    history.replaceState(null, '');
    await refresh();
    render(true);
  } catch (error) {
    if (error.status === 401) return emailPage();
    app.replaceChildren(h('h1', {}, 'Parent Consultations'), h('p', { class: 'err', role: 'alert' }, error.message));
  }
}

start();
