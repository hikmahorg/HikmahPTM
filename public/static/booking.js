import { api, date, h, range, SUBJECTS } from './common.js';

const app = document.getElementById('app');
const token = location.hash.slice(1);
const isNew = new URLSearchParams(location.search).has('new');
const link = `${location.origin}/booking#${token}`;

function show(booking, error) {
  const copy = h('button', {
    type: 'button',
    class: 'btn sec noprint',
    onclick: async () => {
      try {
        await navigator.clipboard.writeText(link);
        copy.textContent = 'Copied';
      } catch {
        copy.textContent = 'Press and hold the link to copy it';
      }
    },
  }, 'Copy link');
  app.replaceChildren(
    ...[
      error && h('p', { class: 'err', role: 'alert' }, error),
      isNew && h('p', { class: 'ok', role: 'status' }, 'Your booking is confirmed.'),
      h('div', { class: 'hello' }, h('h1', {}, `Consultation for ${booking.childName}`), h('p', { class: 'muted' }, `Booked by ${booking.parentName}`)),
      h('div', { class: 'rows' }, booking.appointments.map((a) =>
        h('div', { class: 'visit' },
          h('span', { class: 'small muted' }, SUBJECTS[a.subject]),
          h('strong', {}, `${date(a.day)}, ${range(a.start_min, a.slots)}`),
          h('span', {}, [a.teacher_name, a.room].filter(Boolean).join(', '))))),
      h('div', { class: 'card noprint' },
        h('h2', {}, 'Keep this link'),
        h('p', { class: 'small muted' }, 'Use it to see or cancel your booking. To change a time, cancel and then book again.'),
        h('p', { class: 'linkbox' }, link), copy),
      h('a', { class: 'btn noprint', href: '/' }, 'Book for another child'),
      h('button', {
        type: 'button',
        class: 'btn danger noprint',
        onclick: async () => {
          if (!confirm('Cancel this booking? Your times will be offered to other parents.')) return;
          try {
            await api('DELETE', `bookings/${encodeURIComponent(token)}`);
            app.replaceChildren(h('p', { class: 'ok', role: 'status' }, 'Your booking has been cancelled.'), h('a', { class: 'btn', href: '/' }, 'Book a new time'));
          } catch (failure) {
            show(booking, failure.message);
          }
        },
      }, 'Cancel this booking'),
    ].filter(Boolean),
  );
}

try {
  if (!token) throw new Error('This link is not complete. Please open the full link you were given.');
  show(await api('GET', `bookings/${encodeURIComponent(token)}`));
} catch (error) {
  app.replaceChildren(h('p', { class: 'err', role: 'alert' }, error.message), h('a', { class: 'btn', href: '/' }, 'Go to booking'));
}
