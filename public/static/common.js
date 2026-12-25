export const SUBJECTS = {
  is: 'Islamic Studies',
  i2a: 'Ilm to Amal',
  both: 'Islamic Studies and Ilm to Amal',
};

/** Builds an element. Text is always set as text, so nothing a parent types can run as code. */
export function h(tag, props = {}, ...children) {
  const element = document.createElement(tag);
  for (const [name, value] of Object.entries(props)) {
    if (value === undefined || value === false) continue;
    if (name.startsWith('on')) element.addEventListener(name.slice(2), value);
    else if (name === 'class') element.className = value;
    else if (name === 'value') element.value = value;
    else element.setAttribute(name, value === true ? '' : value);
  }
  element.append(...children.flat(Infinity).filter((child) => child !== null && child !== undefined && child !== false));
  return element;
}

export function select(props, options, value) {
  const element = h('select', props, options.map(([key, label]) => h('option', { value: key }, label)));
  element.value = value ?? '';
  return element;
}

const ICONS = {
  plan: '<rect x="3" y="5" width="18" height="16" rx="3"/><path d="M3 10h18M8 3v4M16 3v4"/>',
  bookings: '<path d="M9 6h11M9 12h11M9 18h11M4 6h.01M4 12h.01M4 18h.01"/>',
  families: '<circle cx="9" cy="8" r="3.5"/><path d="M2.5 20c0-3.6 2.9-6 6.5-6s6.5 2.4 6.5 6M16 4.800a3.5 3.5 0 0 1 0 6.400M18 14.500c2.2.8 3.5 2.8 3.5 5.5"/>',
  setup: '<path d="M4 7h9M19 7h1M4 17h1M11 17h9"/><circle cx="16" cy="7" r="2.5"/><circle cx="8" cy="17" r="2.5"/>',
  logout: '<path d="M10 4H6a2 2 0 0 0-2 2v12a2 2 0 0 0 2 2h4M15 8l4 4-4 4M19 12H9"/>',
  tick: '<path d="M5 12.500l4.5 4.500L19 7.5"/>',
  back: '<path d="M15 5l-7 7 7 7"/>',
  next: '<path d="M9 5l7 7-7 7"/>',
  close: '<path d="M6 6l12 12M18 6L6 18"/>',
};

/** A small line drawing. It is hidden from screen readers, so always put words beside it or an aria-label on its button. */
export function icon(name) {
  const element = h('span', { class: 'icon', 'aria-hidden': 'true' });
  element.innerHTML = `<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.8" stroke-linecap="round" stroke-linejoin="round">${ICONS[name]}</svg>`;
  return element;
}

/** Asks before doing something that matters. Resolves to true only if they press the button that does it. */
export function ask(title, text, yes, no = 'Go back') {
  return new Promise((resolve) => {
    const box = h('dialog', { 'aria-label': title, onclose: () => { box.remove(); resolve(box.returnValue === 'yes'); } },
      h('form', { method: 'dialog', class: 'stack' },
        h('h2', {}, title), h('p', { class: 'muted' }, text),
        h('div', { class: 'choices' }, h('button', { class: 'btn sec', value: 'no' }, no), h('button', { class: 'btn danger', value: 'yes' }, yes))));
    document.body.append(box);
    box.showModal();
  });
}

export async function api(method, path, body) {
  let response;
  try {
    response = await fetch(`/api/${path}`, {
      method,
      headers: body === undefined ? {} : { 'Content-Type': 'application/json' },
      body: body === undefined ? undefined : JSON.stringify(body),
    });
  } catch {
    throw new Error('You seem to be offline. Please check your connection and try again.');
  }
  const data = await response.json().catch(() => null);
  if (!response.ok || !data) {
    throw Object.assign(new Error(data?.error ?? 'Something went wrong. Please try again.'), { status: response.status });
  }
  return data;
}

export const time = (minutes) =>
  `${String(Math.floor(minutes / 60)).padStart(2, '0')}:${String(minutes % 60).padStart(2, '0')}`;
export const range = (start, minutes) => `${time(start)} to ${time(start + minutes)}`;
export const minutesOf = (value) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

/** Time is booked in steps of this many minutes. */
export const STEP = 2;
export const inBreak = (day, start) => start >= day.break_start && start < day.break_end;
/** The parts of a day either side of its break, each as [start, end]. */
export const sessions = (day) =>
  day.break_end ? [[day.start_min, day.break_start], [day.break_end, day.end_min]] : [[day.start_min, day.end_min]];

/**
 * Splits one teacher's day into the times to show, each following on from the last so that no time is wasted.
 * `takenBy(start)` says what fills a step: a visit with its own length in minutes, `true`, or nothing.
 * Free time that is too little for a visit of `minutes` comes back with `short` set.
 */
export function timesOn(day, minutes, takenBy) {
  const times = [];
  for (const [from, to] of sessions(day)) {
    for (let start = from, end; start < to; start = end) {
      const by = takenBy(start) || null;
      const length = by?.minutes ?? minutes;
      for (end = start + STEP; end < to && end < start + length && (takenBy(end) || null) === by;) end += STEP;
      times.push({ start, end, by, short: !by && end - start < minutes });
    }
  }
  return times;
}

export function date(day, weekday = 'long') {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday,
    day: 'numeric',
    month: weekday === 'long' ? 'long' : 'short',
    timeZone: 'UTC',
  });
}

/** A date drawn like a page from a calendar. */
export function dateTile(day) {
  const part = (options) => new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', { ...options, timeZone: 'UTC' });
  return h('span', { class: 'tile', 'aria-hidden': 'true' },
    h('span', {}, part({ weekday: 'short' })), h('b', {}, part({ day: 'numeric' })), h('span', {}, part({ month: 'short' })));
}
