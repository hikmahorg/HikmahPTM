-- The latest sign-in code for each email address. Only a signed form of the code is kept.
CREATE TABLE login_codes (
  email TEXT PRIMARY KEY,
  signature TEXT NOT NULL,
  expires_at INTEGER NOT NULL,
  tries INTEGER NOT NULL DEFAULT 0
);

-- Every request for a code in the last day, listed address or not, to limit how many are sent.
CREATE TABLE code_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL,
  ip TEXT NOT NULL,
  at INTEGER NOT NULL,
  -- 1 when the email could not be sent.
  failed INTEGER NOT NULL DEFAULT 0
);

-- A parent is known by their email address, so it is looked up on every visit.
CREATE INDEX contacts_email ON contacts (lower(email));

-- When each parent was last emailed the booking link.
CREATE TABLE invites (
  email TEXT PRIMARY KEY,
  at INTEGER NOT NULL
);
