ALTER TABLE mail_cleanup_rule ADD COLUMN scan_from TEXT;
--> statement-breakpoint
ALTER TABLE mail_cleanup_rule ADD COLUMN next_scan_from TEXT;
--> statement-breakpoint
ALTER TABLE mail_cleanup_rule ADD COLUMN snapshot_before_id INTEGER;
--> statement-breakpoint
ALTER TABLE mail_cleanup_rule ADD COLUMN page_time TEXT;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mail_cleanup_due ON mail_cleanup_rule(next_run_at) WHERE enabled = 1;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_mail_cleanup_window ON mail_cleanup_rule(next_scan_from) WHERE next_scan_from IS NOT NULL;
--> statement-breakpoint
CREATE INDEX IF NOT EXISTS idx_attachments_key ON attachments(key);
--> statement-breakpoint
-- Windows never advance past the current UTC hour. Normal arrivals need no D1 lookup.
CREATE TRIGGER IF NOT EXISTS mail_cleanup_insert AFTER INSERT ON email
WHEN NEW.create_time < strftime('%Y-%m-%d %H:00:00', 'now') BEGIN
    UPDATE mail_cleanup_rule SET scan_from = min(scan_from, NEW.create_time), next_scan_from = NEW.create_time
    WHERE next_scan_from > NEW.create_time;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS mail_cleanup_change
AFTER UPDATE OF subject, name, send_email, to_email, create_time, user_id, status ON email
WHEN NEW.create_time < strftime('%Y-%m-%d %H:00:00', 'now')
  AND (OLD.subject IS NOT NEW.subject OR OLD.name IS NOT NEW.name
  OR OLD.send_email IS NOT NEW.send_email OR OLD.to_email IS NOT NEW.to_email
  OR OLD.create_time IS NOT NEW.create_time OR OLD.user_id IS NOT NEW.user_id
  OR (OLD.status = 6 AND NEW.status <> 6))
BEGIN
    UPDATE mail_cleanup_rule SET scan_from = min(scan_from, NEW.create_time), next_scan_from = NEW.create_time
    WHERE next_scan_from > NEW.create_time;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS mail_cleanup_rule_edit AFTER UPDATE OF revision ON mail_cleanup_rule
WHEN OLD.revision <> NEW.revision BEGIN
    UPDATE mail_cleanup_rule SET scan_from = NULL, next_scan_from = NULL, snapshot_before_id = NULL, page_time = NULL
    WHERE rule_id = NEW.rule_id;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS mail_cleanup_exclusions AFTER UPDATE OF auto_clean_exclude ON setting
WHEN OLD.auto_clean_exclude IS NOT NEW.auto_clean_exclude BEGIN
    UPDATE mail_cleanup_rule SET scan_from = NULL, next_scan_from = NULL WHERE next_scan_from IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS mail_cleanup_owner_rename AFTER UPDATE OF email ON user
WHEN OLD.email IS NOT NEW.email AND EXISTS (SELECT 1 FROM setting WHERE auto_clean_exclude <> '') BEGIN
    UPDATE mail_cleanup_rule SET scan_from = NULL, next_scan_from = NULL WHERE next_scan_from IS NOT NULL;
END;
--> statement-breakpoint
CREATE TRIGGER IF NOT EXISTS mail_cleanup_owner_remove AFTER DELETE ON user
WHEN EXISTS (SELECT 1 FROM setting WHERE auto_clean_exclude <> '') BEGIN
    UPDATE mail_cleanup_rule SET scan_from = NULL, next_scan_from = NULL WHERE next_scan_from IS NOT NULL;
END;
