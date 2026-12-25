-- Emailing the booking link to every parent, a few at a time so the mail server's hourly limit is kept.
CREATE TABLE mailing (
  id INTEGER PRIMARY KEY CHECK (id = 1),
  active INTEGER NOT NULL DEFAULT 0,
  -- How many emails the mail server allows in an hour.
  hourly_limit INTEGER NOT NULL DEFAULT 50,
  link TEXT NOT NULL DEFAULT '',
  total INTEGER NOT NULL DEFAULT 0,
  -- After an email fails, nothing more is sent until this time.
  paused_until INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);
INSERT INTO mailing (id) VALUES (1);

-- The addresses still to be emailed.
CREATE TABLE invite_queue (
  email TEXT PRIMARY KEY,
  tries INTEGER NOT NULL DEFAULT 0,
  -- When sending this one began, or 0 while it waits.
  sending_at INTEGER NOT NULL DEFAULT 0
);
