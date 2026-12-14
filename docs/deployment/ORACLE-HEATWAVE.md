# Oracle MySQL HeatWave Deployment Notes

MODO stores server metrics in Oracle MySQL HeatWave (`modo`) and serves the dashboard through a strictly read-only Cloudflare Hyperdrive connection. Contributors do not need MySQL or Docker to run unit tests.

## Least-Privilege Accounts

1. **Intranet writer** (configured in the aggregator host `.env`, never exposed to the public Internet): writes to `modo.vm_telemetry`, `modo.node_inventory`, permanent rollup tables, and forecast/anomaly tables.
2. **Edge reader** (stored only inside Cloudflare Hyperdrive): requires strictly read-only privileges on `modo.*` (all HeatWave AutoML training and batch prediction run on the private intranet aggregator host, so the Edge Worker never calls `sys.ML_PREDICT_ROW` directly):
   ```sql
   GRANT SELECT ON modo.* TO 'modo_worker'@'%';
   ```

## Schema Overview

A reference DDL for fresh installations is provided in `bridge/sql/schema.sql`:

- `vm_telemetry` — 30-second raw metrics (60-day retention), including CPU (`total`, `iowait`, `steal`), load (`1/5/15`), memory & Swap, disk capacity & read/write B/s, NIC RX/TX & error rate, TCP established count, failed systemd units, RTT, uptime, and log activity.
- `node_inventory` — 1 row per host (OS, kernel, architecture, CPU cores, total RAM/disk, boot time).
- `vm_telemetry_hourly` & `vm_telemetry_daily` — permanent hourly and daily rollups powering 30D/90D/ALL trends and 90-day SLA availability.
- `modo_metric_forecasts` & `modo_ml_anomalies` — precomputed `+6h` forecasts (`RTT`, `NET`, `MEM`) and multi-metric anomaly flags read directly by the Edge Worker.

When altering a table loaded into HeatWave `RAPID`, unload it first (`SECONDARY_UNLOAD`), apply the `ALTER TABLE` statement, and reload (`SECONDARY_LOAD`).

## Scheduled Maintenance & Precomputation

- **Hourly** (`deploy/modo-precompute.timer` → `bridge/src/maintenance.py --rollup --precompute`): rolls up recently completed UTC hours/days into `vm_telemetry_hourly` and `vm_telemetry_daily`, and refreshes `modo_metric_forecasts` and `modo_ml_anomalies` using HeatWave AutoML when `rapid_ml_status = ON`, or automatic diurnal statistical baseline + drift calibration otherwise.
- **Daily** (`deploy/modo-maint.timer` → `bridge/src/maintenance.py --all`):
  1. Rolls up completed UTC hours and days into `vm_telemetry_hourly` and `vm_telemetry_daily`.
  2. Prunes `vm_telemetry` rows older than `RETENTION_DAYS` (default `60`) in bounded 50,000-row chunks.
  3. Rebuilds `latency_forecast_train` and refreshes forecast/anomaly tables.
