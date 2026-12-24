CREATE TABLE settings (
  id INTEGER PRIMARY KEY,
  title TEXT NOT NULL,
  booking_open INTEGER NOT NULL,
  -- How many 10-minute slots a parent gets when one teacher covers both subjects (1 or 2).
  combined_slots INTEGER NOT NULL,
  -- Signs the cookies that keep parents signed in. Made here so each database has its own.
  session_secret TEXT NOT NULL
);
INSERT INTO settings VALUES (1, 'Parent Consultations', 1, 2, hex(randomblob(32)));

-- Wrong admin passwords in the last few minutes, by the address they came from.
CREATE TABLE login_failures (
  ip TEXT NOT NULL,
  at INTEGER NOT NULL
);

CREATE TABLE teachers (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE UNIQUE,
  room TEXT NOT NULL DEFAULT ''
);

-- A class is one subject group with one teacher. A child is in one class for each subject.
CREATE TABLE classes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL COLLATE NOCASE,
  subject TEXT NOT NULL CHECK (subject IN ('is', 'i2a')),
  teacher_id INTEGER REFERENCES teachers (id),
  UNIQUE (subject, name)
);

-- Times are minutes after midnight, local school time.
CREATE TABLE days (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  day TEXT NOT NULL UNIQUE,
  start_min INTEGER NOT NULL,
  end_min INTEGER NOT NULL
);

-- One family per set of brothers and sisters, with one private link for both parents.
CREATE TABLE families (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  token TEXT NOT NULL UNIQUE,
  failed_attempts INTEGER NOT NULL DEFAULT 0,
  locked_until INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE contacts (
  family_id INTEGER NOT NULL REFERENCES families (id) ON DELETE CASCADE,
  position INTEGER NOT NULL,
  name TEXT NOT NULL,
  mobile TEXT NOT NULL,
  mobile2 TEXT NOT NULL,
  email TEXT NOT NULL,
  PRIMARY KEY (family_id, position)
);

CREATE TABLE children (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  -- The school's own ID, which matches a child to the same child in the next import.
  school_id TEXT UNIQUE,
  first_name TEXT NOT NULL COLLATE NOCASE,
  last_name TEXT NOT NULL COLLATE NOCASE,
  family_id INTEGER NOT NULL REFERENCES families (id),
  is_class_id INTEGER REFERENCES classes (id),
  i2a_class_id INTEGER REFERENCES classes (id),
  active INTEGER NOT NULL DEFAULT 1
);
CREATE INDEX children_family ON children (family_id);

CREATE TABLE bookings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  child_id INTEGER NOT NULL UNIQUE REFERENCES children (id),
  -- The parent who booked, as their details were at the time.
  parent_name TEXT NOT NULL,
  phone TEXT NOT NULL,
  notes TEXT NOT NULL,
  created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE TABLE appointments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  booking_id INTEGER NOT NULL REFERENCES bookings (id) ON DELETE CASCADE,
  day_id INTEGER NOT NULL REFERENCES days (id),
  teacher_id INTEGER NOT NULL REFERENCES teachers (id),
  subject TEXT NOT NULL CHECK (subject IN ('is', 'i2a', 'both')),
  start_min INTEGER NOT NULL,
  slots INTEGER NOT NULL,
  UNIQUE (booking_id, subject)
);

-- One row per occupied 10-minute slot. The primary key is what makes double booking impossible,
-- however many parents press Confirm at the same moment. A row without an appointment is a slot
-- the office has blocked out.
CREATE TABLE taken_slots (
  day_id INTEGER NOT NULL REFERENCES days (id) ON DELETE CASCADE,
  teacher_id INTEGER NOT NULL REFERENCES teachers (id) ON DELETE CASCADE,
  start_min INTEGER NOT NULL,
  appointment_id INTEGER REFERENCES appointments (id) ON DELETE CASCADE,
  family_id INTEGER,
  PRIMARY KEY (day_id, teacher_id, start_min),
  -- A family cannot be with two teachers at once, across brothers and sisters too.
  UNIQUE (family_id, day_id, start_min)
);
CREATE INDEX taken_slots_appointment ON taken_slots (appointment_id);
