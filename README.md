# Parent consultation booking

Parents open one link, pick their child's classes and book 10-minute consultations. The school office sees every booking in an admin panel at `/admin`.

## How booking works

- Every child is in one Islamic Studies class and one Ilm to Amal class. The classes decide which teachers the parent sees.
- **Same teacher for both:** one visit of two slots in a row (20 minutes), covering both subjects. The office can change this to one 10-minute slot in Setup.
- **Different teachers:** two slots, chosen separately, never at the same time.
- Booked slots are greyed out for everyone else, and update every 10 seconds. The database refuses a second booking of the same slot, even if two parents confirm at the same moment.
- A parent (recognised by mobile number) cannot be booked with two teachers at once, including for brothers and sisters.
- After booking, the parent gets a private link to see or cancel the booking. No emails or texts are sent.

## Admin panel

- **Day plan:** every teacher side by side, with a print version. Click a free slot to block it for a break.
- **All bookings:** search, filter, print, or download for Excel.
- **Setup:** teachers and rooms, classes, consultation days, and opening or closing booking.

## Running it

It uses [Bun](https://bun.sh), Hono and MySQL 8.

```sh
bun install
cp .env.example .env    # then edit it
bun run sample          # optional: made-up teachers, classes and days
bun run dev             # http://localhost:3000
```

`bun test` needs a MySQL server. It empties and uses its own database, `consultations_test` (change it with `TEST_MYSQL_URL`).

## Putting it live on Railway

1. In Railway, create a project with a MySQL database, then add this repository as a service.
2. Give the service two variables: `MYSQL_URL` set to `${{MySQL.MYSQL_URL}}`, and `ADMIN_PASSWORD` set to a long password.
3. Under Settings, Networking, generate a domain. That address is the link for parents.
4. Open `/admin` and fill in Setup: teachers first, then classes, then days.

Give it its own database, not the one another portal uses. Database changes in `migrations/` run by themselves on startup; add a new numbered file rather than editing one that has run.

## Changing the look

Colours, type and shared components are in `public/static/theme.css`. Logos are in `public/static/brand/`.

Never commit real pupil, parent or teacher details to this repository. They belong in the database only.
