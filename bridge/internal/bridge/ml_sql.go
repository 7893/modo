package bridge

var MLDDLStatements = []string{
	`CREATE TABLE IF NOT EXISTS modo_ml_metric_train (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        node_name VARCHAR(32) NOT NULL,
        hour_of_day TINYINT UNSIGNED NOT NULL,
        day_of_week TINYINT UNSIGNED NOT NULL,
        cpu_usage_percent FLOAT NOT NULL DEFAULT 0.0,
        mem_usage_percent FLOAT NOT NULL DEFAULT 0.0,
        disk_usage_percent FLOAT NOT NULL DEFAULT 0.0,
        net_bps DOUBLE NOT NULL DEFAULT 0.0,
        load1 FLOAT NOT NULL DEFAULT 0.0,
        INDEX idx_metric_train_node_time (node_name, day_of_week, hour_of_day)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
	`CREATE TABLE IF NOT EXISTS modo_ml_anom_train (
        id BIGINT AUTO_INCREMENT PRIMARY KEY,
        node_name VARCHAR(32) NOT NULL,
        hour_of_day TINYINT UNSIGNED NOT NULL,
        cpu_usage_percent FLOAT NOT NULL DEFAULT 0.0,
        mem_usage_percent FLOAT NOT NULL DEFAULT 0.0,
        disk_usage_percent FLOAT NOT NULL DEFAULT 0.0,
        net_bps DOUBLE NOT NULL DEFAULT 0.0,
        load1 FLOAT NOT NULL DEFAULT 0.0,
        rtt_ms INT NOT NULL DEFAULT 0,
        INDEX idx_anom_train_node (node_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
	`CREATE TABLE IF NOT EXISTS modo_metric_forecasts (
        node_name VARCHAR(32) NOT NULL,
        metric VARCHAR(16) NOT NULL,
        horizon_h TINYINT UNSIGNED NOT NULL,
        target_ts TIMESTAMP NOT NULL,
        predicted_value DOUBLE NOT NULL,
        baseline_value DOUBLE DEFAULT NULL,
        engine VARCHAR(32) NOT NULL,
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (node_name, metric, horizon_h),
        INDEX idx_forecast_updated (updated_at)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
	`CREATE TABLE IF NOT EXISTS modo_ml_anomalies (
        node_name VARCHAR(32) NOT NULL,
        is_anomaly TINYINT(1) NOT NULL DEFAULT 0,
        anomaly_score DOUBLE NOT NULL DEFAULT 0.0,
        engine VARCHAR(32) NOT NULL,
        summary VARCHAR(128) NOT NULL DEFAULT '',
        updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
        PRIMARY KEY (node_name)
    ) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci`,
}

const AggregateMetricTrainSQL = `
WITH ranked AS (
    SELECT
        node_name,
        HOUR(recorded_at) AS hour_of_day,
        DAYOFWEEK(recorded_at) AS day_of_week,
        cpu_usage_percent,
        mem_usage_percent,
        disk_usage_percent,
        (net_in_bytes_sec + net_out_bytes_sec) AS net_bps,
        COALESCE(load1, 0) AS load1,
        ROW_NUMBER() OVER (
            PARTITION BY node_name, HOUR(recorded_at), DAYOFWEEK(recorded_at)
            ORDER BY (net_in_bytes_sec + net_out_bytes_sec)
        ) AS rn,
        COUNT(*) OVER (
            PARTITION BY node_name, HOUR(recorded_at), DAYOFWEEK(recorded_at)
        ) AS cnt
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL ? DAY
      AND status = 'ONLINE'
      AND logs_ok IS NOT NULL
)
SELECT
    node_name, hour_of_day, day_of_week,
    ROUND(AVG(cpu_usage_percent), 2) AS cpu_usage_percent,
    ROUND(AVG(mem_usage_percent), 2) AS mem_usage_percent,
    ROUND(AVG(disk_usage_percent), 2) AS disk_usage_percent,
    ROUND(COALESCE(
        AVG(CASE WHEN cnt >= 10 AND rn > cnt * 0.1 AND rn <= cnt * 0.9 THEN net_bps END),
        AVG(net_bps)
    ), 1) AS net_bps,
    ROUND(AVG(load1), 2) AS load1
FROM ranked
GROUP BY node_name, hour_of_day, day_of_week
`

const AggregateAnomTrainSQL = `
SELECT
    node_name,
    HOUR(MAX(recorded_at)) AS hour_of_day,
    ROUND(AVG(cpu_usage_percent), 2) AS cpu_usage_percent,
    ROUND(AVG(mem_usage_percent), 2) AS mem_usage_percent,
    ROUND(AVG(disk_usage_percent), 2) AS disk_usage_percent,
    ROUND(AVG(net_in_bytes_sec + net_out_bytes_sec), 1) AS net_bps,
    ROUND(AVG(COALESCE(load1, 0)), 2) AS load1,
    ROUND(AVG(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms ELSE 0 END)) AS rtt_ms
FROM vm_telemetry
WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL ? DAY
  AND status = 'ONLINE'
  AND logs_ok IS NOT NULL
GROUP BY node_name, FLOOR(UNIX_TIMESTAMP(recorded_at) / 1800)
ORDER BY MAX(recorded_at) DESC
LIMIT 4000
`

const LatestNodeSnapshotSQL = `
WITH recent AS (
    SELECT
        node_name, cpu_usage_percent, mem_usage_percent, disk_usage_percent,
        (net_in_bytes_sec + net_out_bytes_sec) AS net_bps,
        net_in_bytes_sec, COALESCE(load1, 0) AS load1, rtt_ms,
        COALESCE(cpu_steal, 0) AS cpu_steal,
        COALESCE(swap_pct, 0) AS swap_pct,
        COALESCE(net_err_sec, 0) AS net_err_sec,
        COALESCE(failed_units, 0) AS failed_units,
        ROW_NUMBER() OVER (PARTITION BY node_name ORDER BY id DESC) AS rn
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL 2 HOUR
      AND status = 'ONLINE'
)
SELECT node_name, cpu_usage_percent, mem_usage_percent, disk_usage_percent,
       net_bps, net_in_bytes_sec, load1, rtt_ms,
       cpu_steal, swap_pct, net_err_sec, failed_units
FROM recent WHERE rn = 1 ORDER BY node_name ASC
`

const PredInRTTDDL = `CREATE TABLE modo_ml_pred_in (
    id INT AUTO_INCREMENT PRIMARY KEY, node_name VARCHAR(32) NOT NULL,
    horizon_h TINYINT UNSIGNED NOT NULL, hour_of_day TINYINT NOT NULL,
    day_of_week TINYINT NOT NULL, cpu_usage_percent FLOAT NOT NULL,
    mem_usage_percent FLOAT NOT NULL, net_in_mb DECIMAL(18,2) NOT NULL)`

const PredInNetDDL = `CREATE TABLE modo_ml_pred_in (
    id INT AUTO_INCREMENT PRIMARY KEY, node_name VARCHAR(32) NOT NULL,
    horizon_h TINYINT UNSIGNED NOT NULL, hour_of_day TINYINT UNSIGNED NOT NULL,
    day_of_week TINYINT UNSIGNED NOT NULL, cpu_usage_percent FLOAT NOT NULL,
    mem_usage_percent FLOAT NOT NULL, disk_usage_percent FLOAT NOT NULL, load1 FLOAT NOT NULL)`

const PredInMemDDL = `CREATE TABLE modo_ml_pred_in (
    id INT AUTO_INCREMENT PRIMARY KEY, node_name VARCHAR(32) NOT NULL,
    horizon_h TINYINT UNSIGNED NOT NULL, hour_of_day TINYINT UNSIGNED NOT NULL,
    day_of_week TINYINT UNSIGNED NOT NULL, cpu_usage_percent FLOAT NOT NULL,
    disk_usage_percent FLOAT NOT NULL, net_bps DOUBLE NOT NULL, load1 FLOAT NOT NULL)`

const PredInAnomDDL = `CREATE TABLE modo_ml_pred_in (
    id INT AUTO_INCREMENT PRIMARY KEY, node_name VARCHAR(32) NOT NULL,
    hour_of_day TINYINT UNSIGNED NOT NULL, cpu_usage_percent FLOAT NOT NULL,
    mem_usage_percent FLOAT NOT NULL, disk_usage_percent FLOAT NOT NULL,
    net_bps DOUBLE NOT NULL, load1 FLOAT NOT NULL, rtt_ms INT NOT NULL)`
