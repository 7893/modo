package bridge

import (
	"context"
	"database/sql"
	"encoding/json"
	"strings"
)

func queryMetricTrain(ctx context.Context, conn *sql.Conn, lookbackDays int) ([]metricTrainRow, error) {
	rows, err := conn.QueryContext(ctx, AggregateMetricTrainSQL, lookbackDays)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []metricTrainRow
	for rows.Next() {
		var (
			r   metricTrainRow
			cpu sql.NullFloat64
			mem sql.NullFloat64
			dsk sql.NullFloat64
			net sql.NullFloat64
			ld1 sql.NullFloat64
		)
		if err := rows.Scan(&r.nodeName, &r.hour, &r.dow, &cpu, &mem, &dsk, &net, &ld1); err != nil {
			return nil, err
		}
		r.cpu, r.mem, r.disk, r.netBps, r.load1 = cpu.Float64, mem.Float64, dsk.Float64, net.Float64, ld1.Float64
		out = append(out, r)
	}
	return out, rows.Err()
}

func queryAnomTrain(ctx context.Context, conn *sql.Conn, days int) ([][]any, error) {
	rows, err := conn.QueryContext(ctx, AggregateAnomTrainSQL, days)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out [][]any
	for rows.Next() {
		var (
			node string
			hour int
			cpu  sql.NullFloat64
			mem  sql.NullFloat64
			dsk  sql.NullFloat64
			net  sql.NullFloat64
			ld1  sql.NullFloat64
			rtt  sql.NullFloat64
		)
		if err := rows.Scan(&node, &hour, &cpu, &mem, &dsk, &net, &ld1, &rtt); err != nil {
			return nil, err
		}
		out = append(out, []any{node, hour, cpu.Float64, mem.Float64, dsk.Float64, net.Float64, ld1.Float64, int64(rtt.Float64)})
	}
	return out, rows.Err()
}

func queryLatestSnapshots(ctx context.Context, conn *sql.Conn) ([]nodeSnapshot, error) {
	rows, err := conn.QueryContext(ctx, LatestNodeSnapshotSQL)
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	var out []nodeSnapshot
	for rows.Next() {
		var (
			s      nodeSnapshot
			cpu    sql.NullFloat64
			mem    sql.NullFloat64
			dsk    sql.NullFloat64
			net    sql.NullFloat64
			netIn  sql.NullFloat64
			ld1    sql.NullFloat64
			steal  sql.NullFloat64
			swap   sql.NullFloat64
			netErr sql.NullFloat64
			failed sql.NullInt64
		)
		if err := rows.Scan(
			&s.nodeName, &cpu, &mem, &dsk, &net, &netIn, &ld1, &s.rttMs,
			&steal, &swap, &netErr, &failed,
		); err != nil {
			return nil, err
		}
		s.cpu, s.mem, s.disk = cpu.Float64, mem.Float64, dsk.Float64
		s.netBps, s.netInBps, s.load1 = net.Float64, netIn.Float64, ld1.Float64
		s.cpuSteal, s.swapPct, s.netErrSec, s.failedUnits = steal.Float64, swap.Float64, netErr.Float64, failed.Int64
		out = append(out, s)
	}
	return out, rows.Err()
}

func queryRTTBase(ctx context.Context, conn *sql.Conn) (*baseLookup, error) {
	rows, err := conn.QueryContext(ctx, "SELECT node_name,hour_of_day,day_of_week,scrape_duration_ms FROM latency_forecast_train WHERE scrape_duration_ms > 0")
	if err != nil {
		return nil, err
	}
	defer rows.Close()
	lookup := newBaseLookup()
	for rows.Next() {
		var (
			node string
			hour int
			dow  int
			rtt  sql.NullFloat64
		)
		if err := rows.Scan(&node, &hour, &dow, &rtt); err != nil {
			return nil, err
		}
		if rtt.Valid {
			lookup.add(node, dow, hour, rtt.Float64)
		}
	}
	return lookup, rows.Err()
}

func runHeatWavePredictions(
	ctx context.Context,
	conn *sql.Conn,
	database, mlSchema string,
	nowHour int,
	slots []HorizonSlot,
	snaps []nodeSnapshot,
	retrainML bool,
) (map[nodeHorizonKey]float64, map[nodeHorizonKey]float64, map[nodeHorizonKey]float64, map[string]anomalyPred, error) {
	regOpts, _ := json.Marshal(map[string]any{"task": "regression", "exclude_column_list": []string{"id"}})
	anomOpts, _ := json.Marshal(map[string]any{"task": "anomaly_detection", "contamination": 0.02, "exclude_column_list": []string{"id"}})

	if err := ensureModelReady(ctx, conn, mlSchema, database+".latency_forecast_train", "scrape_duration_ms", string(regOpts), RTTModel, retrainML); err != nil {
		return nil, nil, nil, nil, err
	}
	if err := ensureModelReady(ctx, conn, mlSchema, database+".modo_ml_metric_train", "net_bps", string(regOpts), NetModel, retrainML); err != nil {
		return nil, nil, nil, nil, err
	}
	if err := ensureModelReady(ctx, conn, mlSchema, database+".modo_ml_metric_train", "mem_usage_percent", string(regOpts), MemModel, retrainML); err != nil {
		return nil, nil, nil, nil, err
	}
	if err := ensureModelReady(ctx, conn, mlSchema, database+".modo_ml_anom_train", nil, string(anomOpts), AnomModel, retrainML); err != nil {
		return nil, nil, nil, nil, err
	}

	var rttIn, netIn, memIn [][]any
	for _, s := range snaps {
		for _, sl := range slots {
			if s.rttMs.Valid && s.rttMs.Int64 > 0 {
				rttIn = append(rttIn, []any{s.nodeName, sl.H, sl.HourOfDay, sl.DayOfWeek, s.cpu, s.mem, roundDigits(s.netInBps/1_000_000.0, 2)})
			}
			netIn = append(netIn, []any{s.nodeName, sl.H, sl.HourOfDay, sl.DayOfWeek, s.cpu, s.mem, s.disk, s.load1})
			memIn = append(memIn, []any{s.nodeName, sl.H, sl.HourOfDay, sl.DayOfWeek, s.cpu, s.disk, s.netBps, s.load1})
		}
	}

	rttML := map[nodeHorizonKey]float64{}
	var err error
	if len(rttIn) > 0 {
		rttML, err = predictRegression(ctx, conn, database, RTTModel, "scrape_duration_ms", PredInRTTDDL,
			"INSERT INTO modo_ml_pred_in (node_name,horizon_h,hour_of_day,day_of_week,cpu_usage_percent,mem_usage_percent,net_in_mb) VALUES ", 7, rttIn)
		if err != nil {
			return nil, nil, nil, nil, err
		}
	}
	netML, err := predictRegression(ctx, conn, database, NetModel, "net_bps", PredInNetDDL,
		"INSERT INTO modo_ml_pred_in (node_name,horizon_h,hour_of_day,day_of_week,cpu_usage_percent,mem_usage_percent,disk_usage_percent,load1) VALUES ", 8, netIn)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	memML, err := predictRegression(ctx, conn, database, MemModel, "mem_usage_percent", PredInMemDDL,
		"INSERT INTO modo_ml_pred_in (node_name,horizon_h,hour_of_day,day_of_week,cpu_usage_percent,disk_usage_percent,net_bps,load1) VALUES ", 8, memIn)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	anomML, err := predictAnomalies(ctx, conn, database, nowHour, snaps)
	if err != nil {
		return nil, nil, nil, nil, err
	}
	return rttML, netML, memML, anomML, nil
}

func replaceForecastsAndAnomalies(ctx context.Context, conn *sql.Conn, fcBatch, anomBatch [][]any) error {
	if err := replaceWithTimestampTx(ctx, conn, "DELETE FROM modo_metric_forecasts",
		"INSERT INTO modo_metric_forecasts (node_name,metric,horizon_h,target_ts,predicted_value,baseline_value,engine,updated_at) VALUES ",
		"(?,?,?,?,?,?,?,UTC_TIMESTAMP())", fcBatch); err != nil {
		return err
	}
	return replaceWithTimestampTx(ctx, conn, "DELETE FROM modo_ml_anomalies",
		"INSERT INTO modo_ml_anomalies (node_name,is_anomaly,anomaly_score,engine,summary,updated_at) VALUES ",
		"(?,?,?,?,?,UTC_TIMESTAMP())", anomBatch)
}

func replaceWithTimestampTx(
	ctx context.Context,
	conn *sql.Conn,
	deleteSQL string,
	insertPrefix string,
	rowTuple string,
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
	const chunkSize = 500
	for start := 0; start < len(batch); start += chunkSize {
		end := min(start+chunkSize, len(batch))
		sub := batch[start:end]
		var sb strings.Builder
		sb.WriteString(insertPrefix)
		var args []any
		for i, r := range sub {
			if i > 0 {
				sb.WriteByte(',')
			}
			sb.WriteString(rowTuple)
			args = append(args, r...)
		}
		if _, err := tx.ExecContext(ctx, sb.String(), args...); err != nil {
			_ = tx.Rollback()
			return err
		}
	}
	return tx.Commit()
}
