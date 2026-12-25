import { api, date, h, range, SUBJECTS, time } from './common.js';

const app = document.getElementById('app');
let portal;
let child; // the child being booked, or null while looking at the family's list
let notes = '';
let dayId;
let picks = {}; // subject -> { dayId, start }
let message = ''; // something went wrong
let notice = ''; // something went right
let sending = false;

async function refresh() {
  portal = await api('GET', 'family');
  if (!portal.days.some((d) => d.id === dayId)) dayId = portal.days[0]?.id;
  const taken = new Set(portal.taken.map((s) => `${s.day_id}:${s.teacher_id}:${s.start_min}`));
  const mine = new Set(portal.mine.map((s) => `${s.day_id}:${s.start_min}`));
  portal.isTaken = (day, teacher, start) => taken.has(`${day}:${teacher}:${start}`);
  portal.isMine = (day, start) => mine.has(`${day}:${start}`);
  if (child) child = portal.children.find((s) => s.id === child.id && !s.appointments.length) ?? null;

  const needed = child?.visits ?? [];
  for (const subject of Object.keys(picks)) {
    const visit = needed.find((v) => v.subject === subject);
    if (!visit) delete picks[subject];
    else if (state(visit, portal.days.find((d) => d.id === picks[subject].dayId), picks[subject].start) !== 'free') {
      delete picks[subject];
      message = 'The time you chose has just been booked by someone else. Please choose another.';
    }
  }
}

/** Whether a visit could start at this time: free, booked, short (runs into a booking) or clash (you are with another teacher). */
function state(visit, day, start) {
  if (!day || start < day.start_min || start >= day.end_min) return 'booked';
  const times = Array.from({ length: visit.slots }, (_, i) => start + i * 10);
  if (portal.isTaken(day.id, visit.teacherId, start)) return 'booked';
  if (times.some((t) => t >= day.end_min || portal.isTaken(day.id, visit.teacherId, t))) return 'short';
  if (times.some((t) => portal.isMine(day.id, t))) return 'clash';
  const other = Object.entries(picks).find(([subject]) => subject !== visit.subject)?.[1];
  return other && other.dayId === day.id && times.includes(other.start) ? 'clash' : 'free';
}

const visitLine = (a) =>
  h('div', { class: 'visit' },
    h('span', { class: 'small muted' }, SUBJECTS[a.subject]),
    h('strong', {}, `${date(a.day)}, ${range(a.start_min, a.slots)}`),
    h('span', {}, [a.teacher_name, a.room].filter(Boolean).join(', ')));

function childCard(s) {
  const heading = h('div', {}, h('h2', {}, s.name), s.classes && h('p', { class: 'muted' }, s.classes));
  if (s.appointments.length) {
    return h('section', { class: 'card', 'aria-label': s.name }, heading, s.appointments.map(visitLine),
      h('button', { type: 'button', class: 'btn sm danger noprint', onclick: () => cancel(s) }, 'Cancel or change'));
  }
  const canBook = portal.open && portal.days.length && s.visits.length;
  return h('section', { class: 'card', 'aria-label': s.name }, heading,
    canBook
      ? h('button', {
          type: 'button',
          class: 'btn',
          onclick: () => { child = s; picks = {}; notes = ''; message = notice = ''; render(true); },
        }, 'Choose a time')
      : h('p', { class: 'note' }, s.visits.length
          ? 'Booking is not open at the moment. Please contact the school office.'
          : 'No teacher is set for this child yet. Please contact the school office.'));
}

function familyStep() {
  return [
    h('div', { class: 'hello' },
      h('h1', {}, portal.title),
      h('p', { class: 'muted' }, `${portal.parentName ? `Assalamu alaikum ${portal.parentName}. ` : ''}Please book a consultation for each child. If one teacher takes both subjects, you will see them once and cover both together.`)),
    notice && h('p', { class: 'ok', role: 'status' }, notice),
    message && h('p', { class: 'err', role: 'alert' }, message),
    portal.children.length ? portal.children.map(childCard) : h('p', { class: 'note' }, 'There are no children on your list. Please contact the school office.'),
    h('p', { class: 'small muted' }, 'Is something wrong with these details? Please contact the school office.'),
    h('div', {}, h('button', { type: 'button', class: 'btn sm sec', onclick: signOut }, 'Sign out')),
  ].flat();
}

async function cancel(s) {
  if (!confirm(`Cancel ${s.firstName}’s booking? The times will be offered to other parents, and you can then choose new ones.`)) return;
  message = notice = '';
  try {
    await api('DELETE', `family/bookings/${s.id}`);
    notice = `${s.firstName}’s booking is cancelled.`;
  } catch (error) {
    message = error.message;
  }
  await refresh().catch(() => {});
  render(true);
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
  const needed = child.visits;
  const day = portal.days.find((d) => d.id === dayId);
  const starts = [];
  for (let t = day.start_min; t < day.end_min; t += 10) starts.push(t);
  const ready = needed.every((v) => picks[v.subject]);
  return [
    h('div', { class: 'hello' },
      h('h1', {}, `Choose a time for ${child.firstName}`),
      h('p', { class: 'muted' }, needed[0].subject === 'both'
        ? `${needed[0].teacherName} teaches ${child.firstName} both subjects, so you have one ${needed[0].slots * 10}-minute visit covering both.`
        : needed.length === 1 ? 'Please choose one time.' : `${child.firstName} has two teachers, so please choose two different times.`)),
    portal.days.length > 1 && h('div', { class: 'chips', role: 'group', 'aria-label': 'Day' },
      portal.days.map((d) => h('button', {
        type: 'button', class: 'chip', 'aria-pressed': String(d.id === dayId), onclick: () => { dayId = d.id; render(); },
      }, date(d.day, 'short')))),
    portal.days.length === 1 && h('p', {}, h('strong', {}, date(day.day))),
    needed.map((visit) => {
      const buttons = starts.map((start) => slotButton(visit, day, start));
      return h('section', { class: 'card', 'aria-label': SUBJECTS[visit.subject] },
        h('div', {}, h('h2', {}, SUBJECTS[visit.subject]), h('p', { class: 'muted' }, `${visit.teacherName}, ${visit.slots * 10} minutes`)),
        starts.some((start) => state(visit, day, start) === 'free')
          ? null
          : h('p', { class: 'note' }, 'There are no times left with this teacher on this day. Please try another day or contact the school office.'),
        h('div', { class: 'slots' }, buttons));
    }),
    h('label', { class: 'field' }, 'Anything the teacher should know? (optional)',
      h('textarea', { maxlength: 500, value: notes, oninput: (event) => (notes = event.target.value) })),
    h('div', { class: 'footer' },
      message && h('p', { class: 'err', role: 'alert' }, message),
      needed.filter((v) => picks[v.subject]).map((v) => {
        const pick = picks[v.subject];
        return h('p', { class: 'small' }, h('strong', {}, `${SUBJECTS[v.subject]}: `),
          `${date(portal.days.find((d) => d.id === pick.dayId).day, 'short')}, ${range(pick.start, v.slots)}`);
      }),
      h('div', { class: 'two' },
        h('button', { type: 'button', class: 'btn sec', onclick: () => { child = null; message = ''; render(true); } }, 'Back'),
        h('button', { type: 'button', class: 'btn', disabled: !ready || sending, onclick: book }, sending ? 'Booking…' : 'Confirm booking'))),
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
    notice = `${name}’s booking is confirmed. Come back at any time to see it.`;
    await refresh().catch(() => location.reload());
  } catch (error) {
    if (error.status === 401) return location.reload();
    await refresh().catch(() => {});
    message = error.message;
  }
  sending = false;
  render(!child);
}

function render(moved = false) {
  const content = child ? timesStep() : familyStep();
  const controls = () => [...app.querySelectorAll('button, textarea')];
  const active = document.activeElement;
  const focused = controls().indexOf(active);
  const caret = active?.selectionStart;
  app.replaceChildren(...content.flat().filter(Boolean));
  if (moved) return scrollTo(0, 0);
  // Drawing the page again would otherwise lose a parent's place while typing or using a keyboard.
  const again = focused >= 0 && controls()[focused];
  if (!again) return;
  again.focus({ preventScroll: true });
  if (again.tagName === 'TEXTAREA') again.setSelectionRange(caret, caret);
}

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

function signInCard(error, intro, field, button, submit, ...extra) {
  app.replaceChildren(
    h('div', { class: 'hello' }, h('h1', {}, 'Parent Consultations'), h('p', { class: 'muted' }, intro)),
    h('form', {
      class: 'card',
      onsubmit: async (event) => {
        event.preventDefault();
        const pressed = event.submitter;
        if (pressed) pressed.disabled = true;
        await submit();
      },
    }, field, error ? h('p', { class: 'err', role: 'alert' }, error) : null, h('button', { class: 'btn' }, button), extra));
  field.querySelector('input').focus();
}

function emailPage(error, value = '') {
  const email = h('input', { type: 'email', name: 'email', autocomplete: 'email', required: true, maxlength: 120, value });
  signInCard(error, 'Enter your email address and we will send you a code to sign in.',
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
  signInCard(error, `If the school has ${email} for you, a 6-digit code is on its way. If nothing arrives in a few minutes, check your junk folder, then contact the school office.`,
    h('label', { class: 'field' }, 'Code from the email', code, h('small', {}, 'It works for 10 minutes.')),
    'Sign in', async () => {
      try {
        await api('POST', 'family/signin', { email, code: code.value });
      } catch (failure) {
        return codePage(email, failure.message);
      }
      await start();
    },
    h('button', { type: 'button', class: 'btn sec', onclick: () => emailPage('', email) }, 'Send a new code'));
}

async function signOut() {
  await api('POST', 'family/signout', {}).catch(() => {});
  location.reload();
}

async function start() {
  try {
    child = null;
    await refresh();
    render(true);
  } catch (error) {
    if (error.status === 401) return emailPage();
    app.replaceChildren(h('h1', {}, 'Parent Consultations'), h('p', { class: 'err', role: 'alert' }, error.message));
  }
}

start();
