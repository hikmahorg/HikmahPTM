-- A break for everyone during a consultation day, such as Salah. Both are 0 when the day has none.
ALTER TABLE days ADD COLUMN break_start INTEGER NOT NULL DEFAULT 0;
ALTER TABLE days ADD COLUMN break_end INTEGER NOT NULL DEFAULT 0;
