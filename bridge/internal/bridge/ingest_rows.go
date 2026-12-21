package bridge

import (
	"math"
	"time"
)

const InsertTelemetryPrefix = `INSERT INTO vm_telemetry (
    node_name, host_ip, region, cpu_usage_percent,
    mem_total_bytes, mem_available_bytes, mem_usage_percent,
    disk_usage_percent, net_in_bytes_sec, net_out_bytes_sec,
    scrape_duration_ms, rtt_ms, status,
    load1, uptime_s, disk_total_gb, disk_used_gb, logs_ok, log_events,
    cpu_iowait, cpu_steal, load5, load15, swap_pct,
    tcp_conns, net_err_sec, disk_read_bps, disk_write_bps, failed_units
) VALUES `

const UpsertInventoryPrefix = `INSERT INTO node_inventory (
    node_name, os_name, kernel, arch, cpu_cores,
    mem_total_bytes, disk_total_gb, boot_at, updated_at
) VALUES `

const UpsertInventorySuffix = ` AS nr
ON DUPLICATE KEY UPDATE
    os_name = nr.os_name,
    kernel = nr.kernel,
    arch = nr.arch,
    cpu_cores = nr.cpu_cores,
    mem_total_bytes = nr.mem_total_bytes,
    disk_total_gb = nr.disk_total_gb,
    boot_at = nr.boot_at,
    updated_at = UTC_TIMESTAMP()`

// TelemetryRow represents one normalized vm_telemetry database row.
type TelemetryRow struct {
	NodeName          string
	HostIP            string
	Region            string
	CPUUsagePercent   float64
	MemTotalBytes     int64
	MemAvailableBytes int64
	MemUsagePercent   float64
	DiskUsagePercent  float64
	NetInBytesSec     int64
	NetOutBytesSec    int64
	ScrapeDurationMs  int64
	RTTMs             *int64
	Status            string
	Load1             float64
	UptimeS           int64
	DiskTotalGB       float64
	DiskUsedGB        float64
	LogsOK            int
	LogEvents         int64
	CPUIOWait         *float64
	CPUSteal          *float64
	Load5             *float64
	Load15            *float64
	SwapPct           *float64
	TCPConns          *int64
	NetErrSec         *float64
	DiskReadBps       *int64
	DiskWriteBps      *int64
	FailedUnits       *int64
}

// SQLArgs returns positional SQL arguments matching InsertTelemetryPrefix.
func (r TelemetryRow) SQLArgs() []any {
	return []any{
		r.NodeName, r.HostIP, r.Region, r.CPUUsagePercent,
		r.MemTotalBytes, r.MemAvailableBytes, r.MemUsagePercent,
		r.DiskUsagePercent, r.NetInBytesSec, r.NetOutBytesSec,
		r.ScrapeDurationMs, nullableInt64(r.RTTMs), r.Status,
		r.Load1, r.UptimeS, r.DiskTotalGB, r.DiskUsedGB, r.LogsOK, r.LogEvents,
		nullableFloat64(r.CPUIOWait), nullableFloat64(r.CPUSteal),
		nullableFloat64(r.Load5), nullableFloat64(r.Load15),
		nullableFloat64(r.SwapPct), nullableInt64(r.TCPConns),
		nullableFloat64(r.NetErrSec), nullableInt64(r.DiskReadBps),
		nullableInt64(r.DiskWriteBps), nullableInt64(r.FailedUnits),
	}
}

// InventoryRow represents one normalized node_inventory upsert row.
type InventoryRow struct {
	NodeName      string
	OSName        string
	Kernel        string
	Arch          string
	CPUCores      *int64
	MemTotalBytes *int64
	DiskTotalGB   *float64
	BootAt        *string
}

// SQLArgs returns positional SQL arguments matching UpsertInventoryPrefix.
func (r InventoryRow) SQLArgs() []any {
	return []any{
		r.NodeName, r.OSName, r.Kernel, r.Arch, nullableInt64(r.CPUCores),
		nullableInt64(r.MemTotalBytes), nullableFloat64(r.DiskTotalGB), nullableString(r.BootAt),
	}
}

// BuildTelemetryRows updates log activity first, then normalizes metrics events into SQL rows.
func BuildTelemetryRows(
	events []map[string]any,
	tracker *LogActivityTracker,
	regionMap map[string]string,
	now float64,
) []TelemetryRow {
	ts := nowSeconds(now)
	var metricEvents []map[string]any
	for _, ev := range events {
		vm := strField(ev, "vm")
		if !VMNameRe.MatchString(vm) {
			continue
		}
		switch strField(ev, "source") {
		case "log_activity":
			tracker.Record(vm, nonnegInt(ev["log_count"], 0), ts)
		case "metrics":
			metricEvents = append(metricEvents, ev)
		}
	}

	rows := make([]TelemetryRow, 0, len(metricEvents))
	for _, ev := range metricEvents {
		vm := strField(ev, "vm")
		logsOK, logEvents := tracker.Snapshot(vm, ts)
		rtt := optionalRTT(ev["rtt_ms"])
		scrapeMs := int64(0)
		if rtt != nil {
			scrapeMs = *rtt
		}
		rows = append(rows, TelemetryRow{
			NodeName:          vm,
			HostIP:            "",
			Region:            regionMap[vm],
			CPUUsagePercent:   roundDigits(clamp(finiteFloat(ev["cpu"], 0), 0, 100), 2),
			MemTotalBytes:     nonnegInt(ev["mem_total_bytes"], 0),
			MemAvailableBytes: nonnegInt(ev["mem_avail_bytes"], 0),
			MemUsagePercent:   roundDigits(clamp(finiteFloat(ev["mem"], 0), 0, 100), 2),
			DiskUsagePercent:  roundDigits(clamp(finiteFloat(ev["disk"], 0), 0, 100), 2),
			NetInBytesSec:     nonnegInt(ev["rx_bps"], 0),
			NetOutBytesSec:    nonnegInt(ev["tx_bps"], 0),
			ScrapeDurationMs:  scrapeMs,
			RTTMs:             rtt,
			Status:            "ONLINE",
			Load1:             roundDigits(max(0.0, finiteFloat(ev["load1"], 0)), 2),
			UptimeS:           nonnegInt(ev["uptime_s"], 0),
			DiskTotalGB:       roundDigits(max(0.0, finiteFloat(ev["disk_total_gb"], 0)), 2),
			DiskUsedGB:        roundDigits(max(0.0, finiteFloat(ev["disk_used_gb"], 0)), 2),
			LogsOK:            logsOK,
			LogEvents:         logEvents,
			CPUIOWait:         optionalFloat(ev["cpu_iowait"], 0, 100, 2),
			CPUSteal:          optionalFloat(ev["cpu_steal"], 0, 100, 2),
			Load5:             optionalFloat(ev["load5"], 0, 1000, 2),
			Load15:            optionalFloat(ev["load15"], 0, 1000, 2),
			SwapPct:           optionalFloat(ev["swap_pct"], 0, 100, 2),
			TCPConns:          optionalInt(ev["tcp_conns"], 0, 1_000_000),
			NetErrSec:         optionalFloat(ev["net_err_sec"], 0, 1e9, 2),
			DiskReadBps:       optionalInt(ev["disk_read_bps"], 0, 1_000_000_000_000_000),
			DiskWriteBps:      optionalInt(ev["disk_write_bps"], 0, 1_000_000_000_000_000),
			FailedUnits:       optionalInt(ev["failed_units"], 0, 10_000),
		})
	}
	return rows
}

// BuildInventoryRows extracts throttled node_inventory upsert rows from metrics events.
func BuildInventoryRows(
	events []map[string]any,
	cache *NodeInventoryCache,
	now float64,
) []InventoryRow {
	ts := nowSeconds(now)
	sec, frac := math.Modf(ts)
	nowDT := time.Unix(int64(sec), int64(frac*1e9)).UTC()
	var rows []InventoryRow
	for _, ev := range events {
		if strField(ev, "source") != "metrics" {
			continue
		}
		vm := strField(ev, "vm")
		if !VMNameRe.MatchString(vm) {
			continue
		}
		osName := cleanStr(ev["os"], 64)
		kernel := cleanStr(ev["kernel"], 64)
		arch := cleanStr(ev["arch"], 32)
		cores := optionalInt(ev["cores"], 1, 4096)
		if osName == "" && kernel == "" && arch == "" && cores == nil {
			continue
		}
		var bootAt *string
		if uptimeS := nonnegInt(ev["uptime_s"], 0); uptimeS > 0 {
			s := nowDT.Add(-time.Duration(uptimeS) * time.Second).Format("2006-01-02 15:04:05")
			bootAt = &s
		}
		var memTotal *int64
		if m := nonnegInt(ev["mem_total_bytes"], 0); m > 0 {
			memTotal = &m
		}
		row := InventoryRow{
			NodeName:      vm,
			OSName:        osName,
			Kernel:        kernel,
			Arch:          arch,
			CPUCores:      cores,
			MemTotalBytes: memTotal,
			DiskTotalGB:   optionalFloat(ev["disk_total_gb"], 0, 1e7, 2),
			BootAt:        bootAt,
		}
		if cache.ShouldUpsert(row, ts) {
			rows = append(rows, row)
		}
	}
	return rows
}
