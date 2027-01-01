# Parent consultation booking

Parents sign in with their email address and a code sent to it, see their own children and book consultations. The school office sees every booking in an admin panel at `/admin`.

## How booking works

- The school loads the children, parents, classes and teachers. Parents never type these in, and see only their own children.
- Every parent uses the same web address. They enter an email address the school has for them, are sent a 6-digit code, and stay signed in on that device for 30 days.
- A code works once, for 10 minutes and five tries. An address can ask for 3 codes in 15 minutes and 8 in a day. An address the school does not have gets the same answer but no email, so nobody can find out who is listed.
- **Same teacher for both:** one 10-minute visit covering both subjects.
- **Different teachers:** two visits of 5 minutes, chosen one teacher at a time and never overlapping. Nothing is booked until the parent checks both and confirms. If one teacher has no times left, the other can still be booked, and the child shows as "One more to book" to the office.
- The office can change both lengths in Setup. Time is stored by the minute, so visits of different lengths follow each other without gaps.
- **A teacher who is away:** parents cannot book them on that day and are told why. The child's other teacher can still be booked. If the teacher is there on another day, the visit is offered on that day, also to a child who has already booked their other visit.
- Booked times are greyed out for everyone else, and update every 10 seconds. The database refuses bookings that overlap, even if two parents confirm at the same moment.
- A family cannot be booked with two teachers at once, including for brothers and sisters.
- Parents can sign in again to see or cancel a booking. A teacher whose email address is in Setup is emailed when a visit with them is booked or cancelled. If that email fails, the booking still stands and is marked for the office.

## Admin panel

- **Day plan:** what still needs doing, then every class side by side or one at a time, with its teacher and a print version. Classes that share a teacher and children share a column. If a teacher has two separate classes, a time booked in one shows as taken in the other. Press an empty time to block it for that teacher. It also prints a page for each teacher with their booked visits.
- **All bookings:** search, filter, print, or download for Excel.
- **Families:** import the student list, see who has not booked yet, and email the link to one parent or to everyone who has not had it, with a note of who has been emailed. Emailing everyone carries on by itself, a few emails at a time, and can be stopped. It warns when sign-in emails are not going out.
- **Setup:** teachers with their rooms and email addresses, classes, consultation days with a break for everyone, teachers who are away on a day, and opening or closing booking.

To email chosen parents something else, such as that a teacher can no longer come, add rows to the `notices` table. The schedule sends each one once and notes when in `sent_at`.

### The student list

The import takes the same CSV file as the attendance portal, with the columns ID, Name, Surname, Classes, Teachers, Contact 1, C1 Email, C1 Mob, C1 Mob2, C1 Tel, and the same for contacts 2 and 3. It shows what it found before changing anything.

- Children are matched by ID, so importing again keeps bookings. An email address that is no longer in the file is signed out.
- Children with an ID who are not in the new file are taken off the list. Any booking they had stays, marked "Check".
- Brothers and sisters are grouped by the main contact's email, or mobile if there is no email.
- After the event, remove the day in Setup. That clears its bookings, so the same children can book next term.

## Running it

It runs on Cloudflare: a Worker for the API, the pages in `public/` as static files, and a D1 database. You need Node 22.19 or newer to run it on your own computer.

```sh
npm install
cp .dev.vars.example .dev.vars    # sets the admin password for your computer only
npm run dev                       # http://localhost:3000
```

This uses a database on your computer, never the live one. To try it out, open `/admin`, import `sample-list.csv` (made-up families) in Families, and add a day in Setup. No real email is sent: run `npm run mail` in a second terminal, and it shows each email with its code.

`npm test` runs the tests in Cloudflare's own runtime with a throwaway database. `npm run check` checks the types.

## Putting it live on Cloudflare

Children's details are stored in the D1 database `parent-consultation`, which is locked to the EU. That can only be chosen when a database is created, so never replace it with one made without **Specify jurisdiction, European Union**. Its ID in `wrangler.jsonc` is not a secret.

1. Merge the code into `main`.
2. In the Cloudflare dashboard, open **Workers & Pages, Create application, GitHub** and choose this repository. Name the Worker `parent-consultations`, leave the build command empty, set the deploy command to `npx wrangler deploy`, and deploy. Every later change to `main` is then published by itself.
3. Open the Worker, then **Settings, Variables and Secrets**. Add these. The two passwords must have the type **Secret**:

   | Name | Value |
   | --- | --- |
   | `ADMIN_PASSWORD` | A long password for the admin panel |
   | `SMTP_HOST` | The outgoing mail server's name, from step 4 |
   | `SMTP_USER` | The full address of the mailbox that sends the codes |
   | `SMTP_PASSWORD` | That mailbox's password |

4. Sign-in codes are sent through the domain's own mail server. In the web hosting's cPanel, open **Email Accounts**, create a mailbox only for this, and press **Connect Devices** to see the outgoing server. The portal always uses port 465 with SSL/TLS. If the server is `mail.` followed by the domain, its DNS record in Cloudflare must be **DNS only** (grey cloud), as mail cannot pass through Cloudflare's proxy. Never turn on Cloudflare **Email Routing** for this domain, as that would take over its incoming email.
5. Publishing also sets up `consultations.hikmahmk.org.uk`, which needs the domain in the same Cloudflare account. In the domain's **SSL/TLS, Edge Certificates**, turn on **Always Use HTTPS**.
6. Open `/admin` on that address. Import the student list in Families, then add rooms and days in Setup.
7. In Setup, use **Send a test email** and check that it arrives. It shows what the mail server said if it fails. Then sign in as a parent with your own email address, and send the link from Families. Web hosts limit how many emails a domain can send in an hour, so find out the limit and choose it when you press **Email all parents**. The portal then keeps to about 80% of it, counting sign-in codes and emails to teachers too.

Database changes go in a new numbered file in `migrations/`; never edit one that has already run. Apply them before merging the code that needs them, with `npx wrangler login` and `npx wrangler d1 migrations apply DB --remote`. `npm run deploy` does that and publishes from your own computer.

Two things to know:

- The lock covers where the database runs and is stored. The Worker itself runs in the Cloudflare location nearest each visitor and stores nothing.
- Cloudflare's free plan allows 10 ms of computing time per request, which importing a whole school may go over. The Workers Paid plan removes that limit.

## Asking for a change

Every change, the reason for it and how to undo it are in [CHANGELOG.md](CHANGELOG.md), along with the decisions that later changes should keep to.

To ask Claude for a change, type `/change` and what you want, such as `/change let parents add a note when they cancel`. Claude reads the record first, tells you if the request goes against an earlier decision, makes the change and adds it to the record. The command is in `.claude/skills/change/SKILL.md`.

## Changing the look

Colours, type and shared components are in `public/static/theme.css`, which matches the attendance portal. What only this portal has is in `public/static/portal.css`. Logos are in `public/static/brand/`.

Never commit real pupil, parent or teacher details to this repository. They belong in the database only.
