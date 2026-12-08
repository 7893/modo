# MODO（墨斗）

[![CI](https://github.com/7893/modo/actions/workflows/ci.yml/badge.svg)](https://github.com/7893/modo/actions/workflows/ci.yml)
[![License: MIT](https://img.shields.io/badge/License-MIT-purple.svg?style=flat-square)](LICENSE)

MODO is a multi-cloud infrastructure telemetry platform built around unified push collection
(**Fluent Bit → Vector**), a minimal intranet MySQL bridge, **Oracle MySQL HeatWave**, and
a read-only **Cloudflare Worker + Hyperdrive** Pacific cartographic radar dashboard with
6-hour latency forecasting.

The repository contains reference configuration only. It does not include production node
inventories, IP addresses, database credentials, or Cloudflare tokens.

## Architecture

```text
Global VM Fleet (Linux + FreeBSD, IPv4 + IPv6)
  └─ Fluent Bit exec (30s POSIX collector + TCP 443 RTT probe)
       │ HTTPS / WireGuard push
       ▼
Aggregator Hub (Vector)
  ├─► Log archival sink (local hot storage → object storage)
  └─► Localhost HTTP batch (30s) ─► MODO Bridge (127.0.0.1) ─► OCI MySQL HeatWave
                                  + Daily systemd timer (60d pruning + forecast refresh)

Browser
  └─► Cloudflare Worker (read-only, 15s Edge Cache, strict CSP & bot shield)
        └─► Cloudflare Hyperdrive (read-only DB user via private Cloudflare Tunnel)
              └─► OCI MySQL HeatWave (vm_telemetry + latency forecast)
```

## Key Features

- **Unified collection**: zero-dependency `/bin/sh` + `awk` collectors for Linux and FreeBSD,
  measuring CPU, memory, disk, physical NIC throughput, load, uptime, and pure TCP handshake RTT.
- **Least-privilege separation**: the public-facing Worker connects through Hyperdrive using a
  strictly read-only MySQL account (`SELECT` only); database writes stay inside the private VCN.
- **Dual-engine 6-hour latency forecast**: uses Oracle HeatWave AutoML (`sys.ML_PREDICT_ROW`)
  when enabled and seamlessly falls back to a diurnal 10% trimmed-mean historical baseline with
  real-time EMA drift calibration.
- **Viewport-locked Pacific radar UI**: desktop `100vw × 100dvh` layout with zero external CDN
  dependencies, nonce-protected CSP, forecast-driven great-circle arc pulses, grouped regional
  sidebar, and a 14-line `24H / 7D` chart (`NET / CPU / MEM / RTT +6H`).
- **Automated CI checks**: enforces the 400-line per-file source policy, POSIX shell syntax,
  Python bridge unit tests, TypeScript type-checking, Worker unit tests, and Wrangler bundling.

## Repository Layout

```text
modo/
├── collector/                  # POSIX sh + awk collectors (Linux & FreeBSD)
├── bridge/
│   ├── config/nodes.json.example
│   ├── src/                    # localhost Vector-to-MySQL ingest & maintenance CLI
│   └── tests/
├── edge-app/
│   ├── src/                    # Cloudflare Worker, Hyperdrive DB queries, forecast, radar UI
│   ├── tests/
│   └── wrangler.jsonc
├── deploy/                     # reference systemd service and timer units
├── docs/
└── scripts/                    # 400-line source policy check
```

## Quick Start

### Local Ingest Bridge

```bash
cp .env.example .env
cp bridge/config/nodes.json.example bridge/config/nodes.json
python3 -m venv bridge/venv
source bridge/venv/bin/activate
pip install -r bridge/requirements.txt
cd bridge && pytest -v tests/
```

### Edge Worker

Update the `hyperdrive` ID in `edge-app/wrangler.jsonc` to match your Cloudflare Hyperdrive
configuration, then run:

```bash
cd edge-app
pnpm install --frozen-lockfile
pnpm run cf-typegen
pnpm run typecheck
pnpm test
pnpm dev
```
