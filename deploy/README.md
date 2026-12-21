# Deployment Templates

Reference systemd units and pipeline configs for running the MODO push collectors, Vector aggregator, localhost ingest bridge, and scheduled maintenance jobs:

- `fluent-bit.conf.example` — agent template running `collector/vm-metrics-linux.sh` every 30s alongside system logs and forwarding compressed JSON batches to Vector.
- `vector.yaml.example` — aggregator template that splits `source == "metrics"` from raw logs, computes 30s per-VM `log_activity` counts, and posts batches to `http://127.0.0.1:8120/_ingest`.
- `modo-ingest.service` — listens strictly on `127.0.0.1:8120`, authenticates Vector batches via a shared bearer token, bulk-inserts raw metrics into `modo.vm_telemetry`, and throttles host metadata upserts into `modo.node_inventory`.
- `modo-precompute.service` + `modo-precompute.timer` — hourly (`*:15:00`) job (`modo-bridge maint --rollup --precompute`) that rolls up recently completed UTC hours/days and refreshes precomputed `+6h` RTT/NET/MEM forecasts (`modo_metric_forecasts`) and multi-metric anomaly assessments (`modo_ml_anomalies`).
- `modo-maint.service` + `modo-maint.timer` — daily (`03:00 UTC`) job (`modo-bridge maint --all`) that runs permanent hourly/daily history rollups (`vm_telemetry_hourly` / `vm_telemetry_daily`) before pruning raw `vm_telemetry` rows older than `RETENTION_DAYS` (default `60`), then refreshes forecast baselines.

Never commit `.env`, `.ingest_token`, or production `nodes.json` files to Git.
