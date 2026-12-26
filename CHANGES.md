# Railway Node Hub — Active account card brighter

- The selected account's card in the Accounts tab is now brighter
  overall (lighter olive-tinted surface), on top of the olive ring
  and «اکانت فعال» badge.

---

# Railway Node Hub — Active account marked in Accounts tab

- The currently selected account's card in the Accounts tab is now
  clearly marked: an olive ring/glow around the card plus an
  «اکانت فعال» badge in the card header. It follows selection changes
  immediately; card ordering and actions are unchanged.

---

# Railway Node Hub — Account sync button, volumes in add-volume, live deploy logs

- «همگام‌سازی پروژه‌ها از ریلیوی» in account detail syncs only that
  account, separately from other accounts (trailing run if one is
  already in flight instead of sharing its older result), and is
  pressable once every 5 seconds with a countdown; the global sync
  spinner no longer locks it.
- The project-header «Volumeها» button is gone; project volumes
  (list, live status, refresh, two-step delete) now live inside the
  service's add-Volume modal, next to creating a disk. Creating a
  volume keeps the modal open and refreshes the list.
- The deploy/runtime logs modal refreshes every 5 seconds while open
  and visible, re-resolving the service each tick so a new deployment
  is picked up; silent refreshes keep current lines and scroll
  position (auto-scroll only when already at the bottom).
- Deploy error logs no longer go stale across deployments: the live
  poll resets build log/stage stamps/finish time when the deployment
  id (or attempt) changes and fetches the new deployment's build log
  on failure; the card's fetched build log is keyed by deployment id
  and a stored log from a previous deployment is never shown for the
  new one.
- Server: a client aborting a request mid-body (`request aborted`
  from raw-body, e.g. refresh during redeploy) is closed quietly with
  no stack trace; malformed/oversize JSON bodies get plain JSON
  400/413, and socket clientErrors close without a stack dump.

---

# Railway Node Hub — Resource usage hidden by default

- The «مصرف منابع» section in account detail now starts hidden on
  every entry (and every account switch), collapsed to its header
  row with a «نمایش» button; «مخفی کردن» collapses it again. The
  choice is deliberately not persisted.
- While hidden, no telemetry is fetched at all: the account-open
  immediate fetch, the 60s poll, the section effect and the manual
  refresh button all funnel through `refreshAccountMetrics`, which
  returns immediately while hidden. Showing the section fetches
  right away and resumes the poll.
- The detail ⋯ «مصرف منابع» item unhides the section and scrolls
  to it for that visit.

---

# Railway Node Hub — Telegram backup without the bot enabled

- Sending a backup to Telegram (and restoring from it) is a one-shot
  API call using only the saved token + chat id: the bot toggles
  (polling / Telegram / Bale) do not gate it, and sending does not
  enable or start the bot. The backup section now says so explicitly;
  the buttons were already enabled on saved config alone.
- Fixed the backup endpoint reporting success when every send failed
  and wiping the recorded last-backup file id in that case (which
  broke restore); a failed send now returns the Persian error and
  leaves the last-backup record untouched.

---

# Railway Node Hub — Service actions in attached bottom docks

- Six service actions moved out of the card frame into two glass pill
  docks hanging from the card's bottom edge: bottom-left redeploy +
  update-from-source + logs, bottom-right volume + env vars +
  build/run settings (Persian tooltips, same dialogs/flows). The card
  wrapper reserves bottom margin so the docks never overlap the next
  card, and hover lift moves card and docks together.
- Restart + stop/wake stay beside the status at the top, the domains
  icon stays beside the domain line, and delete stays alone in the
  bottom corner inside the card with its two-step confirmation.

---

# Railway Node Hub — Trial→Free convert on the account card

- Trial accounts now show a «تبدیل به Free» chip on the accounts-list
  card itself, next to the plan pill — same two-step confirmation and
  the same convert logic as the detail menu (shared
  `convertAccountToFree`); a failure (e.g. already admin of another
  Free workspace) is shown inline on the card instead of only an alert.
- The card ⋯ menu is gone entirely (convert was its last item), along
  with the now-dead `variant="card"` sheet code. The ⋯ menu inside
  account detail is unchanged, convert included.

---

# Railway Node Hub — Service actions spread over the card

- The ten service actions are no longer one icon row at the bottom of
  the service card; they are grouped by meaning next to the content
  they belong to: restart + stop/wake beside the status in the card
  header (primary action olive), logs + redeploy + update-from-source
  on the Railway deployment-status line, build/run settings + env vars
  + volume in the title corner, the domains icon beside the domain
  line («بدون دامنه» shown when there is none), and delete alone in
  the bottom corner with the same two-step confirmation. Same
  dialogs, flows, confirmations and Persian tooltips as before; no
  ⋯ menu. Account cards and the account-detail ⋯ menu are unchanged.

---

# Railway Node Hub — Region on account card + service actions as icons

- Accounts-tab cards now show a default-region chip (globe icon + current
  region label, or «انتخاب ریجن» when unset) in the service-count row;
  clicking it opens the same region picker dialog and saves through the
  same logic as the detail menu (shared `changeAccountRegion`).
- «تغییر ریجن پیش‌فرض» was removed from the card ⋯ menu, which now only
  holds «تبدیل به Free» — so non-Trial cards have no ⋯ button at all.
  The ⋯ menu inside account detail is unchanged (region still there).
- Service cards: the ⋯ menu is gone. All ten actions are now an icon row
  on the card (logs, env vars, domains, build/run settings, volume,
  restart, redeploy, update-from-source, stop — or wake/start when
  sleeping/stopped — and delete), each with a Persian tooltip/aria-label
  and the same dialog/flow and confirmations as before (delete stays
  two-step with an inline «تأیید حذف قطعی از ریلوی؟» prompt). The old
  primary text button (ری‌استارت/بیدار کن) and the desktop لاگ/متغیرها
  text buttons were replaced by this row; the primary action's icon is
  highlighted olive instead.

---

# Railway Node Hub — Account actions on the card

- Accounts-tab cards now carry the frequent actions as icons on the card
  itself: pencil next to the name (inline rename, hub + Railway workspace
  as before), pin toggle (filled olive when pinned), masked token line
  with a copy icon («کپی شد» feedback, full token never shown), a
  «+ تگ» button in the tag row (also when the account has no tags,
  opens the existing tags dialog), and a trash icon with an inline
  two-step delete confirmation.
- The card ⋯ menu is slim now: only «تبدیل به Free» (Trial accounts)
  and «تغییر ریجن پیش‌فرض» remain; «مصرف منابع» was removed from the
  card menu (resource usage stays inside the account page).
- The ⋯ menu inside account detail is unchanged (full menu incl.
  rename, copy token, tags, pin, resource usage, delete) via a
  `variant` prop on the shared sheet (`detail` default, `card` slim).
- Card click still opens the account; icon/dialog interactions do not
  navigate (portal dialog events no longer bubble into card open).

---

# Railway Node Hub — Account pinning

- Accounts can be pinned («سنجاق کردن» / «برداشتن سنجاق» in the card ⋯
  menu — also in account detail, same sheet — or the pin button on each
  header-dropdown row; pinning from the header neither switches account
  nor closes the menu). Pinned cards/rows show an olive pin indicator.
- Header switcher order: selected account first, then pinned by
  remaining credit (desc), then tagged by credit (desc), then untagged
  by credit (desc); stable tie-breaks, ordering applies within search
  results. Accounts tab: pinned accounts first, chosen sort applies
  within the pinned and unpinned groups. Home and sync order unchanged.
- `pinned` is stored on the account in state like tags: survives sync
  and backup/restore; old backups without it mean unpinned. No pin limit.

---

# Railway Node Hub — Telegram backup actions restored in backup section

- «ارسال پشتیبان به تلگرام» and «بازیابی از آخرین پشتیبان تلگرام»
  (with the last-backup timestamp/file name and the two-step restore
  confirmation) are back — inside the standalone «پشتیبان‌گیری و
  بازیابی» section only. Bot settings («ربات تلگرام و بله») stay
  backup-free; the modals are not re-merged. Telegram only, no Bale
  backup actions. When no Telegram token/chat ID is saved, both
  actions are disabled with a hint pointing to bot settings. File
  download/restore unchanged; existing server endpoints reused.

---

# Railway Node Hub — Settings backup/bot separation

- The two Settings rows no longer open the same combined modal.
  «ربات تلگرام و بله» shows only bot settings (tokens, chat IDs,
  toggles, monitor) with no backup section; «پشتیبان‌گیری و بازیابی»
  shows only standalone file backup (download database JSON, restore
  from a JSON file).
- Telegram/Bale backup actions were removed from Settings entirely:
  no «ارسال پشتیبان به تلگرام» and no restore-from-Telegram in the
  panel. Bot-side backup/restore commands inside the Telegram/Bale
  bots themselves are unchanged, and the server endpoints they call
  (`/api/telegram/backup`, `/api/telegram/restore`) remain.

---

# Railway Node Hub — Header account switcher ordering

- The header account dropdown now lists: the selected account first,
  then tagged accounts by remaining credit (highest first), then
  untagged accounts by remaining credit (highest first). Ties keep
  their previous order. Ordering applies within search results too
  (a selected account that doesn't match the search isn't forced in).
  Accounts tab, Home, and sync order are unchanged.

---

# Railway Node Hub — Bots always on, data refresh sleeps when idle

- Telegram/Bale bots, when enabled in the panel, poll **always** —
  including at boot and with nobody in the app — so they stay
  responsive. Settings toggles and restart-on-config-change work as
  before; presence never gates polling.
- Only periodic data refreshing sleeps: the budget monitor's account
  sync runs while a client is present in the app (heartbeat every 30s
  while open and visible, `POST /api/presence`; any authenticated
  browser API request also counts) and stops after **5 minutes**
  without presence (tunable via `HUB_IDLE_SUSPEND_SECONDS`), resuming
  automatically when presence returns. At boot the monitor waits for
  first presence. Dashboard sync was already client-driven and stops
  when the app closes. Internal bot loopback calls, health/auth
  routes, and bot commands never count as presence — a bot command's
  own on-demand fetches work, but it does not resume the monitor.
- Consequence: always-on polling emits outbound traffic forever, so
  Railway Serverless will **not** sleep this service and compute cost
  continues; what stops while idle is the monitor's sync call volume.
  `/api/telegram/bot-status` reports `suspended` (data refresh
  asleep), `botRunning`, `monitorRunning`, `lastPresenceAt`,
  `graceSeconds`.
---

# Railway Node Hub — Resource-usage data: fast + CPU/network fixed

- **Immediate fetch:** telemetry for the account on screen is fetched as
  soon as the account/section opens (selected service first, the rest in
  parallel, pool of 6) instead of waiting for the 60s background poll.
  Previously only the first 6 healthy services were ever polled, so a
  selected service beyond those never received data. Skeleton shows
  instantly; per-metric empty/error states are honest; manual refresh
  button added. Client cache 45s (15s for the selected service) +
  server cache 45s per service/window; metrics calls now go through the
  global 16-call upstream pool with a 15s timeout (they bypassed it with
  no timeout before).
- **CPU was rounded away:** CPU % is usage/limit in vCPU (e.g. 0.11/8 =
  1.38%, idle services ~0.25%); rounding to whole percent zeroed it, and
  the chart was scaled to 100% / RAM to the full plan limit, so only RAM
  was visible. Now two-decimal CPU and charts scale to the data peak.
- **Series join fixed:** each measurement has its own timestamps; joining
  by exact timestamp dropped CPU at memory timestamps. Forward-fill now.
- **Network chart:** the old requests chart was hardcoded 0. It now shows
  real network rate (KB/s) derived from the cumulative NETWORK_RX/TX_GB
  counters.

---

# Railway Node Hub — Parallel refresh, add-account popup, in-account resources

- **Add account is a popup:** «افزودن اکانت» (accounts tab, header menu,
  home) opens a glass modal/bottom-sheet with the same token form instead
  of expanding an inline collapsible panel.
- **Resource usage only inside the account:** the standalone «مصرف منابع»
  section/tab and its Settings/header entries are removed; CPU/RAM/
  requests charts, node allocation and the comparison table now live in
  the account page, scoped to that account's services. The account ⋯
  «مصرف منابع» item lands on that section.

## Parallel account refresh (active account first)

Account refresh no longer trickles one-by-one across the 20s window.
Each cycle (and manual header refresh) refreshes accounts in parallel
batches of 8, the account currently on screen first; switching accounts
refreshes the new one immediately. The header refresh button shows
done/total progress during a manual sweep.

- Same 20s cadence and same total upstream calls per minute — only the
  burst shape changes.
- Server-side, one global pool caps in-flight Railway calls at 16 across
  ALL accounts (previously each account had its own ≤6 pool, so parallel
  accounts could already reach ~30 concurrent calls); per-account cap
  stays 6, and the active account's calls jump the global queue.
- Per-account single-flight and error isolation unchanged: one failing
  account never blocks the others.

---

# Railway Node Hub — Liquid Glass redesign

UI restructured from four tabs (داشبورد / نودها / مصرف منابع / اکانت‌ها) into
three sections — خانه / اکانت‌ها / تنظیمات — in an iOS glass style. No
capability removed; backend, sync cadence and auth untouched.

- **Shell:** animated aurora background (one blurred layer), glass sidebar on
  desktop (nav badges + total-credit card), sticky glass topbar (account
  switcher, global search, sync, deploy), floating capsule nav with a sliding
  spring pill on mobile. Old tab ids in localStorage map onto the new
  sections.
- **خانه:** total-credit hero with count-up, stat tiles, «نیازمند توجه»
  alerts (low/depleted credit, crashed/sleeping services) each with one
  action, lowest-credit accounts, recent in-app alerts.
- **اکانت‌ها:** minimal glass cards (status dot, name, plan, credit + animated
  bar, service count), sorted by lowest credit by default; search, status
  filter, all previous sort orders and add-account kept.
- **Account detail:** tapping a card opens the account with credit summary,
  real memory-usage sparkline (only when history exists), tags, and every
  account action in the ⋯ sheet (rename incl. Railway workspace, copy API
  token, convert Trial→Free, default region, delete). Its services live
  below; each service row has one primary action (ری‌استارت / بیدار کن),
  inline لاگ/متغیرها on desktop, and everything else (domains, build config,
  volumes, redeploy, source update, stop/start, delete) in the ⋯ sheet.
  «همه سرویس‌ها» (all accounts) is reachable from the home stat tile and the
  account switcher.
- **تنظیمات:** Telegram/Bale bot config, backup/restore, monitor + credit
  alert threshold (iOS switches), resource metrics, PWA install, admin
  account (password/logout).
- **Global search (⌘K):** accounts, projects and services in one palette.
- **Performance:** backdrop blur only on shell surfaces (sidebar, topbar,
  capsule, modals, sheets, hero); list cards use a translucent gradient with
  no blur. `prefers-reduced-motion` and `prefers-reduced-transparency`
  fallbacks included; no new dependencies. Dead code removed
  (`OverviewDashboard`, unused `LiveLogsViewer`, old `Header`).

---

# Railway Node Hub — Optimization v8 (Phases 1–5 + fixes 1–7)

Cumulative optimization of the original codebase (commit `61c5fba`). No capability
removed; sync freshness unchanged (`all` view still syncs every account every
~20 s). Phase 6 (server-side sync engine) intentionally **not** included —
decide after live testing of this version.

## Fix 1 (v2)

- **Database JSON download on a fresh install:** `GET /api/backup/download`
  read the state file directly and returned 500 ("فایل دیتابیس خوانا نیست")
  when no state file existed yet — which is now the normal state of a fresh
  install until the first save (Phase 1 removed the client's load-time state
  PUT echo that used to create the file immediately). The endpoint now serves
  the current in-memory state (empty on a fresh install, pretty-printed) and
  still returns 500 only when a state file exists but is unreadable.

## Fix 2 (v3)

- **Target-port picker in the domain modal:** the backend and API client
  already accepted `targetPort`, and the modal kept it in state seeded from an
  existing domain, but no input was bound to it — free-subdomain creation
  always used 3000 (or a stale seeded value) with no way to choose. Section 1
  ("ایجاد زیردامنه رایگان") now has a port field (1–65535, validated, create
  disabled while invalid); the same value applies to custom-domain creation in
  section 2, as before.

## Fix 3 (v4)

- **In-app update notification:** the PWA service worker moved from
  `autoUpdate` (new deploys silently took over; an open tab kept running the
  old JS with no signal) to prompt mode with a manual registration
  (`src/components/UpdatePrompt.tsx`). When the server ships a new build, a
  banner appears — «نسخه جدید برنامه آماده است» — and clicking
  «به‌روزرسانی» activates the waiting worker and reloads onto the new
  version. An open tab checks for a new worker every minute and on
  focus/visibility (one conditional `/sw.js` fetch, served no-cache).
  Dismissing hides it for 15 minutes. Note: clients still on a pre-v4 build
  take this one update the old silent way (one manual refresh may be needed);
  every update after that prompts.

## Fix 4 (v5)

- **Build/run config modal shows the real config:** it used to open with
  client-side defaults (NIXPACKS, `npm run build`, `npm start`, `/health`)
  regardless of the service, and saving untouched would write those over
  the service's actual settings; a Railway error also closed the modal as
  if the save had worked. Now opening the modal fetches the current config
  (`POST /api/railway/service/instance-config` → `serviceInstance` query),
  save stays disabled until it loads, only changed fields are sent (empty
  clears a field), and save errors are shown in the modal. Verified live
  read-only against a real service (builder RAILPACK, rest unset — exactly
  what the old defaults would have overwritten).

## Fix 5 (v6)

- **"تبدیل به Free" button on Trial account cards:** converts an expired
  Trial workspace to the Free plan through Railway's API
  (`customerCreateFreePlanSubscription`, customer id resolved from the
  workspace first) instead of a trip to the dashboard Plans page.
  Two-step confirm like delete; errors (multi-member workspace, unpaid
  invoices, another Free workspace) are shown on the card; on success the
  plan is re-read from Railway and balances refresh. Note Railway requires
  Serverless (app sleeping) on Free-plan services. Mutation verified in
  the live schema; the first real conversion is the owner's click.

## Fix 6 (v7)

- **Rename account + copy API token on the account card:** pencil next to
  the name opens an inline editor (Enter/blur saves, Esc cancels; the hub
  display name persists across syncs), and a «کپی API» button next to the
  masked token copies the full token with a «کپی شد» confirmation.

## Fix 7 (v8)

- **Account rename also renames the Railway workspace** (`workspaceUpdate`
  via `POST /api/railway/account/rename-workspace`); if Railway rejects it,
  the hub name still changes and a warning explains the workspace name
  didn't.

## Deploy on Railway

- **Build command:** `npm ci --include=dev && npm run build`
  (devDependencies are required at build time: vite, esbuild, tailwind, tsx…)
- **Start command:** `node build/server.mjs`
  (`npm start` runs the same with `NODE_ENV=production`; direct `node` is
  preferred so SIGTERM reaches the state-flush handler.)
- **Volume:** unchanged — mount at `/data`.
- **Env vars:** unchanged —
  `AUTH_FILE_PATH=/data/auth.json`, `STATE_FILE_PATH=/data/hub-state.json`,
  `NODE_ENV=production`. Optional new: `HUB_METRICS=1` logs one line/minute
  with upstream calls/min, sync duration, state writes/min and PUT bytes
  (off by default, near-zero overhead).
- Existing `auth.json` / `hub-state.json` on the volume load unchanged
  (old pretty-printed state, old password hashes, existing login sessions all
  keep working). On first boot, any env-var values previously persisted in
  the state file are stripped from disk (they are now fetched live).
- **Rollback:** redeploy the previous version; data files are compatible both
  ways (the one added auth field is ignored by old builds).

Local dev: `npm ci && npm run dev` (tsx + vite middleware, as before).

## What changed, per phase

### Phase 1 — stop the bleed
- State store: in-process authoritative cache, coalesced async atomic writes
  (tmp+rename, compact JSON), all writers through one mutex, bot
  monitor/offset writes no longer bump `updatedAt` (no more full pull in
  every browser per bot message). Flush on SIGTERM/SIGINT. 409/`baseUpdatedAt`
  conflict flow preserved exactly.
- Credentials cached (no sync disk read+parse per authenticated request).
- gzip compression; hashed `/assets/*` served `immutable` (1 year),
  `index.html`/SW/manifest `no-cache`.
- Timeouts on every fetch (Railway GraphQL 30 s, Telegram poll 35 s, uploads
  10 min, …). Retries only for idempotent calls — mutations and Telegram
  sends are never retried (no duplicate deploys/messages).
- Single-flight per token for account sync (concurrent callers share one
  fan-out; key is a SHA-256 of the token). Negative caching for failing
  auditLogs/regions (5 min); bounded/TTL caches.
- Server-side caps on log/metrics limits.
- Client: no full-state PUT echo on load/version-pull; per-account change
  detection (unchanged account ⇒ no re-render, no PUT); `historyMetrics`
  moved out of persisted state (old state tolerated); lost-save race fixed.
- Packaging: server compiled with esbuild to `build/server.mjs` (outside the
  publicly served `dist/`); removed unused `@google/genai`, `autoprefixer`;
  build tooling moved to devDependencies; single lockfile
  (`package-lock.json`; `pnpm-lock.yaml` and empty `bun.lock` deleted).
- Optional `HUB_METRICS=1` counters (see above).

### Phase 2 — cut upstream Railway calls
- **Lazy env vars** (approved): sync no longer fetches every service's
  variables. New `POST /api/railway/variables`; the variables modal loads on
  open (loading/error/retry, 60 s bounded cache, invalidated on edit).
  Values are no longer persisted in the state file or backups. Bot variable
  screens fetch live. Domains stay in sync (service cards display them).
- Sync fan-out merged into one bounded pool (≤6 total, workspaces parallel
  under the same cap). Typical account (1 workspace/2 projects/3 services):
  **11–12 GraphQL calls per sync → 8** (formula `1+2W+P+2S` → `1+2W+P+S`).
- Add-account reuses the validate-token sync (no double fan-out, web + bot).
- One shared `me` query for validate/sync/plan-limits; plan limits parallel.
- Target-ID enumeration skipped when IDs are already supplied.
- Bot: targeted state patches after mutations instead of full re-sync
  (lifecycle/deploy still re-sync via the shared single-flight).
- Bot deploy-wait polling backoff 3 s→8 s→15 s; early `UNKNOWN` exit if no
  deployment appears within 3 min (appeared deployments still wait the full
  8 min as before).
- Variable upserts bounded-concurrency ≤4 (bot, DeployModal, NodesView) with
  failed-variable names reported.
- Transient domains/deployments/audit failures keep previous data and flag
  the section stale instead of persisting empty data over good data; auth /
  project-list failures return 502, never a fake empty account.
- Not done, on purpose: `deployments(first:100)` page-size cut and
  repo-info query merge — semantics not provably identical (no `orderBy`;
  partial-data behavior unknown).

### Phase 3 — polling discipline
- Version poll, live-deploy poll and the log ticker pause in hidden tabs and
  catch up immediately on return; metrics/5-min sweep catch up if a full
  interval was missed. Live-deploy state writes to localStorage only on
  actual change.
- `all`-view syncs are **staggered** across the 20 s window (25 accounts ⇒
  one start every ~800 ms, ≤5 concurrent, each account still every ~20 s).
  Manual refresh = immediate full sweep. State saves from sync/metrics are
  capped to ≤1 PUT per 20 s window (user edits still save in 600 ms; flush
  on tab-hide/pagehide).
- Client sync gate: no duplicate concurrent sync per account across
  scheduler/manual/post-action paths; post-action syncs guaranteed a
  trailing run; last-started-wins result application.
- Bot monitor: reentrancy guard; failed accounts back off
  5→10→20→40→60 min (success or any manual sync resets). Budget/credit
  evaluation still runs every tick on last known data.
- Version-pull no longer overwrites unsaved local changes (flush first,
  pull next poll).

### Phase 4 — frontend bundle & rendering
- Lazy tab/modal chunks + vendor split + hover/idle prefetch.
  **Initial JS 659 kB (gzip 182) → 326 kB (gzip 101)**; first tab adds
  ~28 kB (gzip ~8). Service worker precaches all chunks (offline preserved).
- `motion` replaced by CSS equivalents (sliding pills, fades, drawer) and
  removed from dependencies (−110 kB total JS).
- Hub context split into data/ui/logs slices with memoized values; the 4 s
  log ticker no longer re-renders the whole app; 1 s deploy clocks are leaf
  components; memoized cards/derivations; debounced searches (180 ms);
  live-log render window (last 100 + show more; search/copy use full
  buffer); source tree cleared on DeployModal close; font weights trimmed;
  duplicate web manifests removed (single PWA manifest); SW off in dev.
- **Bugfix:** 7 places in NodesView used the selected/target account's token
  instead of the service-owning account's (domains modal ×4, build config,
  volume create, project delete) — in `all` view these could hit the wrong
  account. Fixed.
- The 2 pre-existing TypeScript errors are fixed; `tsc --noEmit` is clean.
- Note: `LiveLogsViewer` is not mounted anywhere in the current UI (dead
  code) — it was optimized but has no user-visible effect until wired to a
  tab.

### Phase 5 — memory ceilings & robustness
- **Source upload is now true streaming** to Railway `/up` (Content-Length
  forwarded, identical framing): the ~500 MB in-RAM transient is gone.
  250 MB cap enforced mid-stream (JSON 413), max 2 concurrent uploads
  (third gets JSON 429).
- Bot archives: 200 MB input caps, gzip-bomb guard (384 MB uncompressed
  cap), extract once (was twice), async streaming gzip, download caps.
- Browser source bundling applies ignore rules **before** reading files
  (ignored files are never read/inflated; `.env`/Dockerfile detection
  preserved; zip-bomb headers caught).
- TTL/bounds: bot sessions 24 h idle TTL + 1000 cap; monitor alert maps
  pruned; all server maps bounded.
- Auth hardening: hardcoded fallback signing secret removed (pre-setup no
  token verifies; a random secret is generated and persisted in `auth.json`,
  mode 0600, rotated on password change; **existing sessions keep working**).
  Revoked-token set is a bounded LRU (no more full-clear resurrection).
  Async scrypt (old hashes compatible). Login rate limit: 10 failures /
  15 min per IP → 429 + `Retry-After` (`trust proxy: 1` for Railway's edge).
  `/api/telegram/test` now requires login (its only caller is the signed-in
  UI).
- Bot lifecycle serialized: stop aborts and awaits poll loops; rapid
  on/off/on settles to exactly one loop per platform (no duplicate
  `getUpdates`, no double monitor).
- Non-admin bot replies throttled (1 per 10 min per chat).
- Bot update dispatch **kept sequential** on purpose: backgrounding deploy
  waits would change completion rendering/session semantics and crash
  redelivery behavior. That is a behavior change needing an explicit
  decision if wanted.

## Behavior nuances to know

- First load / returning to the tab in `all` view: account refreshes spread
  across ~20 s instead of bursting (tail accounts up to ~19 s later than the
  old burst; persisted data is shown meanwhile). Manual refresh is instant.
- Variables modal does one round-trip on first open (60 s cache after).
  Backups no longer contain env-var values; restoring an old backup drops
  them (re-fetched from Railway; unrecoverable from backup if the token is
  dead).
- If a Railway token is fixed outside the hub, the bot monitor may take up
  to 60 min to notice on its own; any manual sync notices instantly.
- A deployment that first appears >3 min after a bot deploy and then fails
  gets no failure notification (`UNKNOWN` instead).
- Mutations are no longer auto-retried: on a flaky network an action that
  previously succeeded on retry #2 may now surface an error — but it can
  never execute twice.
- Oversize source upload returns a JSON 413 (was an HTML error page);
  displayed source size excludes ignored files, and selections whose bulk
  is ignored (e.g. big `dist/`) are now accepted.
- `.env`/Dockerfile larger than 16 MB inside a bot archive are skipped
  (deploy proceeds without them).
- With an expired session, "test connection" (Telegram backup) now triggers
  the normal sign-out instead of silently working.
- Closing AccountMenu/Telegram modals via back now clears their form
  (password field no longer retained).
- Editing `hub-state.json`/`auth.json` externally while the process runs is
  not picked up until restart (in-process cache). Hard-crash data-loss
  window is ~100 ms after a write; SIGTERM/SIGINT flush cleanly.

## New files (and why)

- `src/server/stateStore.ts` — rewritten in place (cache/coalescing).
- `src/server/singleFlight.ts` — request dedup. `src/server/metrics.ts` —
  `HUB_METRICS` counters. `src/server/railwaySync.ts` — sync fan-out
  extracted from `server.ts` (testable). `src/server/sourceUpload.ts` —
  streaming upload + gate. `src/server/bot/monitorBackoff.ts` — backoff
  singleton shared by monitor/web/bot.
- `src/utils/concurrency.ts` — bounded pool. `src/utils/polling.ts` —
  visibility-gated polling. `src/utils/staggerSync.ts` — stagger scheduler +
  sync gate. `src/utils/backoff.ts`, `src/utils/pollBackoff.ts` — backoff
  schedules.
- `src/lazyViews.ts` — lazy chunks + prefetch. `src/components/SlidingPill.tsx`
  — CSS pill replacing motion. `src/hooks/useDebouncedValue.ts`,
  `src/hooks/useDelayedUnmount.ts` — search debounce / exit animations.
  `src/react-attrs.d.ts` — `webkitdirectory` typing.

## Verification done here (not live)

- `tsc --noEmit`: **zero errors** (baseline had 2). `npm run build`: OK.
- Clean-install simulation (`npm ci --include=dev && npm run build &&
  npm start`) boots and serves.
- Compiled-server smoke tests with temp auth/state: health, setup, login
  (wrong/correct/rate-limited), state GET/PUT, 409 on stale base, version,
  gzip + cache headers, `/api/telegram/test` 401 unauthenticated, token
  valid across restart, old-format `auth.json` + pre-upgrade session token,
  password change invalidates old tokens, SIGTERM flush.
- 144 stub tests across the five phases (plus separate boot/lifecycle suites) (state cache/coalescing/conflict,
  single-flight, sync call-count + pool cap, lazy variables shape,
  stale-section preservation, stagger scheduler/gate, visibility polling,
  monitor backoff, debounce/unmount hooks, revoked LRU, rate limiter,
  session TTL, archive caps/extract-once, ignore-before-read, streaming
  pass-through vs stub upstream, spam throttle, bot lifecycle single-loop).
  Test scripts are **not** in this package.

## NOT tested here — needs live check

Nothing was run against real Railway/Telegram/Bale. First live checks, in
order: dashboard load + `all`-view sync (watch `HUB_METRICS=1` if enabled),
open a service's variables (load/edit/delete), add an account, one source
deploy from web and one from the bot (streaming upload proof), GitHub/compose
deploy, restart/stop/delete service, domains + volumes, metrics tab, budget
alert, bot menus + a mutation + backup/restore on both platforms, login
after redeploy (session survives), container restart (state intact).

- Accounts card header: name row (status dot, truncating name, rename, pin) split from chips row (active badge, plan/Trial chip, convert-to-Free) which wraps; no overlap when all chips present.
- Accounts tab order: active account first, then pinned, then the rest; chosen sort applies within groups, search/status filters unchanged.
