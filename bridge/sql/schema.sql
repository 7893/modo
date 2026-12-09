-- MODO reference schema for Oracle MySQL HeatWave (UTC session timezone).
-- Safe to run on fresh installations; does not drop or alter existing data.

CREATE TABLE IF NOT EXISTS vm_telemetry (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    node_name VARCHAR(32) NOT NULL,
    host_ip VARCHAR(64) NOT NULL DEFAULT '',
    region VARCHAR(32) NOT NULL DEFAULT '',
    cpu_usage_percent FLOAT DEFAULT NULL,
    mem_total_bytes BIGINT NOT NULL DEFAULT 0,
    mem_available_bytes BIGINT NOT NULL DEFAULT 0,
    mem_usage_percent FLOAT NOT NULL DEFAULT 0.0,
    disk_usage_percent FLOAT NOT NULL DEFAULT 0.0,
    net_in_bytes_sec BIGINT NOT NULL DEFAULT 0,
    net_out_bytes_sec BIGINT NOT NULL DEFAULT 0,
    scrape_duration_ms INT NOT NULL DEFAULT 0,
    rtt_ms INT DEFAULT NULL,
    status VARCHAR(16) NOT NULL DEFAULT 'ONLINE',
    recorded_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    load1 FLOAT DEFAULT NULL,
    uptime_s BIGINT DEFAULT NULL,
    disk_total_gb FLOAT DEFAULT NULL,
    disk_used_gb FLOAT DEFAULT NULL,
    logs_ok TINYINT DEFAULT NULL,
    log_events INT DEFAULT NULL,
    INDEX idx_node_time (node_name, recorded_at),
    INDEX idx_recorded_at (recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS latency_forecast_train (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    node_name VARCHAR(32) NOT NULL,
    hour_of_day TINYINT UNSIGNED NOT NULL,
    day_of_week TINYINT UNSIGNED NOT NULL,
    cpu_usage_percent FLOAT NOT NULL DEFAULT 0.0,
    mem_usage_percent FLOAT NOT NULL DEFAULT 0.0,
    net_in_mb FLOAT NOT NULL DEFAULT 0.0,
    scrape_duration_ms INT NOT NULL,
    INDEX idx_latency_node_time (node_name, day_of_week, hour_of_day)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS modo_ml_metric_train (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS modo_ml_anom_train (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS modo_metric_forecasts (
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
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS modo_ml_anomalies (
    node_name VARCHAR(32) NOT NULL,
    is_anomaly TINYINT(1) NOT NULL DEFAULT 0,
    anomaly_score DOUBLE NOT NULL DEFAULT 0.0,
    engine VARCHAR(32) NOT NULL,
    summary VARCHAR(128) NOT NULL DEFAULT '',
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP,
    PRIMARY KEY (node_name)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
