# MODO Edge App

Read-only Cloudflare Worker serving the 5-screen desktop/mobile dashboard and edge-cached JSON APIs directly from Oracle MySQL HeatWave (`modo`) via Cloudflare Hyperdrive.

## Endpoints

- `GET /` — 5-screen responsive dashboard (`OVERVIEW`, `LIVE`, `NODES`, `NETWORK`, `HISTORY`) with per-request CSP nonce.
- `GET /api/status.json` — 15s edge-cached latest node metrics, `node_inventory` host specs, `+6h` metric forecasts, and anomaly flags.
- `GET /api/history.json?range=24h|7d` — 60s (`24h`) / 300s (`7d`) edge-cached time-bucketed metrics (CPU, IOWait, Steal, MEM, Swap, RX/TX, RTT, TCP, NIC errors, Disk I/O, Load).
- `GET /api/long-history.json?range=30d|90d|all` — 300s edge-cached permanent hourly/daily rollups and 90-day daily availability (SLA) grid.
- `GET /robots.txt` — Explicit `Disallow: /`.

## Source Layout

- `src/index.ts` — Request router and Cloudflare Edge Cache orchestration.
- `src/http/security.ts` — Anti-crawler checks, CSP nonce, security headers, cache URL normalization.
- `src/data/` — Read-only MySQL query modules (`connection`, `latest`, `history`, `long-history`, `forecast`, `nodes`).
- `src/ui/` — HTML template (`template.ts`), styles (`styles/`), shared utilities (`shared/`), and per-screen client scripts (`screens/`).

## Local Checks

```bash
pnpm install --frozen-lockfile
pnpm run cf-typegen
pnpm run typecheck
pnpm test
pnpm exec wrangler deploy --dry-run
```
