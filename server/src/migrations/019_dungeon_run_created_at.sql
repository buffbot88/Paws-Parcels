-- When a dungeon entry was requested, so an unjoined run can be failed
-- instead of staying active forever. Existing rows take the migration time.

ALTER TABLE dungeon_runs ADD COLUMN created_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP;
