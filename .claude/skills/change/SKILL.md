---
name: change
description: Make a change to the consultation portal and keep CHANGELOG.md up to date. Use for any request to add, change, fix, remove or undo something in the portal, its emails, its settings or its live data, whether or not the person typed /change.
argument-hint: "[what you would like changed]"
---

# Change the portal

The request: $ARGUMENTS

If the request is empty, ask what they would like changed and stop there.

## 1. Read before changing

1. Get the latest `main`, so the record is current.
2. Read `CHANGELOG.md`: all of "Decisions to keep", and every entry that touches the same part of the portal. Read the pull request of an entry when the entry is not enough.
3. Look for open pull requests that touch the same part.
4. Read the parts of `README.md` that describe what you are changing.

If the request goes against a decision in the table, or undoes an earlier change, tell the person which one and ask before going on. If it was already done, say so and point to the entry.

## 2. Make the change

- Work on a branch, never on `main`. Merging to `main` publishes the portal by itself.
- Change only what was asked for.
- A database change goes in a new numbered file in `migrations/`. Never edit one that has already run.
- Add or update tests, then run `npm run check` and `npm test`.
- Look at changed pages in a browser at phone and desktop sizes, with made-up families.

## 3. Record it

In the same pull request as the change:

1. Add an entry at the top of "Changes" in `CHANGELOG.md`, in the format given there. Add the pull request's number once it is open.
2. Update "Decisions to keep" if the person decided something that later changes must respect, or changed an earlier decision.
3. Update `README.md` if it no longer describes the portal correctly.

A change made straight to the live bookings, without code, needs an entry too, in a pull request of its own.

The repository is public. Keep names, email addresses, phone numbers, passwords, and details about a particular family or teacher out of the code, the record, commits and pull requests. Write "one teacher", not who.

## 4. Publish

Ask for the person's go-ahead before merging, before applying a migration to the live database, before changing live data, and before emailing real parents or teachers, unless they already asked for that step. Apply a migration before merging the code that needs it.

When it is done, tell the person what changed, and that it is in the record.
