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
    cpu_iowait FLOAT DEFAULT NULL,
    cpu_steal FLOAT DEFAULT NULL,
    load5 FLOAT DEFAULT NULL,
    load15 FLOAT DEFAULT NULL,
    swap_pct FLOAT DEFAULT NULL,
    tcp_conns INT DEFAULT NULL,
    net_err_sec FLOAT DEFAULT NULL,
    disk_read_bps BIGINT DEFAULT NULL,
    disk_write_bps BIGINT DEFAULT NULL,
    failed_units SMALLINT DEFAULT NULL,
    INDEX idx_node_time (node_name, recorded_at),
    INDEX idx_recorded_at (recorded_at)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS node_inventory (
    node_name VARCHAR(32) NOT NULL PRIMARY KEY,
    os_name VARCHAR(64) NOT NULL DEFAULT '',
    kernel VARCHAR(64) NOT NULL DEFAULT '',
    arch VARCHAR(32) NOT NULL DEFAULT '',
    cpu_cores SMALLINT UNSIGNED DEFAULT NULL,
    mem_total_bytes BIGINT DEFAULT NULL,
    disk_total_gb FLOAT DEFAULT NULL,
    boot_at TIMESTAMP NULL DEFAULT NULL,
    updated_at TIMESTAMP NOT NULL DEFAULT CURRENT_TIMESTAMP ON UPDATE CURRENT_TIMESTAMP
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

CREATE TABLE IF NOT EXISTS vm_telemetry_hourly (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    node_name VARCHAR(32) NOT NULL,
    hour_bucket DATETIME NOT NULL,
    sample_count INT NOT NULL,
    online_count INT NOT NULL,
    online_ratio DECIMAL(5,4) GENERATED ALWAYS AS (online_count / sample_count) STORED,
    cpu_avg DECIMAL(5,2) DEFAULT NULL,
    cpu_max DECIMAL(5,2) DEFAULT NULL,
    cpu_min DECIMAL(5,2) DEFAULT NULL,
    cpu_stddev DECIMAL(5,2) DEFAULT NULL,
    mem_avg DECIMAL(5,2) DEFAULT NULL,
    mem_max DECIMAL(5,2) DEFAULT NULL,
    disk_avg DECIMAL(5,2) DEFAULT NULL,
    disk_max DECIMAL(5,2) DEFAULT NULL,
    latency_avg INT DEFAULT NULL,
    latency_max INT DEFAULT NULL,
    latency_p95 INT DEFAULT NULL,
    cpu_distribution JSON DEFAULT NULL,
    hourly_trend JSON DEFAULT NULL,
    UNIQUE KEY uk_node_hour (node_name, hour_bucket),
    INDEX idx_hour (hour_bucket)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;

CREATE TABLE IF NOT EXISTS vm_telemetry_daily (
    id BIGINT AUTO_INCREMENT PRIMARY KEY,
    node_name VARCHAR(32) NOT NULL,
    day_bucket DATE NOT NULL,
    sample_count INT NOT NULL,
    online_ratio DECIMAL(5,4) DEFAULT NULL,
    cpu_avg DECIMAL(5,2) DEFAULT NULL,
    cpu_max DECIMAL(5,2) DEFAULT NULL,
    cpu_p95 DECIMAL(5,2) DEFAULT NULL,
    mem_avg DECIMAL(5,2) DEFAULT NULL,
    mem_max DECIMAL(5,2) DEFAULT NULL,
    disk_avg DECIMAL(5,2) DEFAULT NULL,
    disk_max DECIMAL(5,2) DEFAULT NULL,
    latency_avg INT DEFAULT NULL,
    latency_max INT DEFAULT NULL,
    anomaly_count INT DEFAULT 0,
    daily_summary JSON DEFAULT NULL,
    UNIQUE KEY uk_node_day (node_name, day_bucket),
    INDEX idx_day (day_bucket)
) ENGINE=InnoDB DEFAULT CHARSET=utf8mb4 COLLATE=utf8mb4_unicode_ci;
