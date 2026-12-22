CREATE TABLE settings (
  id TINYINT PRIMARY KEY,
  title VARCHAR(80) NOT NULL,
  booking_open TINYINT(1) NOT NULL,
  -- How many 10-minute slots a parent gets when one teacher covers both subjects (1 or 2).
  combined_slots TINYINT NOT NULL,
  -- Signs the cookies that keep parents signed in. Made here so each database has its own.
  session_secret CHAR(64) NOT NULL
);
INSERT INTO settings VALUES (1, 'Parent Consultations', 1, 2, HEX(RANDOM_BYTES(32)));

CREATE TABLE teachers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  room VARCHAR(60) NOT NULL DEFAULT ''
);

-- A class is one subject group with one teacher. A child is in one class for each subject.
CREATE TABLE classes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  subject ENUM('is', 'i2a') NOT NULL,
  teacher_id INT NULL,
  UNIQUE KEY uq_class (subject, name),
  FOREIGN KEY (teacher_id) REFERENCES teachers (id)
);

-- Times are minutes after midnight, local school time.
CREATE TABLE days (
  id INT AUTO_INCREMENT PRIMARY KEY,
  day CHAR(10) NOT NULL UNIQUE,
  start_min SMALLINT NOT NULL,
  end_min SMALLINT NOT NULL
);

-- One family per set of brothers and sisters, with one private link for both parents.
CREATE TABLE families (
  id INT AUTO_INCREMENT PRIMARY KEY,
  token CHAR(36) NOT NULL UNIQUE,
  failed_attempts INT NOT NULL DEFAULT 0,
  locked_until BIGINT NOT NULL DEFAULT 0
);

CREATE TABLE contacts (
  family_id INT NOT NULL,
  position TINYINT NOT NULL,
  name VARCHAR(80) NOT NULL,
  mobile VARCHAR(20) NOT NULL,
  mobile2 VARCHAR(20) NOT NULL,
  email VARCHAR(120) NOT NULL,
  PRIMARY KEY (family_id, position),
  FOREIGN KEY (family_id) REFERENCES families (id) ON DELETE CASCADE
);

CREATE TABLE children (
  id INT AUTO_INCREMENT PRIMARY KEY,
  -- The school's own ID, which matches a child to the same child in the next import.
  school_id VARCHAR(60) NULL UNIQUE,
  first_name VARCHAR(80) NOT NULL,
  last_name VARCHAR(80) NOT NULL,
  family_id INT NOT NULL,
  is_class_id INT NULL,
  i2a_class_id INT NULL,
  active TINYINT(1) NOT NULL DEFAULT 1,
  FOREIGN KEY (family_id) REFERENCES families (id),
  FOREIGN KEY (is_class_id) REFERENCES classes (id),
  FOREIGN KEY (i2a_class_id) REFERENCES classes (id)
);

CREATE TABLE bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  child_id INT NOT NULL,
  -- The parent who booked, as their details were at the time.
  parent_name VARCHAR(80) NOT NULL,
  phone VARCHAR(20) NOT NULL,
  notes VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_child (child_id),
  FOREIGN KEY (child_id) REFERENCES children (id)
);

CREATE TABLE appointments (
  id INT AUTO_INCREMENT PRIMARY KEY,
  booking_id INT NOT NULL,
  day_id INT NOT NULL,
  teacher_id INT NOT NULL,
  subject ENUM('is', 'i2a', 'both') NOT NULL,
  start_min SMALLINT NOT NULL,
  slots TINYINT NOT NULL,
  FOREIGN KEY (booking_id) REFERENCES bookings (id) ON DELETE CASCADE,
  FOREIGN KEY (day_id) REFERENCES days (id),
  FOREIGN KEY (teacher_id) REFERENCES teachers (id)
);

-- One row per occupied 10-minute slot. The primary key is what makes double booking impossible,
-- however many parents press Confirm at the same moment. A row without an appointment is a slot
-- the office has blocked out.
CREATE TABLE taken_slots (
  day_id INT NOT NULL,
  teacher_id INT NOT NULL,
  start_min SMALLINT NOT NULL,
  appointment_id INT NULL,
  family_id INT NULL,
  PRIMARY KEY (day_id, teacher_id, start_min),
  -- A family cannot be with two teachers at once, across brothers and sisters too.
  UNIQUE KEY uq_family_time (day_id, start_min, family_id),
  FOREIGN KEY (day_id) REFERENCES days (id) ON DELETE CASCADE,
  FOREIGN KEY (teacher_id) REFERENCES teachers (id) ON DELETE CASCADE,
  FOREIGN KEY (appointment_id) REFERENCES appointments (id) ON DELETE CASCADE
);
