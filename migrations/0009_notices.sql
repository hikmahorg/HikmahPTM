-- One-off emails to parents, such as when a teacher can no longer come at a time that is booked. Added by hand, sent by the schedule.
CREATE TABLE notices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  name TEXT NOT NULL,
  subject TEXT NOT NULL,
  -- The message without the greeting and the ending. A blank line starts a new paragraph.
  body TEXT NOT NULL,
  -- The page that the button opens.
  link TEXT NOT NULL,
  -- Not sent before this time.
  send_after INTEGER NOT NULL DEFAULT 0,
  tries INTEGER NOT NULL DEFAULT 0,
  -- When sending began and when it was accepted, or 0.
  sending_at INTEGER NOT NULL DEFAULT 0,
  sent_at INTEGER NOT NULL DEFAULT 0,
  error TEXT NOT NULL DEFAULT ''
);
