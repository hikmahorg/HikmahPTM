-- Where a teacher is told about visits that are booked or cancelled. Empty means they are not emailed.
ALTER TABLE teachers ADD COLUMN email TEXT NOT NULL DEFAULT '';

-- 1 when the teacher could not be emailed about this visit, so the office can tell them.
ALTER TABLE appointments ADD COLUMN email_failed INTEGER NOT NULL DEFAULT 0;
