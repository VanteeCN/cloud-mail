-- Apply to an existing v3.4 database before publishing the Worker.
-- Check pragma_table_info('setting') first and skip ADD COLUMN statements for columns already present.
ALTER TABLE setting ADD COLUMN login_verify INTEGER NOT NULL DEFAULT 1;
ALTER TABLE setting ADD COLUMN login_verify_count INTEGER NOT NULL DEFAULT 1;
ALTER TABLE setting ADD COLUMN rule_user_email TEXT;
CREATE INDEX IF NOT EXISTS idx_email_user_create_time ON email(user_id, create_time);
