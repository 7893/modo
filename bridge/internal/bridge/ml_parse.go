package bridge

import (
	"encoding/json"
	"fmt"
	"math"
	"strings"
	"time"
)

// MySQLDOW returns MySQL DAYOFWEEK (1=Sun .. 7=Sat) for a UTC timestamp.
func MySQLDOW(dt time.Time) int {
	return int(dt.UTC().Weekday()) + 1
}

// BuildHorizonSlots builds current (0h) plus +1h..+6h UTC forecast slots.
func BuildHorizonSlots(nowUTC time.Time) []HorizonSlot {
	base := nowUTC.UTC().Truncate(time.Hour)
	slots := make([]HorizonSlot, 0, 7)
	for h := 0; h <= 6; h++ {
		t := base.Add(time.Duration(h) * time.Hour)
		slots = append(slots, HorizonSlot{
			H:         h,
			TargetTS:  t.Format("2006-01-02 15:04:05"),
			HourOfDay: t.Hour(),
			DayOfWeek: MySQLDOW(t),
		})
	}
	return slots
}

func decodeMLJSON(raw any) map[string]any {
	if raw == nil {
		return nil
	}
	switch v := raw.(type) {
	case map[string]any:
		return v
	case []byte:
		var out map[string]any
		if json.Unmarshal(v, &out) == nil {
			return out
		}
	case string:
		var out map[string]any
		if json.Unmarshal([]byte(v), &out) == nil {
			return out
		}
	}
	return nil
}

func normalizeScanVal(v any) any {
	if b, ok := v.([]byte); ok {
		return string(b)
	}
	return v
}

// ParseRegressionResult extracts numeric regression prediction from ML_PREDICT_TABLE output.
func ParseRegressionResult(prediction any, mlResults any, targetCol string) (float64, bool) {
	raw := normalizeScanVal(prediction)
	if raw == nil && mlResults != nil {
		if res := decodeMLJSON(mlResults); res != nil {
			if preds, ok := res["predictions"].(map[string]any); ok {
				if v, exists := preds[targetCol]; exists {
					raw = v
				}
			}
			if raw == nil {
				raw = res["Prediction"]
			}
		}
	}
	if raw == nil {
		return 0, false
	}
	f, ok := toFloat(raw)
	if !ok {
		return 0, false
	}
	return f, true
}

// ParseAnomalyResult extracts (is_anomaly, score 0..1) from HeatWave anomaly_detection output.
func ParseAnomalyResult(prediction any, mlResults any) (bool, float64) {
	flagged := false
	score := 0.0
	if p := normalizeScanVal(prediction); p != nil {
		s := strings.ToLower(strings.TrimSpace(fmt.Sprint(p)))
		flagged = s == "1" || s == "true" || s == "anomaly"
	}
	if res := decodeMLJSON(mlResults); res != nil {
		if preds, ok := res["predictions"].(map[string]any); ok {
			if v, exists := preds["is_anomaly"]; exists {
				if f, ok := toFloat(v); ok {
					flagged = int(math.Round(f)) != 0
				}
			}
		}
		if probs, ok := res["probabilities"].(map[string]any); ok {
			if v, exists := probs["anomaly"]; exists {
				if f, ok := toFloat(v); ok {
					score = f
				} else if flagged {
					score = 1.0
				}
			} else if v, exists := probs["normal"]; exists {
				if f, ok := toFloat(v); ok {
					score = clamp(1.0-f, 0, 1)
				} else if flagged {
					score = 1.0
				}
			}
		}
	}
	if score == 0.0 && flagged {
		score = 0.85
	}
	return flagged, roundDigits(clamp(score, 0, 1), 3)
}

type baseLookup struct {
	exact  map[string]float64
	byHour map[string][]float64
	byNode map[string][]float64
}

func newBaseLookup() *baseLookup {
	return &baseLookup{
		exact:  make(map[string]float64),
		byHour: make(map[string][]float64),
		byNode: make(map[string][]float64),
	}
}

func (b *baseLookup) add(node string, dow, hour int, val float64) {
	if math.IsNaN(val) || math.IsInf(val, 0) || val < 0 {
		return
	}
	nm := strings.ToLower(node)
	b.exact[fmt.Sprintf("%s:%d:%d", nm, dow, hour)] = val
	hk := fmt.Sprintf("%s:%d", nm, hour)
	b.byHour[hk] = append(b.byHour[hk], val)
	b.byNode[nm] = append(b.byNode[nm], val)
}

func (b *baseLookup) get(node string, dow, hour int) *float64 {
	if v, ok := b.exact[fmt.Sprintf("%s:%d:%d", node, dow, hour)]; ok {
		return &v
	}
	if vals := b.byHour[fmt.Sprintf("%s:%d", node, hour)]; len(vals) > 0 {
		v := avgFloat(vals)
		return &v
	}
	if vals := b.byNode[node]; len(vals) > 0 {
		v := avgFloat(vals)
		return &v
	}
	return nil
}

func avgFloat(vals []float64) float64 {
	var sum float64
	for _, v := range vals {
		sum += v
	}
	return sum / float64(len(vals))
}

func summarizeDeviations(s nodeSnapshot, bRTT, bNet, bMem *float64) string {
	var notes []string
	if s.rttMs.Valid && s.rttMs.Int64 > 0 && bRTT != nil && *bRTT > 0 &&
		float64(s.rttMs.Int64) > *bRTT*1.35 && (float64(s.rttMs.Int64)-*bRTT) > 20 {
		notes = append(notes, fmt.Sprintf("RTT +%d%%", int((float64(s.rttMs.Int64)/(*bRTT)-1)*100)))
	}
	if bNet != nil && *bNet > 10_000 && s.netBps > *bNet*2.5 {
		notes = append(notes, fmt.Sprintf("NET %.1fx", s.netBps/(*bNet)))
	}
	if bMem != nil && (s.mem-*bMem) >= 12 {
		notes = append(notes, fmt.Sprintf("MEM +%d%%", int(s.mem-*bMem)))
	}
	if s.cpu >= 85 {
		notes = append(notes, fmt.Sprintf("CPU %d%%", int(s.cpu)))
	}
	if s.cpuSteal >= 15 {
		notes = append(notes, fmt.Sprintf("STEAL %d%%", int(s.cpuSteal)))
	}
	if s.swapPct >= 50 {
		notes = append(notes, fmt.Sprintf("SWAP %d%%", int(s.swapPct)))
	}
	if s.netErrSec >= 5 {
		notes = append(notes, "NET ERR")
	}
	if s.failedUnits > 0 {
		notes = append(notes, fmt.Sprintf("%d FAILED UNIT", s.failedUnits))
	}
	if len(notes) > 3 {
		notes = notes[:3]
	}
	if len(notes) == 0 {
		return "Multi-metric drift"
	}
	return strings.Join(notes, " · ")
}

func boolToInt(b bool) int {
	if b {
		return 1
	}
	return 0
}
