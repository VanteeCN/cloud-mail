CREATE TABLE IF NOT EXISTS mail_cleanup_rule (
    rule_id TEXT PRIMARY KEY NOT NULL,
    revision INTEGER NOT NULL DEFAULT 1,
    filters TEXT NOT NULL,
    interval_hours INTEGER NOT NULL CHECK (interval_hours IN (1, 6, 24)),
    enabled INTEGER NOT NULL DEFAULT 0 CHECK (enabled IN (0, 1)),
    next_run_at INTEGER,
    run_at INTEGER,
    before_id INTEGER,
    page_ids TEXT NOT NULL DEFAULT '[]',
    run_deleted INTEGER NOT NULL DEFAULT 0,
    last_run_at INTEGER,
    last_deleted INTEGER NOT NULL DEFAULT 0
);
