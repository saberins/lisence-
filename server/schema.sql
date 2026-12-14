CREATE TABLE IF NOT EXISTS license_requests (
  id uuid PRIMARY KEY,
  applicant text NOT NULL,
  email varchar(100),
  device varchar(100) NOT NULL,
  processor varchar(100) NOT NULL,
  serial varchar(100) NOT NULL,
  uuid varchar(100) NOT NULL,
  code text NOT NULL,
  primary_approver text NOT NULL,
  products text[] NOT NULL DEFAULT '{}',
  term_type text CHECK (term_type IN ('fixed', 'hundred_years')),
  start_date date NOT NULL,
  start_time time NOT NULL,
  days integer,
  expiry_date date,
  note varchar(500) NOT NULL DEFAULT '',
  status text NOT NULL DEFAULT 'pending',
  replaces uuid REFERENCES license_requests (id),
  created_at timestamptz NOT NULL DEFAULT now(),
  approved_by text,
  issued_at timestamptz,
  file_content bytea,
  CHECK ((days IS NULL AND expiry_date IS NULL) OR (days IS NOT NULL AND days > 0 AND expiry_date IS NOT NULL AND expiry_date = start_date + (days - 1)))
);

ALTER TABLE license_requests
  ALTER COLUMN email DROP NOT NULL,
  DROP CONSTRAINT IF EXISTS license_requests_products_check,
  ALTER COLUMN products SET DEFAULT '{}',
  ADD COLUMN IF NOT EXISTS term_type text CHECK (term_type IN ('fixed', 'hundred_years')),
  ADD COLUMN IF NOT EXISTS assigned_backup_approver text CHECK (assigned_backup_approver <> primary_approver),
  ADD COLUMN IF NOT EXISTS assigned_backup_approvers text[] CHECK (
    array_position(assigned_backup_approvers, primary_approver) IS NULL AND
    array_position(assigned_backup_approvers, NULL) IS NULL
  );

UPDATE license_requests
  SET assigned_backup_approvers = array_remove(ARRAY[assigned_backup_approver], NULL)
  WHERE assigned_backup_approvers IS NULL;

ALTER TABLE license_requests
  ALTER COLUMN assigned_backup_approvers SET DEFAULT '{}',
  ALTER COLUMN assigned_backup_approvers SET NOT NULL;

CREATE TABLE IF NOT EXISTS license_backup_settings (
  primary_approver text PRIMARY KEY,
  backup_approver text CHECK (backup_approver <> primary_approver)
);

ALTER TABLE license_backup_settings
  ADD COLUMN IF NOT EXISTS applies_to_new_requests boolean NOT NULL DEFAULT false,
  ADD COLUMN IF NOT EXISTS backup_approvers text[] CHECK (
    array_position(backup_approvers, primary_approver) IS NULL AND
    array_position(backup_approvers, NULL) IS NULL
  );

UPDATE license_backup_settings
  SET backup_approvers = array_remove(ARRAY[backup_approver], NULL)
  WHERE backup_approvers IS NULL;

ALTER TABLE license_backup_settings
  ALTER COLUMN backup_approvers SET DEFAULT '{}',
  ALTER COLUMN backup_approvers SET NOT NULL;

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'license_requests'::regclass
      AND conname = 'license_requests_outcome_v2_check') THEN
    ALTER TABLE license_requests
      ADD COLUMN IF NOT EXISTS rejected_by text,
      ADD COLUMN IF NOT EXISTS rejected_at timestamptz,
      ADD COLUMN IF NOT EXISTS rejection_reason varchar(500),
      DROP CONSTRAINT IF EXISTS license_requests_status_check,
      DROP CONSTRAINT IF EXISTS license_requests_check2,
      ADD CONSTRAINT license_requests_outcome_v2_check CHECK (
        (status = 'pending' AND approved_by IS NULL AND issued_at IS NULL AND file_content IS NULL
          AND rejected_by IS NULL AND rejected_at IS NULL AND rejection_reason IS NULL)
        OR (status = 'issued' AND approved_by IS NOT NULL AND issued_at IS NOT NULL AND file_content IS NOT NULL
          AND rejected_by IS NULL AND rejected_at IS NULL AND rejection_reason IS NULL)
        OR (status = 'rejected' AND approved_by IS NULL AND issued_at IS NULL AND file_content IS NULL
          AND rejected_by IS NOT NULL AND rejected_at IS NOT NULL
          AND rejection_reason IS NOT NULL AND btrim(rejection_reason) <> '')
      );
  END IF;
END;
$migration$;

CREATE INDEX IF NOT EXISTS license_requests_replaces_idx ON license_requests (replaces);

CREATE TABLE IF NOT EXISTS license_test_sessions (
  token_hash bytea PRIMARY KEY,
  account text NOT NULL,
  expires_at timestamptz NOT NULL
);

CREATE INDEX IF NOT EXISTS license_test_sessions_expiry_idx ON license_test_sessions (expires_at);

CREATE TABLE IF NOT EXISTS license_notifications (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  request_id uuid NOT NULL REFERENCES license_requests (id),
  recipient text NOT NULL,
  kind text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  read_at timestamptz,
  UNIQUE (request_id, recipient, kind)
);

DO $migration$
BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conrelid = 'license_notifications'::regclass
      AND conname = 'license_notifications_kind_v2_check') THEN
    ALTER TABLE license_notifications
      DROP CONSTRAINT IF EXISTS license_notifications_kind_check,
      ADD CONSTRAINT license_notifications_kind_v2_check
        CHECK (kind IN ('review_requested', 'issued', 'rejected', 'expiring'));
  END IF;
END;
$migration$;

CREATE INDEX IF NOT EXISTS license_notifications_recipient_idx ON license_notifications (recipient, created_at DESC);
