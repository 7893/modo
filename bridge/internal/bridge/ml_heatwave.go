package bridge

import (
	"context"
	"database/sql"
	"encoding/json"
	"fmt"
	"log"
	"strings"
	"time"
)

func modelExists(ctx context.Context, conn *sql.Conn, mlSchema, handle, trainTable string) bool {
	query := fmt.Sprintf(
		"SELECT COUNT(*) FROM `%s`.MODEL_CATALOG WHERE model_handle = ? AND model_type IS NOT NULL AND REPLACE(train_table_name, '`', '') = ?",
		mlSchema,
	)
	var count int
	if err := conn.QueryRowContext(ctx, query, handle, trainTable).Scan(&count); err != nil {
		return false
	}
	return count > 0
}

func trainModel(
	ctx context.Context,
	conn *sql.Conn,
	mlSchema, trainTable string,
	targetCol any,
	optionsJSON, handle string,
) error {
	_, _ = conn.ExecContext(ctx, "CALL sys.ML_MODEL_UNLOAD(?)", handle)
	delSQL := fmt.Sprintf("DELETE FROM `%s`.MODEL_CATALOG WHERE model_handle = ?", mlSchema)
	_, _ = conn.ExecContext(ctx, delSQL, handle)
	t0 := time.Now()
	if _, err := conn.ExecContext(ctx, "SET @ml_h = ?", handle); err != nil {
		return err
	}
	if _, err := conn.ExecContext(ctx, "CALL sys.ML_TRAIN(?, ?, ?, @ml_h)", trainTable, targetCol, optionsJSON); err != nil {
		return err
	}
	log.Printf("[INFO] Trained HeatWave ML model %s in %.1fs", handle, time.Since(t0).Seconds())
	return nil
}

func ensureModelReady(
	ctx context.Context,
	conn *sql.Conn,
	mlSchema, trainTable string,
	targetCol any,
	optionsJSON, handle string,
	retrain bool,
) error {
	trained := retrain || !modelExists(ctx, conn, mlSchema, handle, trainTable)
	if trained {
		if err := trainModel(ctx, conn, mlSchema, trainTable, targetCol, optionsJSON, handle); err != nil {
			return err
		}
	}
	if _, err := conn.ExecContext(ctx, "CALL sys.ML_MODEL_LOAD(?, NULL)", handle); err != nil {
		if strings.Contains(strings.ToLower(err.Error()), "already loaded") {
			return nil
		}
		if trained {
			return err
		}
		log.Printf("[WARN] ML_MODEL_LOAD failed for %s (%v); retraining on %s", handle, err, trainTable)
		if err := trainModel(ctx, conn, mlSchema, trainTable, targetCol, optionsJSON, handle); err != nil {
			return err
		}
		if _, err := conn.ExecContext(ctx, "CALL sys.ML_MODEL_LOAD(?, NULL)", handle); err != nil {
			return err
		}
	}
	return nil
}

func predictRegression(
	ctx context.Context,
	conn *sql.Conn,
	database, handle, targetCol, ddl, insertPrefix string,
	cols int,
	rows [][]any,
) (map[nodeHorizonKey]float64, error) {
	if _, err := conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_out"); err != nil {
		return nil, err
	}
	if _, err := conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_in"); err != nil {
		return nil, err
	}
	if _, err := conn.ExecContext(ctx, ddl); err != nil {
		return nil, err
	}
	defer func() {
		_, _ = conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_out")
		_, _ = conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_in")
	}()

	if err := ExecBatchedInsert(ctx, conn.ExecContext, insertPrefix, "", cols, rows, 500); err != nil {
		return nil, err
	}
	inTable := database + ".modo_ml_pred_in"
	outTable := database + ".modo_ml_pred_out"
	if _, err := conn.ExecContext(ctx, "CALL sys.ML_PREDICT_TABLE(?, ?, ?, NULL)", inTable, handle, outTable); err != nil {
		return nil, err
	}
	qRows, err := conn.QueryContext(ctx, "SELECT node_name, horizon_h, Prediction, ml_results FROM modo_ml_pred_out")
	if err != nil {
		return nil, err
	}
	defer qRows.Close()
	out := make(map[nodeHorizonKey]float64)
	for qRows.Next() {
		var (
			node      string
			h         int
			pred      any
			mlResults any
		)
		if err := qRows.Scan(&node, &h, &pred, &mlResults); err != nil {
			return nil, err
		}
		if val, ok := ParseRegressionResult(pred, mlResults, targetCol); ok {
			out[nodeHorizonKey{node: strings.ToLower(node), h: h}] = val
		}
	}
	return out, qRows.Err()
}

func predictAnomalies(
	ctx context.Context,
	conn *sql.Conn,
	database string,
	nowHour int,
	snaps []nodeSnapshot,
) (map[string]anomalyPred, error) {
	if _, err := conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_out"); err != nil {
		return nil, err
	}
	if _, err := conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_in"); err != nil {
		return nil, err
	}
	if _, err := conn.ExecContext(ctx, PredInAnomDDL); err != nil {
		return nil, err
	}
	defer func() {
		_, _ = conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_out")
		_, _ = conn.ExecContext(ctx, "DROP TABLE IF EXISTS modo_ml_pred_in")
	}()

	batch := make([][]any, 0, len(snaps))
	for _, s := range snaps {
		rtt := int64(0)
		if s.rttMs.Valid {
			rtt = s.rttMs.Int64
		}
		batch = append(batch, []any{
			s.nodeName, nowHour, s.cpu, s.mem, s.disk, s.netBps, s.load1, rtt,
		})
	}
	const insertPrefix = "INSERT INTO modo_ml_pred_in (node_name,hour_of_day,cpu_usage_percent,mem_usage_percent,disk_usage_percent,net_bps,load1,rtt_ms) VALUES "
	if err := ExecBatchedInsert(ctx, conn.ExecContext, insertPrefix, "", 8, batch, 500); err != nil {
		return nil, err
	}
	opts, _ := json.Marshal(map[string]any{"threshold": 0.65})
	inTable := database + ".modo_ml_pred_in"
	outTable := database + ".modo_ml_pred_out"
	if _, err := conn.ExecContext(ctx, "CALL sys.ML_PREDICT_TABLE(?, ?, ?, ?)", inTable, AnomModel, outTable, string(opts)); err != nil {
		return nil, err
	}
	qRows, err := conn.QueryContext(ctx, "SELECT node_name, Prediction, ml_results FROM modo_ml_pred_out")
	if err != nil {
		return nil, err
	}
	defer qRows.Close()
	out := make(map[string]anomalyPred)
	for qRows.Next() {
		var (
			node      string
			pred      any
			mlResults any
		)
		if err := qRows.Scan(&node, &pred, &mlResults); err != nil {
			return nil, err
		}
		flagged, score := ParseAnomalyResult(pred, mlResults)
		out[strings.ToLower(node)] = anomalyPred{flagged: flagged, score: score}
	}
	return out, qRows.Err()
}
