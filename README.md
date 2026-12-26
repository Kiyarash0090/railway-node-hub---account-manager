<div align="center">
<img width="1200" height="475" alt="GHBanner" src="https://ai.google.dev/static/site-assets/images/share-ais-513315318.png" />
</div>

# Run and deploy your AI Studio app

This contains everything you need to run your app locally.

View your app in AI Studio: https://ai.studio/apps/877c9c6b-a759-43f1-ac58-057ce486a078

## Run Locally

**Prerequisites:**  Node.js


1. Install dependencies:
   `npm install`
2. Run the app (Vite middleware + tsx server):
   `npm run dev`

Production build (compiled server, no tsx/vite at runtime):

```
npm ci --include=dev
npm run build
npm start
```

## Login & Server-side Data

- **First visit** shows a setup form to create a username + password. Those credentials become the app's permanent login.
- **Credentials** are stored (hashed) at `AUTH_FILE_PATH` (default `./data/auth.json`).
- **App state** (Railway accounts + API tokens, alerts) is stored at `STATE_FILE_PATH` (default `./data/hub-state.json`) — not in the browser.
- All `/api/*` routes (except `/api/health` and `/api/auth/*`) require a valid login session.

### Railway deploy

1. Create a **Volume** on the service and mount it at `/data`
2. Set environment variables:
   - `AUTH_FILE_PATH=/data/auth.json`
   - `STATE_FILE_PATH=/data/hub-state.json`
   - `NODE_ENV=production`
3. Build/start commands (build tooling is in `devDependencies`, so the
   install must include them):
   - Build: `npm ci --include=dev && npm run build`
   - Start: `NODE_ENV=production node build/server.mjs` (direct node, so
     SIGTERM reaches the server's state-flush handler; `npm start` runs
     the same command for local use)
4. First visit after deploy → create username/password → done. Credentials and data survive redeploys via the volume.

Optional: `HUB_METRICS=1` logs one counters line per minute (upstream
Railway calls, sync duration, state writes, state PUT count/bytes).
