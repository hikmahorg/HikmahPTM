# Changes to the consultation portal

What has changed, why, and how to undo it. Newest first. Read this before changing anything, and add to it in the same pull request as the change. To ask Claude for a change, type `/change` followed by what you want.

**This file is public.** Never put names, email addresses, phone numbers, passwords, or details about a particular family or teacher in it.

## Decisions to keep

These were decided on purpose. Do not undo one as a side effect of another change. If a request goes against one, say so and ask first.

| Decision | Why | Since |
| --- | --- | --- |
| Parents see and book only for their own children. The school loads the details; parents never type them in. | Asked for by the office | #1 |
| No double booking. The database itself refuses overlaps, through the primary key on `taken_slots`. | Asked for by the office | #1 |
| One teacher for both subjects means one visit. Two teachers means two visits. | The office wants to see those parents only once | #1 |
| The database stays locked to the EU. | Chosen by the office. It can only be set when a database is created | #1 |
| The look matches the attendance portal. `theme.css` is shared with it, so portal-only styles go in `portal.css`. | Asked for by the office | #1, #5 |
| Email goes through the domain's own mail server, never Cloudflare Email Routing. | Email Routing would take over the domain's incoming email | #2 |
| One link for every parent, with a code sent to an email address the school has for them. | Chosen by the office in place of a private link for each family | #3 |
| The sign-in page never reveals whether an email address is on the school's list. | Privacy | #3 |
| Marking a teacher away never cancels visits already booked. They are flagged for the office. | The office decides what happens to them | #8 |
| Emails to parents say the mailbox is not monitored and give the address for questions. | Asked for by the office | #11 |

## How to add an entry

Put it at the top of the list below:

```
### YYYY-MM-DD: what changed, in a few words (#pull request)

- **Asked for:** the request, in plain words. Say so if part of it was Claude's own choice.
- **Changed:** what is different for parents, teachers or the office.
- **Database:** the migration file, or "no change".
- **To undo:** what to revert, and anything to watch for.
```

The date is when it was published, or when the pull request was opened if it is still waiting. If an entry turns out to be wrong, correct it. If a later change replaces an earlier one, add a new entry and leave the old one. Changes Claude makes straight to the live bookings, without code, get an entry too, with "live data" in place of the pull request number. What the office does in the admin panel does not.

Undoing code does not undo a migration. Leave the tables as they are, or write a new numbered migration.

## Changes

### 2027-01-01: This record and the `/change` command (#15)

- **Asked for:** keep a record of changes in GitHub, and a command that reads it before a change and keeps it up to date.
- **Changed:** added this file, the `/change` command and `CLAUDE.md`. Nothing in the portal itself.
- **Database:** no change.
- **To undo:** revert #15.

### 2026-12-31: One-off emails to chosen parents (#14)

- **Asked for:** cancel one teacher's later visits and email those parents to choose a new time.
- **Changed:** rows added to the `notices` table are emailed once each, up to three a minute. There is no admin page for adding them. In the live data, 8 visits were cancelled and the teacher's later times blocked.
- **Database:** `0009_notices.sql`.
- **To undo:** revert #14. Notices not yet sent will not go out.

### 2026-12-28: Booked 10-minute visits shortened to 5 (live data)

- **Asked for:** make the booked 10-minute visits in some classes 5 minutes, keeping every appointment and its start time.
- **Changed:** 38 booked visits. Changing a length in Setup affects only new bookings, so this was done in the data, in both `appointments.minutes` and `taken_slots`.
- **Database:** no migration.
- **To undo:** not simple, as the freed times may since have been booked.

### 2026-12-26: Day plan by class (#13)

- **Asked for:** the admin day plan should be arranged by class.
- **Changed:** a column for each class instead of each teacher. Classes that share a teacher and children share a column. A teacher's time booked in one class shows as taken in their others.
- **Database:** no change.
- **To undo:** revert #13.

### 2026-12-26: Book one teacher when the other is full (#12)

- **Asked for:** not asked for. Claude found it when one teacher did not have enough times for every child, and the office chose to publish the fix.
- **Changed:** before, both visits had to be chosen together, so one full teacher blocked the whole booking. The child now shows as "One more to book".
- **Database:** no change.
- **To undo:** revert #12.

### 2026-12-26: Where parents send questions (#11)

- **Asked for:** tell parents the mailbox is not monitored and where to send questions.
- **Changed:** a line in the booking link and sign-in code emails. Replies go to the same address, which was Claude's addition. Emails to teachers are the same as before.
- **Database:** no change.
- **To undo:** revert #11.

### 2026-12-26: Visits of 5 minutes (#10)

- **Asked for:** 5-minute visits. Only even numbers worked before.
- **Changed:** a visit can be any whole number of minutes from 4 to 30. Booked time is stored by the minute.
- **Database:** `0008_one_minute_steps.sql`.
- **To undo:** do not revert it alone. The older code stores time in 2-minute steps, which does not suit odd lengths already booked.

### 2026-12-25: Email all parents (#9)

- **Asked for:** email every parent at the same time.
- **Changed:** one button in Families. A schedule sends a few emails each minute, within about 80% of the mail server's hourly limit, so it takes a while on purpose.
- **Database:** `0007_email_all.sql`.
- **To undo:** press Stop in Families, which is enough to stop the emails. Do not revert #9 alone, as the one-off emails in #14 use the same schedule.

### 2026-12-25: Teachers away (#8)

- **Asked for:** parents must not be able to book a teacher who is not available.
- **Changed:** Setup marks a teacher away for a day. The child's other teacher can still be booked, which was Claude's reading of the request.
- **Database:** `0006_teachers_away.sql`.
- **To undo:** to bring one teacher back, change it in Setup. Later changes build on this code, so do not revert it.

### 2026-12-25: Two visit lengths (#7)

- **Asked for:** 6 minutes with each of two teachers, 10 minutes with a shared one. Later changed by #10.
- **Changed:** both lengths are set in Setup, Booking.
- **Database:** `0005_visit_lengths.sql`. It renames columns.
- **To undo:** do not revert it. The code before it cannot run on the renamed columns.

### 2026-12-25: Daily break and printed teacher pages (#6)

- **Asked for:** a Salah break, and a way to print each teacher's booked times.
- **Changed:** one break for each day, for every teacher, set in Setup, Days. Day plan prints a page for each teacher.
- **Database:** `0004_day_breaks.sql`.
- **To undo:** remove the break in Setup. Later changes build on this code.

### 2026-12-25: Easier booking and admin pages (#5)

- **Asked for:** make it more user friendly and keep the theme.
- **Changed:** parents choose one teacher at a time, then check and confirm. The day plan starts with a to-do list, and Setup is split into pages.
- **Database:** no change.
- **To undo:** later changes build on these pages, so change them forward instead of reverting.

### 2026-12-25: Emails to teachers (#4)

- **Asked for:** email a teacher when a visit is booked.
- **Changed:** teachers with an address in Setup are emailed. Emails for cancelled visits were Claude's addition.
- **Database:** `0003_teacher_emails.sql`.
- **To undo:** clear a teacher's address in Setup to stop their emails.

### 2026-12-25: Sign in with an emailed code (#3)

- **Asked for:** one shared link with a code sent by email, and email in place of WhatsApp.
- **Changed:** replaced the private family links, which no longer sign anyone in.
- **Database:** `0002_email_codes.sql`.
- **To undo:** do not revert it. Parents have been sent the shared link.

### 2026-12-25: Email through the domain's mail server (#2)

- **Asked for:** use the school's own email instead of a Cloudflare email service.
- **Changed:** the portal can send email, with a test button in Setup.
- **Database:** no change.
- **To undo:** do not revert it. Parents cannot sign in without email.

### 2026-12-24: First version (#1)

- **Asked for:** parents book consultations for Islamic Studies and Ilm to Amal, booked times are greyed out, and the office sees every booking. Hosted on Cloudflare.
- **Changed:** the booking page, the admin panel and the student list import.
- **Database:** `0001_initial.sql`.
