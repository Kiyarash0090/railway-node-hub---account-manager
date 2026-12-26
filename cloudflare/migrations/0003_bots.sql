-- Phase 4: Telegram/Bale bots + budget monitor.
-- bot_sessions        per-chat bot UI state (selected account, view
--                     context, pending text flow, list refs). Callback
--                     data carries only a short index into refs, never ids.
-- notification_queue  monitor alerts waiting to be sent via an enabled
--                     CF bot; drained a few per cron run (subrequest cap).
-- monitor_state       dedup/cooldown/snapshot bookkeeping for the budget
--                     monitor (credit episodes, service transitions).
-- alerts.dedup_key    monitor alerts carry a dedup key so the same
--                     episode is recorded once; resolved_at marks recovery.

CREATE TABLE IF NOT EXISTS bot_sessions (
  platform TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  state TEXT NOT NULL DEFAULT '{}',
  updated_at TEXT NOT NULL,
  PRIMARY KEY (platform, chat_id)
);

CREATE TABLE IF NOT EXISTS notification_queue (
  id TEXT PRIMARY KEY,
  platform TEXT NOT NULL,
  chat_id TEXT NOT NULL,
  text TEXT NOT NULL,
  created_at INTEGER NOT NULL,
  attempts INTEGER NOT NULL DEFAULT 0,
  next_at INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_notif_due ON notification_queue (next_at, created_at);

CREATE TABLE IF NOT EXISTS monitor_state (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

ALTER TABLE alerts ADD COLUMN dedup_key TEXT NOT NULL DEFAULT '';
ALTER TABLE alerts ADD COLUMN resolved_at TEXT;
CREATE INDEX IF NOT EXISTS idx_alerts_dedup ON alerts (dedup_key, resolved_at);
