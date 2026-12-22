CREATE TABLE settings (
  id TINYINT PRIMARY KEY,
  title VARCHAR(80) NOT NULL,
  booking_open TINYINT(1) NOT NULL,
  -- How many 10-minute slots a parent gets when one teacher covers both subjects (1 or 2).
  combined_slots TINYINT NOT NULL
);
INSERT INTO settings VALUES (1, 'Parent Consultations', 1, 2);

CREATE TABLE teachers (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(80) NOT NULL UNIQUE,
  room VARCHAR(60) NOT NULL DEFAULT ''
);

-- A class is one subject group with one teacher. Every child is in one class for each subject.
CREATE TABLE classes (
  id INT AUTO_INCREMENT PRIMARY KEY,
  name VARCHAR(60) NOT NULL,
  subject ENUM('is', 'i2a') NOT NULL,
  teacher_id INT NOT NULL,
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

CREATE TABLE bookings (
  id INT AUTO_INCREMENT PRIMARY KEY,
  -- Secret in the parent's own link; lets them see or cancel this booking only.
  token CHAR(36) NOT NULL UNIQUE,
  child_name VARCHAR(80) NOT NULL,
  is_class_id INT NOT NULL,
  i2a_class_id INT NOT NULL,
  parent_name VARCHAR(80) NOT NULL,
  phone VARCHAR(30) NOT NULL,
  email VARCHAR(120) NOT NULL,
  notes VARCHAR(500) NOT NULL,
  created_at DATETIME NOT NULL DEFAULT CURRENT_TIMESTAMP,
  UNIQUE KEY uq_child (child_name, is_class_id, i2a_class_id),
  FOREIGN KEY (is_class_id) REFERENCES classes (id),
  FOREIGN KEY (i2a_class_id) REFERENCES classes (id)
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
  parent_key VARCHAR(20) NULL,
  PRIMARY KEY (day_id, teacher_id, start_min),
  -- The same parent cannot be with two teachers at once, across brothers and sisters too.
  UNIQUE KEY uq_parent_time (day_id, start_min, parent_key),
  FOREIGN KEY (day_id) REFERENCES days (id) ON DELETE CASCADE,
  FOREIGN KEY (teacher_id) REFERENCES teachers (id) ON DELETE CASCADE,
  FOREIGN KEY (appointment_id) REFERENCES appointments (id) ON DELETE CASCADE
);
