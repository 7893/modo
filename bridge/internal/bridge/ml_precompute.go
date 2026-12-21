package bridge

import (
	"context"
	"database/sql"
	"log"
	"strings"
	"time"
)

const (
	RTTModel  = "MODO_LATENCY_FORECAST"
	NetModel  = "MODO_NET_FORECAST"
	MemModel  = "MODO_MEM_FORECAST"
	AnomModel = "MODO_ANOMALY_MODEL"
)

// HorizonSlot represents one hourly UTC forecast slot (0h..+6h).
type HorizonSlot struct {
	H         int
	TargetTS  string
	HourOfDay int
	DayOfWeek int
}

// PrecomputeResult reports precomputed forecast/anomaly counts and engine.
type PrecomputeResult struct {
	ForecastRows int
	AnomalyRows  int
	Engine       string
}

type nodeHorizonKey struct {
	node string
	h    int
}

type anomalyPred struct {
	flagged bool
	score   float64
}

type nodeSnapshot struct {
	nodeName    string
	cpu         float64
	mem         float64
	disk        float64
	netBps      float64
	netInBps    float64
	load1       float64
	rttMs       sql.NullInt64
	cpuSteal    float64
	swapPct     float64
	netErrSec   float64
	failedUnits int64
}

type metricTrainRow struct {
	nodeName string
	hour     int
	dow      int
	cpu      float64
	mem      float64
	disk     float64
	netBps   float64
	load1    float64
}

// PrecomputeForecastsAndAnomalies refreshes training tables and precomputes RTT/NET/MEM +6h forecasts & anomalies.
func PrecomputeForecastsAndAnomalies(
	ctx context.Context,
	conn *sql.Conn,
	database string,
	mlSchema string,
	lookbackDays int,
	retrainML bool,
) (PrecomputeResult, error) {
	nowUTC := time.Now().UTC()
	slots := BuildHorizonSlots(nowUTC)

	for _, ddl := range MLDDLStatements {
		if _, err := conn.ExecContext(ctx, ddl); err != nil {
			return PrecomputeResult{}, err
		}
	}

	metricRows, err := queryMetricTrain(ctx, conn, lookbackDays)
	if err != nil {
		return PrecomputeResult{}, err
	}
	if len(metricRows) > 0 {
		batch := make([][]any, 0, len(metricRows))
		for _, r := range metricRows {
			batch = append(batch, []any{r.nodeName, r.hour, r.dow, r.cpu, r.mem, r.disk, r.netBps, r.load1})
		}
		const p = "INSERT INTO modo_ml_metric_train (node_name,hour_of_day,day_of_week,cpu_usage_percent,mem_usage_percent,disk_usage_percent,net_bps,load1) VALUES "
		if err := replaceRowsTx(ctx, conn, "DELETE FROM modo_ml_metric_train", p, "", 8, batch); err != nil {
			return PrecomputeResult{}, err
		}
	}

	anomBatchIn, err := queryAnomTrain(ctx, conn, min(lookbackDays, 14))
	if err != nil {
		return PrecomputeResult{}, err
	}
	if len(anomBatchIn) > 0 {
		const p = "INSERT INTO modo_ml_anom_train (node_name,hour_of_day,cpu_usage_percent,mem_usage_percent,disk_usage_percent,net_bps,load1,rtt_ms) VALUES "
		if err := replaceRowsTx(ctx, conn, "DELETE FROM modo_ml_anom_train", p, "", 8, anomBatchIn); err != nil {
			return PrecomputeResult{}, err
		}
	}

	snaps, err := queryLatestSnapshots(ctx, conn)
	if err != nil {
		return PrecomputeResult{}, err
	}
	if len(snaps) == 0 {
		return PrecomputeResult{Engine: "statistical-baseline"}, nil
	}

	rttBase, err := queryRTTBase(ctx, conn)
	if err != nil {
		return PrecomputeResult{}, err
	}
	netBase := newBaseLookup()
	memBase := newBaseLookup()
	for _, r := range metricRows {
		netBase.add(r.nodeName, r.dow, r.hour, r.netBps)
		memBase.add(r.nodeName, r.dow, r.hour, r.mem)
	}

	var statusVar, statusVal string
	mlOn := false
	if err := conn.QueryRowContext(ctx, "SHOW GLOBAL STATUS LIKE 'rapid_ml_status'").Scan(&statusVar, &statusVal); err == nil {
		mlOn = statusVal == "ON" && mlSchema != ""
	}

	rttML := map[nodeHorizonKey]float64{}
	netML := map[nodeHorizonKey]float64{}
	memML := map[nodeHorizonKey]float64{}
	anomML := map[string]anomalyPred{}
	engine := "statistical-baseline"

	if mlOn {
		if r, n, m, a, err := runHeatWavePredictions(ctx, conn, database, mlSchema, nowUTC.Hour(), slots, snaps, retrainML); err == nil {
			rttML, netML, memML, anomML = r, n, m, a
			engine = "heatwave-ml"
		} else {
			log.Printf("[WARN] HeatWave ML precompute failed; falling back to baseline: %v", err)
		}
	}

	var fcBatch [][]any
	var anomBatch [][]any
	for _, s := range snaps {
		nm := strings.ToLower(s.nodeName)
		hasRTT := s.rttMs.Valid && s.rttMs.Int64 > 0
		for _, sl := range slots {
			if hasRTT {
				b := rttBase.get(nm, sl.DayOfWeek, sl.HourOfDay)
				p, ok := rttML[nodeHorizonKey{node: nm, h: sl.H}]
				if !ok && b != nil {
					p, ok = *b, true
				}
				if ok && p > 0 {
					fcBatch = append(fcBatch, []any{nm, "rtt", sl.H, sl.TargetTS, roundDigits(max(1.0, p), 1), nullableFloat64(b), engine})
				}
			}
			bn := netBase.get(nm, sl.DayOfWeek, sl.HourOfDay)
			pn, okN := netML[nodeHorizonKey{node: nm, h: sl.H}]
			if !okN && bn != nil {
				pn, okN = *bn, true
			}
			if okN {
				fcBatch = append(fcBatch, []any{nm, "net", sl.H, sl.TargetTS, roundDigits(max(0.0, pn), 1), nullableFloat64(bn), engine})
			}
			bm := memBase.get(nm, sl.DayOfWeek, sl.HourOfDay)
			pm, okM := memML[nodeHorizonKey{node: nm, h: sl.H}]
			if !okM && bm != nil {
				pm, okM = *bm, true
			}
			if okM {
				fcBatch = append(fcBatch, []any{nm, "mem", sl.H, sl.TargetTS, roundDigits(clamp(pm, 0, 100), 1), nullableFloat64(bm), engine})
			}
		}

		bRTT0 := rttBase.get(nm, slots[0].DayOfWeek, slots[0].HourOfDay)
		bNet0 := netBase.get(nm, slots[0].DayOfWeek, slots[0].HourOfDay)
		bMem0 := memBase.get(nm, slots[0].DayOfWeek, slots[0].HourOfDay)
		if ap, ok := anomML[nm]; ok {
			summary := ""
			if ap.flagged {
				summary = summarizeDeviations(s, bRTT0, bNet0, bMem0)
			}
			anomBatch = append(anomBatch, []any{nm, boolToInt(ap.flagged), ap.score, "heatwave-ml", summary})
		} else {
			rttV := float64(s.rttMs.Int64)
			flagged := (bRTT0 != nil && rttV > *bRTT0*1.45 && (rttV-*bRTT0) > 25) ||
				(bMem0 != nil && (s.mem-*bMem0) > 18 && s.mem > 80) ||
				s.cpuSteal >= 20 || s.swapPct >= 60 || s.netErrSec >= 5 || s.failedUnits > 0
			score := 0.05
			summary := ""
			if flagged {
				score = 0.8
				summary = summarizeDeviations(s, bRTT0, bNet0, bMem0)
			}
			anomBatch = append(anomBatch, []any{nm, boolToInt(flagged), score, "statistical-baseline", summary})
		}
	}

	if err := replaceForecastsAndAnomalies(ctx, conn, fcBatch, anomBatch); err != nil {
		return PrecomputeResult{}, err
	}
	log.Printf("[INFO] Precomputed %d forecast rows and %d anomaly rows (%s)", len(fcBatch), len(anomBatch), engine)
	return PrecomputeResult{ForecastRows: len(fcBatch), AnomalyRows: len(anomBatch), Engine: engine}, nil
}
