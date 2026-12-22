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
export const range = (start, slots) => `${time(start)} to ${time(start + slots * 10)}`;
export const minutesOf = (value) => {
  const [hours, minutes] = value.split(':').map(Number);
  return hours * 60 + minutes;
};

export function date(day, weekday = 'long') {
  return new Date(`${day}T12:00:00Z`).toLocaleDateString('en-GB', {
    weekday,
    day: 'numeric',
    month: weekday === 'long' ? 'long' : 'short',
    timeZone: 'UTC',
  });
}
