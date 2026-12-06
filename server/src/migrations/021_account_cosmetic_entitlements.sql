-- Account-wide cosmetic ownership with per-character loadout.
-- Paid ACoin spend stays Hub-owned; hub_txn_id is reserved for a future debit API.

CREATE TABLE account_cosmetic_entitlements (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  cosmetic_key TEXT NOT NULL,
  source TEXT NOT NULL CHECK (source IN ('admin', 'free', 'dev', 'hub_purchase')),
  hub_txn_id TEXT,
  idempotency_key TEXT,
  granted_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  revoked_at TEXT,
  UNIQUE (account_id, cosmetic_key)
);

CREATE UNIQUE INDEX idx_account_cosmetic_idempotency
  ON account_cosmetic_entitlements(account_id, idempotency_key)
  WHERE idempotency_key IS NOT NULL;

CREATE INDEX idx_account_cosmetic_active
  ON account_cosmetic_entitlements(account_id)
  WHERE revoked_at IS NULL;

CREATE TABLE character_cosmetic_loadout (
  character_id INTEGER NOT NULL REFERENCES characters(id) ON DELETE CASCADE,
  slot TEXT NOT NULL,
  cosmetic_key TEXT NOT NULL,
  updated_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP,
  PRIMARY KEY (character_id, slot)
);

CREATE INDEX idx_character_cosmetic_key
  ON character_cosmetic_loadout(cosmetic_key);
