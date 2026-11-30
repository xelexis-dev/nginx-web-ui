CREATE TABLE backup_keys (
    id uuid PRIMARY KEY,
    sealed_key text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    is_current boolean NOT NULL,
    shown_at timestamptz,
    saved_at timestamptz,
    CHECK (saved_at IS NULL OR shown_at IS NOT NULL)
);
CREATE UNIQUE INDEX backup_keys_current_idx ON backup_keys (is_current) WHERE is_current;
--> statement-breakpoint
CREATE TABLE backup_catalog (
    id uuid PRIMARY KEY,
    file_name text UNIQUE,
    kind text NOT NULL CHECK (kind IN ('scheduled', 'manual', 'cli')),
    key_id uuid,
    size_bytes bigint CHECK (size_bytes >= 0),
    created_at timestamptz NOT NULL,
    verified_at timestamptz,
    result text NOT NULL,
    historical boolean NOT NULL DEFAULT false,
    label text CHECK (char_length(label) <= 80 AND label !~ '[[:cntrl:]]')
);
--> statement-breakpoint
CREATE TABLE backup_requests (
    id uuid PRIMARY KEY,
    kind text NOT NULL CHECK (kind IN ('create', 'delete', 'key_rotate', 'key_retire')),
    actor_id text,
    argument text CHECK (char_length(argument) <= 128 AND argument !~ '[[:cntrl:]]'),
    created_at timestamptz NOT NULL DEFAULT now(),
    started_at timestamptz,
    finished_at timestamptz,
    result text,
    archive_id uuid
);
CREATE INDEX backup_requests_pending_idx ON backup_requests (created_at, id) WHERE finished_at IS NULL;
--> statement-breakpoint
CREATE TABLE backup_settings (
    singleton boolean PRIMARY KEY DEFAULT true CHECK (singleton),
    enabled boolean NOT NULL DEFAULT false,
    local_time time NOT NULL DEFAULT '03:00',
    keep_scheduled integer NOT NULL DEFAULT 7 CHECK (keep_scheduled BETWEEN 3 AND 90),
    enabled_at timestamptz,
    scheduled_day date,
    scheduled_failures integer NOT NULL DEFAULT 0 CHECK (scheduled_failures BETWEEN 0 AND 3),
    retry_at timestamptz,
    last_success_at timestamptz,
    last_result text,
    last_notice_at timestamptz
);
INSERT INTO backup_settings DEFAULT VALUES;
--> statement-breakpoint
UPDATE mail_recipients
SET events = events || '["system.backup_failed"]'::jsonb
WHERE jsonb_typeof(events) = 'array'
  AND events ?& ARRAY['system.db_upgrade_backup_kept', 'system.db_upgrade_activation_failed']
  AND NOT events ? 'system.backup_failed';
--> statement-breakpoint
UPDATE webhook_targets
SET events = events || '["system.backup_failed"]'::jsonb
WHERE jsonb_typeof(events) = 'array'
  AND events ?& ARRAY['system.db_upgrade_backup_kept', 'system.db_upgrade_activation_failed']
  AND NOT events ? 'system.backup_failed';
