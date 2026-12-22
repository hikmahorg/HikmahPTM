# Parent consultation booking

Parents open their family's own link, see their own children and book 10-minute consultations. The school office sees every booking in an admin panel at `/admin`.

## How booking works

- The school loads the children, parents, classes and teachers. Parents never type these in, and see only their own children.
- Each family has one private link, for both parents. To open it, a parent enters the last 4 digits of a mobile number the school has for them. Five wrong tries lock the link for 15 minutes, and longer each time after that.
- **Same teacher for both:** one visit of two slots in a row (20 minutes), covering both subjects. The office can change this to one 10-minute slot in Setup.
- **Different teachers:** two slots, chosen separately, never at the same time.
- Booked slots are greyed out for everyone else, and update every 10 seconds. The database refuses a second booking of the same slot, even if two parents confirm at the same moment.
- A family cannot be booked with two teachers at once, including for brothers and sisters.
- Parents can open their link again to see or cancel a booking. The portal does not send messages itself.

## Admin panel

- **Day plan:** every teacher side by side, with a print version. Click a free slot to block it for a break.
- **All bookings:** search, filter, print, or download for Excel.
- **Families:** import the student list, see who has not booked yet, and send each parent their link by WhatsApp.
- **Setup:** teachers and rooms, classes, consultation days, and opening or closing booking.

### The student list

The import takes the same CSV file as the attendance portal, with the columns ID, Name, Surname, Classes, Teachers, Contact 1, C1 Email, C1 Mob, C1 Mob2, C1 Tel, and the same for contacts 2 and 3. It shows what it found before changing anything.

- Children are matched by ID, so importing again keeps links and bookings.
- Children with an ID who are not in the new file are taken off the list. Any booking they had stays, marked "Check".
- Brothers and sisters are grouped by the main contact's email, or mobile if there is no email.
- After the event, remove the day in Setup. That clears its bookings, so the same children can book next term.

## Running it

It uses [Bun](https://bun.sh), Hono and MySQL 8.

```sh
bun install
cp .env.example .env    # then edit it
bun run sample          # optional: made-up families and days, prints their links
bun run dev             # http://localhost:3000
```

`bun test` needs a MySQL server. It empties and uses its own database, `consultations_test` (change it with `TEST_MYSQL_URL`).

## Putting it live on Railway

1. In Railway, create a project with a MySQL database, then add this repository as a service.
2. Give the service two variables: `MYSQL_URL` set to `${{MySQL.MYSQL_URL}}`, and `ADMIN_PASSWORD` set to a long password.
3. Under Settings, Networking, generate a domain.
4. Open `/admin`. Import the student list in Families, then add rooms and days in Setup.
5. Check a few families, then send the links from Families.

Give it its own database, not the one another portal uses. Database changes in `migrations/` run by themselves on startup; add a new numbered file rather than editing one that has run.

## Changing the look

Colours, type and shared components are in `public/static/theme.css`. Logos are in `public/static/brand/`.

Never commit real pupil, parent or teacher details to this repository. They belong in the database only.
