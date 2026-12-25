-- Teachers who are not there on a consultation day, so parents cannot book them on it.
CREATE TABLE absences (
  day_id INTEGER NOT NULL REFERENCES days (id) ON DELETE CASCADE,
  teacher_id INTEGER NOT NULL REFERENCES teachers (id) ON DELETE CASCADE,
  PRIMARY KEY (day_id, teacher_id)
);
