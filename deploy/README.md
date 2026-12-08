# Deployment Templates

Reference systemd units for running the MODO localhost ingest bridge and daily maintenance timer
on the aggregator host:

- `modo-ingest.service` — listens strictly on `127.0.0.1:8120`, authenticates Vector batches via
  a shared bearer token, and bulk-inserts telemetry directly over the private VCN to MySQL.
- `modo-maint.service` + `modo-maint.timer` — zero-daemon daily job (`03:00 UTC`) that prunes
  rows older than `RETENTION_DAYS` in bounded chunks and refreshes `latency_forecast_train`
  (plus HeatWave `sys.ML_TRAIN` when `rapid_ml_status = ON`).

Never commit `.env`, `.ingest_token`, or production `nodes.json` files to Git.
