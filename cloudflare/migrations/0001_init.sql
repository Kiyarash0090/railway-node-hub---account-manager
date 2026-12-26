-- Phase 1 schema. Designed so Phases 2-5 (sync cache, bots, monitor,
-- source upload) fit without rework.
-- Secrets never live here in plaintext: account tokens are AES-GCM
-- ciphertext, the telegram/bale config blob is stored encrypted, and the
-- admin password is a PBKDF2 hash. Encryption/session keys are Worker
-- secret bindings, not D1 rows.

CREATE TABLE IF NOT EXISTS settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS accounts (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  email TEXT NOT NULL DEFAULT '',
  token_enc TEXT NOT NULL DEFAULT '',
  workspace_id TEXT NOT NULL DEFAULT '',
  color TEXT NOT NULL DEFAULT '#6b8e23',
  plan TEXT NOT NULL DEFAULT 'Free',
  currency TEXT NOT NULL DEFAULT '$',
  credit_limit REAL NOT NULL DEFAULT 0,
  credit_used REAL NOT NULL DEFAULT 0,
  credit_remaining REAL NOT NULL DEFAULT 0,
  hourly_burn_rate REAL NOT NULL DEFAULT 0,
  status TEXT NOT NULL DEFAULT 'active',
  is_real_verified INTEGER NOT NULL DEFAULT 0,
  is_trialing INTEGER NOT NULL DEFAULT 0,
  trial_days_remaining INTEGER,
  credit_expires_days INTEGER,
  billing_period_end TEXT,
  project_limit INTEGER,
  service_limit INTEGER,
  preferred_region TEXT NOT NULL DEFAULT '',
  tags TEXT NOT NULL DEFAULT '[]',
  project_count INTEGER NOT NULL DEFAULT 0,
  service_count INTEGER NOT NULL DEFAULT 0,
  last_checked TEXT,
  sort_order INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  timestamp TEXT NOT NULL,
  title TEXT NOT NULL DEFAULT '',
  message TEXT NOT NULL DEFAULT '',
  severity TEXT NOT NULL DEFAULT 'info',
  account_id TEXT NOT NULL DEFAULT '',
  account_name TEXT NOT NULL DEFAULT ''
);
CREATE INDEX IF NOT EXISTS idx_alerts_ts ON alerts (timestamp DESC);

-- Phase 2 sync cache: last synced projects/services payload per account.
-- Phase 1 already uses it to round-trip `projects` from backup files
-- without bloating /api/state.
CREATE TABLE IF NOT EXISTS sync_cache (
  account_id TEXT PRIMARY KEY,
  payload TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS login_attempts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ip TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  success INTEGER NOT NULL DEFAULT 0,
  attempted_at INTEGER NOT NULL
);
CREATE INDEX IF NOT EXISTS idx_login_attempts ON login_attempts (ip, attempted_at);
