CREATE TRIGGER IF NOT EXISTS device_notice_on_submit_backup AFTER INSERT ON applications
WHEN json_type(NEW.body, '$.submittedNotice') = 'object'
  AND json_extract(NEW.body, '$.data.backupId') <> json_extract(NEW.body, '$.data.recipientId')
BEGIN
  INSERT INTO device_deliveries(id, application_id, scope, event, recipient_id)
  VALUES(COALESCE(json_extract(NEW.body, '$.submittedNotice.backupDeliveryId'), lower(hex(randomblob(16)))), NEW.id, NEW.scope, 'submitted',
    json_extract(NEW.body, '$.data.backupId'));
END;
--> statement-breakpoint
INSERT OR IGNORE INTO device_deliveries(id, application_id, scope, event, recipient_id)
SELECT lower(hex(randomblob(16))), id, scope, 'submitted', json_extract(body, '$.data.backupId')
FROM applications
WHERE state='pending'
  AND json_extract(body, '$.deletedAt') IS NULL
  AND json_type(body, '$.submittedNotice')='object'
  AND json_extract(body, '$.submittedNotice.notifyBackup') IS NOT 0
  AND json_extract(body, '$.data.backupId') <> json_extract(body, '$.data.recipientId');
