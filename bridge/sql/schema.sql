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
