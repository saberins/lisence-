DROP TRIGGER IF EXISTS device_notice_on_submit_backup;
--> statement-breakpoint
CREATE TRIGGER device_notice_on_submit_backup AFTER INSERT ON applications
WHEN json_extract(NEW.body, '$.submittedNotice.notifyBackup') = 1
  AND json_extract(NEW.body, '$.data.backupId') <> json_extract(NEW.body, '$.data.recipientId')
BEGIN
  INSERT INTO device_deliveries(id, application_id, scope, event, recipient_id)
  VALUES(json_extract(NEW.body, '$.submittedNotice.backupDeliveryId'), NEW.id, NEW.scope, 'submitted',
    json_extract(NEW.body, '$.data.backupId'));
END;
