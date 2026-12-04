-- Game-session revocation. Logout inserts the JWT jti; verification rejects
-- it until the token would have expired on its own.

CREATE TABLE revoked_sessions (
  jti TEXT PRIMARY KEY,
  account_id INTEGER NOT NULL REFERENCES accounts(id) ON DELETE CASCADE,
  expires_at TEXT NOT NULL,
  revoked_at TEXT NOT NULL DEFAULT CURRENT_TIMESTAMP
);

CREATE INDEX idx_revoked_sessions_expires ON revoked_sessions(expires_at);
