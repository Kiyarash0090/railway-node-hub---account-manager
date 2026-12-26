-- Phase 2: sync engine state on accounts.
-- last_sync_at      last SUCCESSFUL sync (freshness label / rotation order)
-- last_sync_error   last failure message (Persian, short) (empty when healthy)
-- sync_fail_count   consecutive failures (backoff exponent)
-- next_sync_at      epoch ms; cron skips the account until then (backoff)
-- sync_lease_until  epoch ms; overlap guard between cron and manual sync
-- online_count      services with status=healthy at last sync
ALTER TABLE accounts ADD COLUMN last_sync_at TEXT;
ALTER TABLE accounts ADD COLUMN last_sync_error TEXT NOT NULL DEFAULT '';
ALTER TABLE accounts ADD COLUMN sync_fail_count INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN next_sync_at INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN sync_lease_until INTEGER NOT NULL DEFAULT 0;
ALTER TABLE accounts ADD COLUMN online_count INTEGER NOT NULL DEFAULT 0;
CREATE INDEX IF NOT EXISTS idx_accounts_sync ON accounts (next_sync_at, last_sync_at);
