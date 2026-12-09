# Deployment Templates

Reference systemd units for running the MODO localhost ingest bridge and scheduled maintenance jobs on the aggregator host:

- `modo-ingest.service` — listens strictly on `127.0.0.1:8120`, authenticates Vector batches via a shared bearer token, bulk-inserts raw metrics into `modo.vm_telemetry`, and throttles host metadata upserts into `modo.node_inventory`.
- `modo-precompute.service` + `modo-precompute.timer` — hourly (`*:15:00`) job that refreshes precomputed `+6h` RTT/NET/MEM forecasts (`modo_metric_forecasts`) and multi-metric anomaly assessments (`modo_ml_anomalies`).
- `modo-maint.service` + `modo-maint.timer` — daily (`03:00 UTC`) job (`maintenance.py --all`) that runs permanent hourly/daily history rollups (`vm_telemetry_hourly` / `vm_telemetry_daily`) before pruning raw `vm_telemetry` rows older than `RETENTION_DAYS` (default `60`), then refreshes forecast baselines.

Never commit `.env`, `.ingest_token`, or production `nodes.json` files to Git.
