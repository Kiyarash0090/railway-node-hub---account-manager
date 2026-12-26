-- UI parity with the Railway version: account pinning (header switcher +
-- Accounts tab ordering). Old backups without `pinned` restore unpinned.
ALTER TABLE accounts ADD COLUMN pinned INTEGER NOT NULL DEFAULT 0;
