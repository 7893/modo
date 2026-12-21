package bridge

const AggregateForecastSQL = `
WITH ranked AS (
    SELECT
        node_name,
        HOUR(recorded_at)      AS hour_of_day,
        DAYOFWEEK(recorded_at) AS day_of_week,
        cpu_usage_percent,
        mem_usage_percent,
        CASE WHEN logs_ok IS NOT NULL THEN net_in_bytes_sec END AS net_in_bytes_sec,
        rtt_ms                 AS target_latency,
        ROW_NUMBER() OVER (
            PARTITION BY node_name, HOUR(recorded_at), DAYOFWEEK(recorded_at)
            ORDER BY rtt_ms
        ) AS rn,
        COUNT(*) OVER (
            PARTITION BY node_name, HOUR(recorded_at), DAYOFWEEK(recorded_at)
        ) AS cnt
    FROM vm_telemetry
    WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL ? DAY
      AND status = 'ONLINE'
      AND rtt_ms IS NOT NULL
      AND rtt_ms > 0
)
SELECT
    node_name,
    hour_of_day,
    day_of_week,
    ROUND(AVG(cpu_usage_percent), 2)            AS cpu_usage_percent,
    ROUND(AVG(mem_usage_percent), 2)            AS mem_usage_percent,
    ROUND(AVG(net_in_bytes_sec) / 1000000.0, 2) AS net_in_mb,
    ROUND(
        COALESCE(
            AVG(CASE WHEN cnt >= 10
                      AND rn >  cnt * 0.1
                      AND rn <= cnt * 0.9
                     THEN target_latency END),
            AVG(target_latency)
        )
    )                                           AS latency_ms
FROM ranked
GROUP BY node_name, hour_of_day, day_of_week
`

const RollupHourlySQL = `
INSERT INTO vm_telemetry_hourly (
    node_name, hour_bucket, sample_count, online_count,
    cpu_avg, cpu_max, cpu_min, cpu_stddev,
    mem_avg, mem_max, disk_avg, disk_max,
    latency_avg, latency_max, latency_p95
)
SELECT * FROM (
    WITH ranked AS (
        SELECT
            node_name,
            FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at) / 3600) * 3600) AS hour_bucket,
            status,
            cpu_usage_percent,
            mem_usage_percent,
            disk_usage_percent,
            rtt_ms,
            CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN
                ROW_NUMBER() OVER (
                    PARTITION BY node_name, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at) / 3600) * 3600),
                                 (rtt_ms IS NOT NULL AND rtt_ms >= 0)
                    ORDER BY rtt_ms
                )
            END AS rtt_rn,
            SUM(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN 1 ELSE 0 END) OVER (
                PARTITION BY node_name, FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(recorded_at) / 3600) * 3600)
            ) AS rtt_cnt
        FROM vm_telemetry
        WHERE recorded_at >= UTC_TIMESTAMP() - INTERVAL ? HOUR
          AND recorded_at < FROM_UNIXTIME(FLOOR(UNIX_TIMESTAMP(UTC_TIMESTAMP()) / 3600) * 3600)
    )
    SELECT
        node_name,
        hour_bucket,
        COUNT(*) AS sample_count,
        SUM(CASE WHEN status = 'ONLINE' THEN 1 ELSE 0 END) AS online_count,
        ROUND(AVG(cpu_usage_percent), 2) AS cpu_avg,
        ROUND(MAX(cpu_usage_percent), 2) AS cpu_max,
        ROUND(MIN(cpu_usage_percent), 2) AS cpu_min,
        ROUND(STDDEV_POP(cpu_usage_percent), 2) AS cpu_stddev,
        ROUND(AVG(mem_usage_percent), 2) AS mem_avg,
        ROUND(MAX(mem_usage_percent), 2) AS mem_max,
        ROUND(AVG(disk_usage_percent), 2) AS disk_avg,
        ROUND(MAX(disk_usage_percent), 2) AS disk_max,
        ROUND(AVG(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms END)) AS latency_avg,
        MAX(CASE WHEN rtt_ms IS NOT NULL AND rtt_ms >= 0 THEN rtt_ms END) AS latency_max,
        MAX(CASE WHEN rtt_cnt > 0 AND rtt_rn = CEIL(rtt_cnt * 0.95) THEN rtt_ms END) AS latency_p95
    FROM ranked
    GROUP BY node_name, hour_bucket
) AS nr
ON DUPLICATE KEY UPDATE
    sample_count = nr.sample_count,
    online_count = nr.online_count,
    cpu_avg = nr.cpu_avg,
    cpu_max = nr.cpu_max,
    cpu_min = nr.cpu_min,
    cpu_stddev = nr.cpu_stddev,
    mem_avg = nr.mem_avg,
    mem_max = nr.mem_max,
    disk_avg = nr.disk_avg,
    disk_max = nr.disk_max,
    latency_avg = nr.latency_avg,
    latency_max = nr.latency_max,
    latency_p95 = nr.latency_p95
`

const RollupDailySQL = `
INSERT INTO vm_telemetry_daily (
    node_name, day_bucket, sample_count, online_ratio,
    cpu_avg, cpu_max, mem_avg, mem_max,
    disk_avg, disk_max, latency_avg, latency_max
)
SELECT * FROM (
    SELECT
        node_name,
        DATE(hour_bucket) AS day_bucket,
        SUM(sample_count) AS sample_count,
        ROUND(SUM(online_count) / NULLIF(SUM(sample_count), 0), 4) AS online_ratio,
        ROUND(AVG(cpu_avg), 2) AS cpu_avg,
        ROUND(MAX(cpu_max), 2) AS cpu_max,
        ROUND(AVG(mem_avg), 2) AS mem_avg,
        ROUND(MAX(mem_max), 2) AS mem_max,
        ROUND(AVG(disk_avg), 2) AS disk_avg,
        ROUND(MAX(disk_max), 2) AS disk_max,
        ROUND(AVG(latency_avg)) AS latency_avg,
        MAX(latency_max) AS latency_max
    FROM vm_telemetry_hourly
    WHERE hour_bucket >= DATE_SUB(UTC_DATE(), INTERVAL ? DAY)
      AND hour_bucket < UTC_DATE()
    GROUP BY node_name, DATE(hour_bucket)
) AS nr
ON DUPLICATE KEY UPDATE
    sample_count = nr.sample_count,
    online_ratio = nr.online_ratio,
    cpu_avg = nr.cpu_avg,
    cpu_max = nr.cpu_max,
    mem_avg = nr.mem_avg,
    mem_max = nr.mem_max,
    disk_avg = nr.disk_avg,
    disk_max = nr.disk_max,
    latency_avg = nr.latency_avg,
    latency_max = nr.latency_max
`
