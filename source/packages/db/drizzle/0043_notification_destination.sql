ALTER TABLE mail_recipients ADD COLUMN destination_generation bigint NOT NULL DEFAULT 0 CHECK (destination_generation >= 0);
--> statement-breakpoint
ALTER TABLE webhook_targets ADD COLUMN destination_generation bigint NOT NULL DEFAULT 0 CHECK (destination_generation >= 0);
--> statement-breakpoint
ALTER TABLE notification_deliveries
	ADD COLUMN destination_generation bigint NOT NULL DEFAULT 0 CHECK (destination_generation >= 0),
	DROP CONSTRAINT notification_deliveries_status_check,
	ADD CONSTRAINT notification_deliveries_status_check CHECK (
		status IN ('pending','delivering','delivered','failed','cancelled','held_pending','held_delivering','held_failed')
	);
--> statement-breakpoint
DROP INDEX notification_deliveries_target_unique;
--> statement-breakpoint
CREATE UNIQUE INDEX notification_deliveries_target_unique
	ON notification_deliveries (notification_id, channel, target_id, destination_generation);
--> statement-breakpoint
UPDATE notification_deliveries d
SET status = 'held_' || d.status, lease_owner = NULL
FROM notifications n
WHERE n.id = d.notification_id AND (
	d.status IN ('pending','delivering')
	OR (d.status = 'failed' AND n.type IN ('cert.renewal_due','cert.replacement_due')
		AND starts_with(n.dedupe_key, n.type || ':'))
);
