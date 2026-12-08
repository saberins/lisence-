CREATE INDEX IF NOT EXISTS device_scope_updated ON applications(scope, updated);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS device_primary ON applications(scope, json_extract(body, '$.data.recipientId'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS device_backup ON applications(scope, json_extract(body, '$.data.backupId'));
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS device_replacement ON applications(scope, owner, state, json_extract(body, '$.data.reference'));
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS device_members (
  scope TEXT NOT NULL,
  member_id TEXT NOT NULL,
  name TEXT NOT NULL,
  PRIMARY KEY(scope, member_id)
);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS device_shares (
  id TEXT PRIMARY KEY,
  scope TEXT NOT NULL,
  application_id TEXT NOT NULL REFERENCES applications(id),
  recipient_id TEXT NOT NULL,
  expires_ms INTEGER NOT NULL
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS device_share_recipient ON device_shares(scope, application_id, recipient_id, expires_ms);
--> statement-breakpoint
CREATE TABLE IF NOT EXISTS device_deliveries (
  id TEXT PRIMARY KEY,
  application_id TEXT NOT NULL REFERENCES applications(id),
  scope TEXT NOT NULL,
  event TEXT NOT NULL,
  recipient_id TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'queued',
  attempts INTEGER NOT NULL DEFAULT 0,
  next_ms INTEGER NOT NULL DEFAULT 0,
  first_ms INTEGER NOT NULL DEFAULT 0,
  message_id TEXT,
  last_error TEXT,
  UNIQUE(application_id, event, recipient_id)
);
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS device_delivery_due ON device_deliveries(scope, status, next_ms);
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS device_notice_on_submit AFTER INSERT ON applications
WHEN json_type(NEW.body, '$.submittedNotice') = 'object'
BEGIN
  INSERT INTO device_deliveries(id, application_id, scope, event, recipient_id)
  VALUES(json_extract(NEW.body, '$.submittedNotice.id'), NEW.id, NEW.scope, 'submitted',
    json_extract(NEW.body, '$.data.recipientId'));
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS device_notice_on_issue AFTER UPDATE ON applications
WHEN OLD.state = 'pending' AND NEW.state = 'issued' AND json_type(NEW.body, '$.issuedNotice') = 'object'
BEGIN
  INSERT INTO device_deliveries(id, application_id, scope, event, recipient_id)
  VALUES(json_extract(NEW.body, '$.issuedNotice.id'), NEW.id, NEW.scope, 'issued', NEW.owner);
END;
