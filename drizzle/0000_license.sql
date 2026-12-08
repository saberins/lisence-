CREATE TABLE IF NOT EXISTS applications (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  owner TEXT NOT NULL,
  state TEXT NOT NULL,
  expires TEXT,
  remind_on TEXT,
  updated TEXT NOT NULL,
  rev INTEGER NOT NULL DEFAULT 1,
  body TEXT NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS application_owner ON applications(scope, owner, updated);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS application_due ON applications(scope, state, remind_on);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS reminders (
  application_id TEXT NOT NULL REFERENCES applications(id),
  expires TEXT NOT NULL,
  status TEXT NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  first_attempt INTEGER NOT NULL DEFAULT 0,
  next_attempt INTEGER NOT NULL DEFAULT 0,
  updated TEXT NOT NULL,
  delivery_id TEXT,
  PRIMARY KEY(application_id, expires)
);
