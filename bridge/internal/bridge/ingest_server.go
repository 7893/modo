package bridge

import (
	"bytes"
	"compress/gzip"
	"context"
	"crypto/subtle"
	"database/sql"
	"encoding/json"
	"errors"
	"fmt"
	"io"
	"log"
	"net/http"
	"os"
	"slices"
	"strconv"
	"strings"
	"time"
)

const MaxBodyBytes = 2 * 1024 * 1024

// ErrPayloadTooLarge is returned when an encoded or decompressed payload exceeds MaxBodyBytes.
var ErrPayloadTooLarge = errors.New("payload too large")

// RowWriter persists normalized telemetry and optional inventory rows.
type RowWriter func(ctx context.Context, rows []TelemetryRow, invRows []InventoryRow) (int, error)

// LoadRegionMap loads node_name -> region lookup from JSON config if present.
func LoadRegionMap(configPath string) (map[string]string, error) {
	if configPath == "" {
		return map[string]string{}, nil
	}
	data, err := os.ReadFile(configPath)
	if err != nil {
		if os.IsNotExist(err) {
			return map[string]string{}, nil
		}
		return nil, err
	}
	var items []map[string]any
	if err := json.Unmarshal(data, &items); err != nil {
		return map[string]string{}, nil
	}
	regions := make(map[string]string, len(items))
	for _, item := range items {
		name, _ := item["name"].(string)
		if name == "" {
			continue
		}
		region := ""
		if r, ok := item["region"].(string); ok {
			region = r
		}
		if len(region) > 32 {
			region = region[:32]
		}
		regions[strings.ToLower(name)] = region
	}
	return regions, nil
}

// LoadIngestToken reads the bearer token from INGEST_TOKEN or INGEST_TOKEN_FILE.
func LoadIngestToken() string {
	if tok := strings.TrimSpace(os.Getenv("INGEST_TOKEN")); tok != "" {
		return tok
	}
	if file := strings.TrimSpace(os.Getenv("INGEST_TOKEN_FILE")); file != "" {
		if raw, err := os.ReadFile(file); err == nil {
			return strings.TrimSpace(string(raw))
		}
	}
	return ""
}

// VerifyBearer performs a constant-time bearer token comparison.
func VerifyBearer(authHeader, expectedToken string) bool {
	if expectedToken == "" || authHeader == "" {
		return false
	}
	const prefix = "Bearer "
	if !strings.HasPrefix(authHeader, prefix) {
		return false
	}
	provided := strings.TrimSpace(authHeader[len(prefix):])
	return subtle.ConstantTimeCompare([]byte(provided), []byte(expectedToken)) == 1
}

// DecodeBody decodes optional gzip request bodies with a hard decompression ceiling.
func DecodeBody(rawBody []byte, contentEncoding string, maxBytes int64) ([]byte, error) {
	enc := strings.ToLower(strings.TrimSpace(contentEncoding))
	if enc == "" || enc == "identity" {
		if int64(len(rawBody)) > maxBytes {
			return nil, ErrPayloadTooLarge
		}
		return rawBody, nil
	}
	if enc != "gzip" {
		return nil, fmt.Errorf("unsupported content-encoding: %s", enc)
	}
	gz, err := gzip.NewReader(bytes.NewReader(rawBody))
	if err != nil {
		return nil, err
	}
	defer gz.Close()
	out, err := io.ReadAll(io.LimitReader(gz, maxBytes+1))
	if err != nil {
		return nil, err
	}
	if int64(len(out)) > maxBytes {
		return nil, ErrPayloadTooLarge
	}
	return out, nil
}

func decodeJSONValue(raw []byte) (any, error) {
	dec := json.NewDecoder(bytes.NewReader(raw))
	dec.UseNumber()
	var val any
	if err := dec.Decode(&val); err != nil {
		return nil, err
	}
	var trailing any
	if err := dec.Decode(&trailing); !errors.Is(err, io.EOF) {
		return nil, errors.New("trailing JSON data")
	}
	return val, nil
}

// ParseEvents decodes a JSON array, JSON object, or NDJSON batch from Vector.
func ParseEvents(rawBody []byte) ([]map[string]any, error) {
	trimmed := bytes.TrimSpace(rawBody)
	if len(trimmed) == 0 {
		return nil, nil
	}
	if parsed, err := decodeJSONValue(trimmed); err == nil {
		switch v := parsed.(type) {
		case []any:
			out := make([]map[string]any, 0, len(v))
			for _, item := range v {
				if m, ok := item.(map[string]any); ok {
					out = append(out, m)
				}
			}
			return out, nil
		case map[string]any:
			return []map[string]any{v}, nil
		default:
			return nil, nil
		}
	}
	lines := bytes.Split(trimmed, []byte("\n"))
	events := make([]map[string]any, 0, len(lines))
	for _, line := range lines {
		line = bytes.TrimSpace(line)
		if len(line) == 0 {
			continue
		}
		item, err := decodeJSONValue(line)
		if err != nil {
			return nil, err
		}
		if m, ok := item.(map[string]any); ok {
			events = append(events, m)
		}
	}
	return events, nil
}

// InsertRows bulk-inserts normalized telemetry rows and optional inventory upserts into MySQL.
func InsertRows(ctx context.Context, rows []TelemetryRow, invRows []InventoryRow) (int, error) {
	if len(rows) == 0 && len(invRows) == 0 {
		return 0, nil
	}
	db, err := GetPool()
	if err != nil {
		return 0, err
	}
	if len(rows) > 0 {
		args := make([][]any, len(rows))
		for i, r := range rows {
			args[i] = r.SQLArgs()
		}
		if err := ExecBatchedInsert(ctx, db.ExecContext, InsertTelemetryPrefix, "", 29, args, 200); err != nil {
			return 0, err
		}
	}
	if len(invRows) > 0 {
		if err := upsertInventoryRows(ctx, db.ExecContext, invRows); err != nil {
			return 0, err
		}
	}
	return len(rows), nil
}

func upsertInventoryRows(
	ctx context.Context,
	exec func(context.Context, string, ...any) (sql.Result, error),
	invRows []InventoryRow,
) error {
	if len(invRows) == 0 {
		return nil
	}
	const chunkSize = 200
	for start := 0; start < len(invRows); start += chunkSize {
		end := min(start+chunkSize, len(invRows))
		batch := invRows[start:end]
		var sb strings.Builder
		sb.WriteString(UpsertInventoryPrefix)
		args := make([]any, 0, len(batch)*8)
		for i, r := range batch {
			if i > 0 {
				sb.WriteByte(',')
			}
			sb.WriteString("(?,?,?,?,?,?,?,?,UTC_TIMESTAMP())")
			args = append(args, r.SQLArgs()...)
		}
		sb.WriteString(UpsertInventorySuffix)
		if _, err := exec(ctx, sb.String(), args...); err != nil {
			return err
		}
	}
	return nil
}

func sendJSON(w http.ResponseWriter, code int, payload any) {
	body, _ := json.Marshal(payload)
	w.Header().Set("Content-Type", "application/json")
	w.Header().Set("Content-Length", strconv.Itoa(len(body)))
	w.WriteHeader(code)
	_, _ = w.Write(body)
}

// NewIngestHandler creates the HTTP handler for /health and /_ingest.
func NewIngestHandler(token string, regionMap map[string]string, writer RowWriter) http.Handler {
	if writer == nil {
		writer = InsertRows
	}
	tracker := NewLogActivityTracker(LogActiveWindowSec)
	invCache := NewNodeInventoryCache(InventoryRefreshSec)

	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		switch {
		case r.Method == http.MethodGet && r.URL.Path == "/health":
			sendJSON(w, http.StatusOK, map[string]any{
				"ok":           true,
				"tracked_logs": tracker.TrackedCount(nowSeconds(0)),
			})
			return
		case r.Method == http.MethodPost && r.URL.Path == "/_ingest":
			handleIngestPost(w, r, token, regionMap, tracker, invCache, writer)
			return
		default:
			sendJSON(w, http.StatusNotFound, map[string]any{"error": "not found"})
			return
		}
	})
}

func handleIngestPost(
	w http.ResponseWriter,
	r *http.Request,
	token string,
	regionMap map[string]string,
	tracker *LogActivityTracker,
	invCache *NodeInventoryCache,
	writer RowWriter,
) {
	if !VerifyBearer(r.Header.Get("Authorization"), token) {
		sendJSON(w, http.StatusUnauthorized, map[string]any{"error": "unauthorized"})
		return
	}
	if slices.Contains(r.TransferEncoding, "chunked") ||
		strings.Contains(strings.ToLower(r.Header.Get("Transfer-Encoding")), "chunked") {
		sendJSON(w, http.StatusLengthRequired, map[string]any{"error": "chunked transfer encoding not supported"})
		return
	}
	if clHeader := r.Header.Get("Content-Length"); clHeader != "" {
		n, err := strconv.ParseInt(strings.TrimSpace(clHeader), 10, 64)
		if err != nil {
			sendJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid content-length"})
			return
		}
		if n < 0 || n > MaxBodyBytes {
			sendJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "payload too large"})
			return
		}
	}
	if r.ContentLength > MaxBodyBytes {
		sendJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "payload too large"})
		return
	}

	raw, err := io.ReadAll(io.LimitReader(r.Body, MaxBodyBytes+1))
	if err != nil {
		sendJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid payload"})
		return
	}
	if int64(len(raw)) > MaxBodyBytes {
		sendJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "payload too large"})
		return
	}
	decoded, err := DecodeBody(raw, r.Header.Get("Content-Encoding"), MaxBodyBytes)
	if err != nil {
		if errors.Is(err, ErrPayloadTooLarge) {
			sendJSON(w, http.StatusRequestEntityTooLarge, map[string]any{"error": "payload too large"})
			return
		}
		sendJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid payload"})
		return
	}
	events, err := ParseEvents(decoded)
	if err != nil {
		sendJSON(w, http.StatusBadRequest, map[string]any{"error": "invalid payload"})
		return
	}
	ts := nowSeconds(0)
	rows := BuildTelemetryRows(events, tracker, regionMap, ts)
	invRows := BuildInventoryRows(events, invCache, ts)
	ctx, cancel := context.WithTimeout(r.Context(), 20*time.Second)
	defer cancel()
	inserted, err := writer(ctx, rows, invRows)
	if err != nil {
		log.Printf("[ERROR] MySQL batch insert failed: %v", err)
		sendJSON(w, http.StatusServiceUnavailable, map[string]any{"error": "database unavailable"})
		return
	}
	log.Printf("[INFO] Ingested %d telemetry rows (%d inv, %d raw)", inserted, len(invRows), len(events))
	sendJSON(w, http.StatusOK, map[string]any{"ok": true, "inserted": inserted})
}

// NewHTTPServer builds a configured *http.Server for the localhost ingest receiver.
func NewHTTPServer(addr, token string, regionMap map[string]string, writer RowWriter) *http.Server {
	return &http.Server{
		Addr:              addr,
		Handler:           NewIngestHandler(token, regionMap, writer),
		ReadHeaderTimeout: 5 * time.Second,
		ReadTimeout:       15 * time.Second,
		WriteTimeout:      25 * time.Second,
		IdleTimeout:       60 * time.Second,
		MaxHeaderBytes:    64 * 1024,
	}
}
