package bridge

import (
	"context"
	"database/sql"
	"fmt"
	"log"
	"os"
	"regexp"
	"time"
)

var sqlIdentRe = regexp.MustCompile(`^[A-Za-z_][A-Za-z0-9_]*$`)

// SQLExecutor is the minimal execution interface used for chunked pruning and rollups.
type SQLExecutor interface {
	ExecContext(ctx context.Context, query string, args ...any) (sql.Result, error)
}

// RollupResult reports affected rows for hourly and daily rollups.
type RollupResult struct {
	HourlyAffected int64
	DailyAffected  int64
}

// PruneResult reports deleted raw telemetry rows.
type PruneResult struct {
	DeletedRaw int64
}

// BaselineResult reports refreshed baseline and precompute summary.
type BaselineResult struct {
	BaselineRows int
	MLTrained    bool
	ForecastRows int
	AnomalyRows  int
	Engine       string
}

// ValidateSQLIdent enforces safe SQL identifiers before dynamic backtick interpolation.
func ValidateSQLIdent(value, label string) (string, error) {
	if value == "" || !sqlIdentRe.MatchString(value) {
		return "", fmt.Errorf("invalid SQL identifier for %s: %q", label, value)
	}
	return value, nil
}

// PruneTableInChunks deletes rows older than N days in bounded batches to avoid long locks.
func PruneTableInChunks(ctx context.Context, exec SQLExecutor, table string, days int, chunk int) (int64, error) {
	if _, err := ValidateSQLIdent(table, "table"); err != nil {
		return 0, err
	}
	if chunk <= 0 {
		chunk = 50_000
	}
	query := fmt.Sprintf("DELETE FROM `%s` WHERE recorded_at < UTC_TIMESTAMP() - INTERVAL ? DAY LIMIT ?", table)
	var total int64
	for {
		res, err := exec.ExecContext(ctx, query, days, chunk)
		if err != nil {
			return total, err
		}
		deleted, err := res.RowsAffected()
		if err != nil {
			return total, err
		}
		total += deleted
		if deleted < int64(chunk) {
			break
		}
	}
	return total, nil
}

// RunRollupOn executes hourly and daily rollup SQL against the provided executor.
func RunRollupOn(ctx context.Context, exec SQLExecutor, lookbackHours, lookbackDays int) (RollupResult, error) {
	hRes, err := exec.ExecContext(ctx, RollupHourlySQL, lookbackHours)
	if err != nil {
		return RollupResult{}, err
	}
	hAffected, _ := hRes.RowsAffected()
	dRes, err := exec.ExecContext(ctx, RollupDailySQL, lookbackDays)
	if err != nil {
		return RollupResult{}, err
	}
	dAffected, _ := dRes.RowsAffected()
	log.Printf("[INFO] Rolled up history (hourly_affected=%d, daily_affected=%d)", hAffected, dAffected)
	return RollupResult{HourlyAffected: hAffected, DailyAffected: dAffected}, nil
}

// RunRollup upserts completed UTC hours and days into permanent rollup tables.
func RunRollup(ctx context.Context, lookbackHours, lookbackDays int) (RollupResult, error) {
	db, conn, err := DirectConnection(ctx, 180*time.Second)
	if err != nil {
		return RollupResult{}, err
	}
	defer db.Close()
	defer conn.Close()
	return RunRollupOn(ctx, conn, lookbackHours, lookbackDays)
}

// RunPrune prunes expired rows from vm_telemetry.
func RunPrune(ctx context.Context, retentionDays int) (PruneResult, error) {
	db, conn, err := DirectConnection(ctx, 180*time.Second)
	if err != nil {
		return PruneResult{}, err
	}
	defer db.Close()
	defer conn.Close()
	deleted, err := PruneTableInChunks(ctx, conn, "vm_telemetry", retentionDays, 50_000)
	if err != nil {
		return PruneResult{}, err
	}
	log.Printf("[INFO] Pruned %d telemetry rows (>%dd)", deleted, retentionDays)
	return PruneResult{DeletedRaw: deleted}, nil
}

func resolveDBAndMLSchema() (string, string, error) {
	database := os.Getenv("MYSQL_DATABASE")
	if database == "" {
		database = "modo"
	}
	if _, err := ValidateSQLIdent(database, "MYSQL_DATABASE"); err != nil {
		return "", "", err
	}
	mysqlUser := os.Getenv("MYSQL_USER")
	mlSchema := os.Getenv("MYSQL_ML_SCHEMA")
	if mlSchema == "" && mysqlUser != "" {
		mlSchema = "ML_SCHEMA_" + mysqlUser
	}
	if mlSchema != "" {
		if _, err := ValidateSQLIdent(mlSchema, "MYSQL_ML_SCHEMA"); err != nil {
			return "", "", err
		}
	}
	return database, mlSchema, nil
}

func replaceRowsTx(
	ctx context.Context,
	conn *sql.Conn,
	deleteSQL string,
	insertPrefix string,
	insertSuffix string,
	cols int,
	batch [][]any,
) error {
	tx, err := conn.BeginTx(ctx, nil)
	if err != nil {
		return err
	}
	if _, err := tx.ExecContext(ctx, deleteSQL); err != nil {
		_ = tx.Rollback()
		return err
	}
	if err := ExecBatchedInsert(ctx, tx.ExecContext, insertPrefix, insertSuffix, cols, batch, 500); err != nil {
		_ = tx.Rollback()
		return err
	}
	return tx.Commit()
}

// RefreshForecastBaseline rebuilds latency_forecast_train and runs HeatWave/baseline precompute.
func RefreshForecastBaseline(
	ctx context.Context,
	lookbackDays int,
	trainML bool,
	precompute bool,
) (BaselineResult, error) {
	database, mlSchema, err := resolveDBAndMLSchema()
	if err != nil {
		return BaselineResult{}, err
	}
	db, conn, err := DirectConnection(ctx, 600*time.Second)
	if err != nil {
		return BaselineResult{}, err
	}
	defer db.Close()
	defer conn.Close()

	rows, err := conn.QueryContext(ctx, AggregateForecastSQL, lookbackDays)
	if err != nil {
		return BaselineResult{}, err
	}
	var batch [][]any
	for rows.Next() {
		var (
			nodeName string
			hour     int
			dow      int
			cpu      sql.NullFloat64
			mem      sql.NullFloat64
			netMB    sql.NullFloat64
			latMs    sql.NullFloat64
		)
		if err := rows.Scan(&nodeName, &hour, &dow, &cpu, &mem, &netMB, &latMs); err != nil {
			_ = rows.Close()
			return BaselineResult{}, err
		}
		batch = append(batch, []any{
			nodeName, hour, dow, cpu.Float64, mem.Float64, netMB.Float64, int64(latMs.Float64),
		})
	}
	if err := rows.Err(); err != nil {
		_ = rows.Close()
		return BaselineResult{}, err
	}
	_ = rows.Close()

	if len(batch) == 0 {
		log.Printf("[WARN] No valid rtt_ms rows found in last %d days; keeping existing baseline", lookbackDays)
		return BaselineResult{BaselineRows: 0, MLTrained: false}, nil
	}

	const insertPrefix = "INSERT INTO latency_forecast_train (node_name, hour_of_day, day_of_week, cpu_usage_percent, mem_usage_percent, net_in_mb, scrape_duration_ms) VALUES "
	if err := replaceRowsTx(ctx, conn, "DELETE FROM latency_forecast_train", insertPrefix, "", 7, batch); err != nil {
		return BaselineResult{}, err
	}
	log.Printf("[INFO] Refreshed latency_forecast_train with %d aggregated rows", len(batch))

	pre := PrecomputeResult{Engine: "statistical-baseline"}
	if precompute {
		pre, err = PrecomputeForecastsAndAnomalies(ctx, conn, database, mlSchema, lookbackDays, trainML)
		if err != nil {
			return BaselineResult{}, err
		}
	}
	return BaselineResult{
		BaselineRows: len(batch),
		MLTrained:    pre.Engine == "heatwave-ml",
		ForecastRows: pre.ForecastRows,
		AnomalyRows:  pre.AnomalyRows,
		Engine:       pre.Engine,
	}, nil
}

// RunPrecomputeOnly executes fast hourly refresh of precomputed forecasts and ML anomalies.
func RunPrecomputeOnly(ctx context.Context, lookbackDays int) (PrecomputeResult, error) {
	database, mlSchema, err := resolveDBAndMLSchema()
	if err != nil {
		return PrecomputeResult{}, err
	}
	db, conn, err := DirectConnection(ctx, 600*time.Second)
	if err != nil {
		return PrecomputeResult{}, err
	}
	defer db.Close()
	defer conn.Close()
	return PrecomputeForecastsAndAnomalies(ctx, conn, database, mlSchema, lookbackDays, false)
}
