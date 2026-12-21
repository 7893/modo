# MODO

[![CI](https://github.com/7893/modo/actions/workflows/ci.yml/badge.svg)](https://github.com/7893/modo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg?style=flat-square)](LICENSE)

MODO is a lightweight, multi-region server monitoring platform built on unified push collection (**Fluent Bit → Vector**), a private intranet MySQL bridge, **Oracle MySQL HeatWave**, and a strictly read-only **Cloudflare Worker + Hyperdrive** dashboard with 5 focused desktop/mobile screens, `+6h` multi-metric forecasting, and 90-day SLA tracking.

> This repository contains application code and sanitized reference configurations only. It never stores production host inventories, IP addresses, database credentials, or Cloudflare tokens.

## Architecture

```text
Global VM Fleet (Linux + FreeBSD, x86_64 + arm64)
  └─ Fluent Bit exec (30s zero-dependency POSIX collector + TCP 443 RTT probe)
       │ Private WireGuard / HTTPS push
       ▼
Aggregator Hub (Vector)
  ├─► Raw text logs ──► R2 archival (isolated path, untouched by metrics)
  └─► Localhost HTTP batch (30s) ─► MODO Bridge (127.0.0.1:8120)
                                      ├─► OCI MySQL HeatWave (`modo` schema)
                                      │     • vm_telemetry (60d raw retention)
                                      │     • vm_telemetry_hourly / _daily (permanent)
                                      │     • node_inventory (throttled host specs)
                                      ├─► Hourly timer: +6h forecasts & anomaly precompute
                                      └─► Daily timer: permanent rollups → 60d pruning

Browser (Desktop & Mobile)
  └─► Cloudflare Worker (read-only, Edge Cache, strict nonce CSP & bot shield)
        └─► Cloudflare Hyperdrive (SELECT-only DB user via private Cloudflare Tunnel)
              └─► OCI MySQL HeatWave (`modo`)
```

## Five-Screen Dashboard

Zero external CDN dependencies, desktop viewport-locked layout, and dedicated mobile interface with a fixed bottom tab bar, bento node cards, and touch-scrubbable SVG charts:

1. **`OVERVIEW`** — Full-viewport Atlantic-centered world topology map with region auto-zoom (`CN / SG / JP / US`), directional latency-scaled flow arrows toward the HUB, and click-to-inspect node HUD.
2. **`LIVE`** — Per-VM horizontal lane curves (`24H / 7D`, `RTT / NET / CPU / MEM` with `+6h` forecasts) paired with a grouped horizontal node matrix on desktop and a dedicated `LIVE` lane tab on mobile.
3. **`NODES`** — Single-host deep diagnostics: OS/kernel/arch/cores/boot inventory, CPU (`total / iowait / steal`) + normalized load (`1/5/15`), memory + Swap + `+6h` forecast, disk capacity & read/write I/O, and per-node RX/TX + TCP/errors.
4. **`NETWORK`** — Regional group comparison (`CN / SG / JP / US`), per-node latency stability & jitter whisker chart (`Min — Avg — P95 — Max`), aggregate RX vs TX bandwidth split, and fleet TCP socket / NIC error trends.
5. **`HISTORY`** — Permanent hourly/daily rollups (`30D / 90D / ALL`) with a 90-day daily availability (SLA) heatmap and long-term resource/latency trend lines.

## Collected Metrics

- **High-frequency (30s)**: CPU total / `iowait` / `steal`, load (`1 / 5 / 15`), memory (used / total / available / `%`), Swap `%`, root disk capacity (`%`, used/total GB) & block read/write B/s, physical NIC RX/TX B/s & error/drop rate, established TCP sockets, failed systemd units (Linux), pure TCP handshake RTT, uptime, and correlated log activity counts.
- **Low-frequency host inventory**: OS name, kernel version, CPU architecture, core count, total RAM/disk, and boot timestamp (throttled upserts into `node_inventory`).

## Repository Layout

```text
modo/
├── collector/                        # Zero-dependency POSIX sh + awk collectors
│   ├── vm-metrics-linux.sh
│   └── vm-metrics-freebsd.sh
├── bridge/                           # Localhost Vector-to-MySQL Go bridge & maintenance CLI
│   ├── go.mod
│   ├── config/nodes.json.example
│   ├── sql/schema.sql                # Reference DDL for `modo` schema
│   ├── cmd/modo-bridge/main.go       # CLI entry point (`serve` & `maint` subcommands)
│   └── internal/bridge/
│       ├── ingest_server.go          # Localhost HTTP batch receiver
│       ├── ingest_rows.go            # Metric normalization & inventory rows
│       ├── ingest_helpers.go         # Parsing helpers, log tracker & inventory cache
│       ├── maintenance.go            # Permanent rollups, 60d pruning & refresh CLI
│       ├── maint_sql.go              # Rollup & baseline SQL templates
│       ├── ml_precompute.go          # Hourly RTT/NET/MEM +6h forecasts & anomaly scoring
│       ├── ml_heatwave.go            # HeatWave AutoML train/load/predict calls
│       ├── ml_queries.go             # Training & snapshot SQL queries
│       ├── ml_parse.go               # Forecast slot & ML output parsers
│       ├── ml_sql.go                 # HeatWave ML DDL & SQL templates
│       └── db.go                     # Pooled & direct MySQL connection helpers
├── edge-app/                         # Read-only Cloudflare Worker + Hyperdrive dashboard
│   ├── src/
│   │   ├── index.ts                  # Worker router & Edge Cache controller
│   │   ├── http/security.ts          # Strict CSP nonce, security headers & bot guard
│   │   ├── data/                     # Read-only MySQL queries & domain helpers
│   │   │   ├── connection.ts
│   │   │   ├── latest.ts
│   │   │   ├── history.ts
│   │   │   ├── long-history.ts
│   │   │   ├── forecast.ts
│   │   │   └── nodes.ts
│   │   └── ui/
│   │       ├── template.ts           # Desktop 5-screen HTML assembly
│   │       ├── styles/               # Desktop styles (base, live, screens)
│   │       ├── shared/               # map-data.ts, mini-chart.client.js
│   │       ├── screens/              # Desktop 1-to-1 client controllers
│   │       └── mobile/               # Dedicated native-first mobile UI (?view=mobile)
│   ├── tests/
│   └── wrangler.jsonc
├── deploy/                           # Reference systemd units, Fluent Bit & Vector examples
├── docs/deployment/                  # Oracle MySQL HeatWave deployment notes
└── scripts/                          # 400-line per-file source policy guard
```

## Quick Start

### Local Ingest Bridge

```bash
cp .env.example .env
cp bridge/config/nodes.json.example bridge/config/nodes.json
cd bridge
go test -race -v ./...
CGO_ENABLED=0 GOOS=linux GOARCH=arm64 go build -trimpath -ldflags="-s -w" -o bin/modo-bridge ./cmd/modo-bridge
```

### Edge Worker

Set your Cloudflare Hyperdrive ID in `edge-app/wrangler.jsonc`, then verify locally:

```bash
cd edge-app
pnpm install --frozen-lockfile
pnpm run cf-typegen
pnpm run typecheck
pnpm test
pnpm dev
```

## CI & Quality Policy

Every push runs automated checks enforcing a strict **≤ 400 lines per first-party source file** policy (`scripts/check_source_file_lines.py`), POSIX shell syntax checks on both collectors, Go bridge vet/race tests and ARM64 build, TypeScript type-checking, Worker unit tests (including syntax parsing of all client JS modules), and Wrangler dry-run bundling.
