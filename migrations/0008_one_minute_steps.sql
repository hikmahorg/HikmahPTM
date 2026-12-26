-- taken_slots now has one row for every minute, so visits can be 5 minutes long. Everything so far is in steps of 2 minutes.
INSERT INTO taken_slots (day_id, teacher_id, start_min, appointment_id, family_id)
SELECT day_id, teacher_id, start_min + 1, appointment_id, family_id FROM taken_slots WHERE start_min % 2 = 0
ON CONFLICT DO NOTHING;
