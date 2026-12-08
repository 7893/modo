# MODO Edge App

Read-only Cloudflare Worker serving the Pacific cartographic radar dashboard and cached JSON
telemetry APIs directly from Oracle MySQL HeatWave via Cloudflare Hyperdrive.

## Endpoints

- `GET /` — Viewport-locked radar dashboard with per-request CSP nonce.
- `GET /api/status.json` — 15s edge-cached latest fleet telemetry and current latency forecast.
- `GET /api/history.json?range=24h|7d` — 30s edge-cached time-bucketed history plus `+1h..+6h` forecast curves.
- `GET /robots.txt` — Explicit `Disallow: /`.

## Local Checks

```bash
pnpm install --frozen-lockfile
pnpm run cf-typegen
pnpm run typecheck
pnpm test
pnpm exec wrangler deploy --dry-run --outdir /tmp/modo-worker-dry-run
```
