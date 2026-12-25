-- Visits can be any even number of minutes, so lengths are kept in minutes instead of 10-minute slots.
-- The version of the portal before this one cannot run on these tables, so publish straight after applying it.
ALTER TABLE settings RENAME COLUMN combined_slots TO combined_minutes;
ALTER TABLE settings ADD COLUMN single_minutes INTEGER NOT NULL DEFAULT 6;
UPDATE settings SET combined_minutes = 10;

ALTER TABLE appointments RENAME COLUMN slots TO minutes;
UPDATE appointments SET minutes = minutes * 10;

-- taken_slots now has one row for every 2 minutes, so visits of different lengths can sit back to back
-- and its primary key still makes any overlap impossible.
INSERT INTO taken_slots (day_id, teacher_id, start_min, appointment_id, family_id)
SELECT t.day_id, t.teacher_id, t.start_min + j.value, t.appointment_id, t.family_id FROM taken_slots t, json_each('[2,4,6,8]') j;
