# Oracle MySQL HeatWave Deployment Notes

MODO stores server metrics in Oracle MySQL HeatWave (`modo_db.vm_telemetry`) and serves the
dashboard through a strictly read-only Cloudflare Hyperdrive connection. Contributors do not
need MySQL or Docker to run unit tests.

## Least-Privilege Accounts

1. **Intranet writer** (configured in the aggregator host `.env`, never exposed to the public
   Internet): requires `INSERT` and `DELETE` on `modo_db.vm_telemetry`, plus
   `TRUNCATE`/`INSERT` on `modo_db.latency_forecast_train`.
2. **Edge reader** (stored only inside Cloudflare Hyperdrive): requires read-only privileges:
   ```sql
   GRANT SELECT ON modo_db.* TO 'modo_worker'@'%';
   GRANT SELECT ON ML_SCHEMA_admin.MODEL_CATALOG TO 'modo_worker'@'%';
   GRANT EXECUTE ON FUNCTION sys.ML_PREDICT_ROW TO 'modo_worker'@'%';
   ```

## Metrics Schema Columns

A reference DDL for fresh deployments is provided in `bridge/sql/schema.sql`.
`vm_telemetry` extends the base metrics columns with nullable push-metrics columns:
`load1`, `uptime_s`, `disk_total_gb`, `disk_used_gb`, `logs_ok`, and `log_events`.
When altering a table loaded into HeatWave `RAPID`, unload it first (`SECONDARY_UNLOAD`),
apply the `ADD COLUMN` statement, and reload (`SECONDARY_LOAD`).

## Scheduled Maintenance & Forecasting

`bridge/src/maintenance.py --all` (invoked daily via `deploy/modo-maint.timer`):
- Deletes expired rows older than `RETENTION_DAYS` (default `60`) in bounded 50,000-row chunks.
- Rebuilds `latency_forecast_train` using 10% trimmed-mean diurnal RTT baselines.
- Retrains and loads `MODO_LATENCY_FORECAST` when `rapid_ml_status = ON`; when HeatWave ML
  is `OFF`, the Worker automatically uses the statistical baseline plus live EMA drift calibration.
