-- Slice B2 (design/phase6-plan.md §3.6): authored monster abilities.
-- Existing rows keep '[]', so no monster gains an ability by this migration;
-- the Great Boar's two abilities arrive through the monsters.json sync.

ALTER TABLE monster_definitions ADD COLUMN abilities TEXT NOT NULL DEFAULT '[]';
