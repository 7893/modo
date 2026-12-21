package main

import (
	"context"
	"errors"
	"flag"
	"fmt"
	"log"
	"net"
	"net/http"
	"os"
	"os/signal"
	"path/filepath"
	"strconv"
	"strings"
	"syscall"
	"time"

	"modo/bridge/internal/bridge"
)

func main() {
	log.SetFlags(log.Ldate | log.Ltime)
	bridge.LoadDotEnv(bridge.DefaultEnvPaths()...)

	if len(os.Args) < 2 {
		fmt.Fprintln(os.Stderr, "Usage: modo-bridge <serve|maint> [flags]")
		os.Exit(2)
	}

	var code int
	switch os.Args[1] {
	case "serve":
		code = runServe(os.Args[2:])
	case "maint":
		code = runMaint(os.Args[2:])
	default:
		fmt.Fprintf(os.Stderr, "Unknown subcommand: %s (expected serve or maint)\n", os.Args[1])
		code = 2
	}
	os.Exit(code)
}

func runServe(args []string) int {
	fs := flag.NewFlagSet("serve", flag.ContinueOnError)
	if err := fs.Parse(args); err != nil {
		return 2
	}

	bind := strings.TrimSpace(os.Getenv("INGEST_BIND"))
	if bind == "" {
		bind = "127.0.0.1"
	}
	port := strings.TrimSpace(os.Getenv("INGEST_PORT"))
	if port == "" {
		port = "8120"
	}
	token := bridge.LoadIngestToken()
	if token == "" {
		log.Println("[ERROR] INGEST_TOKEN or INGEST_TOKEN_FILE must be configured")
		return 1
	}

	cfgPath := strings.TrimSpace(os.Getenv("NODES_CONFIG_PATH"))
	if cfgPath == "" {
		if cwd, err := os.Getwd(); err == nil {
			cfgPath = filepath.Join(cwd, "config", "nodes.json")
		}
	}
	regionMap, err := bridge.LoadRegionMap(cfgPath)
	if err != nil {
		log.Printf("[WARN] Failed to load nodes config %s: %v", cfgPath, err)
		regionMap = map[string]string{}
	}

	addr := net.JoinHostPort(bind, port)
	srv := bridge.NewHTTPServer(addr, token, regionMap, nil)
	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()
	defer bridge.ClosePool()

	go func() {
		<-ctx.Done()
		shutCtx, cancel := context.WithTimeout(context.Background(), 15*time.Second)
		defer cancel()
		_ = srv.Shutdown(shutCtx)
	}()

	log.Printf("[INFO] MODO local ingest listening on %s (%d node regions)", addr, len(regionMap))
	if err := srv.ListenAndServe(); err != nil && !errors.Is(err, http.ErrServerClosed) {
		log.Printf("[ERROR] HTTP server failed: %v", err)
		return 1
	}
	return 0
}

func runMaint(args []string) int {
	defaultRetention := 60
	if raw := strings.TrimSpace(os.Getenv("RETENTION_DAYS")); raw != "" {
		if n, err := strconv.Atoi(raw); err == nil {
			defaultRetention = n
		}
	}

	fs := flag.NewFlagSet("maint", flag.ContinueOnError)
	rollup := fs.Bool("rollup", false, "Roll up completed hours/days into permanent history tables")
	prune := fs.Bool("prune", false, "Prune telemetry older than retention days")
	refreshForecast := fs.Bool("refresh-forecast", false, "Refresh baselines, retrain HeatWave ML & precompute")
	precompute := fs.Bool("precompute", false, "Fast hourly precompute of RTT/NET/MEM forecasts & anomalies")
	all := fs.Bool("all", false, "Run rollup, prune, baseline refresh, ML retrain, and precompute")
	retentionDays := fs.Int("retention-days", defaultRetention, "Retention days for vm_telemetry")
	lookbackDays := fs.Int("lookback-days", 30, "Lookback days for forecast training")

	if err := fs.Parse(args); err != nil {
		return 2
	}
	if !(*rollup || *prune || *refreshForecast || *precompute || *all) {
		fmt.Fprintln(os.Stderr, "Specify --rollup, --prune, --refresh-forecast, --precompute, or --all")
		return 2
	}

	ctx, stop := signal.NotifyContext(context.Background(), syscall.SIGTERM, syscall.SIGINT)
	defer stop()

	if *rollup || *all {
		if _, err := bridge.RunRollup(ctx, 48, 3); err != nil {
			log.Printf("[ERROR] Rollup failed: %v", err)
			return 1
		}
	}
	if *prune || *all {
		if _, err := bridge.RunPrune(ctx, max(7, *retentionDays)); err != nil {
			log.Printf("[ERROR] Prune failed: %v", err)
			return 1
		}
	}
	if *refreshForecast || *all {
		if _, err := bridge.RefreshForecastBaseline(ctx, max(1, *lookbackDays), true, true); err != nil {
			log.Printf("[ERROR] Forecast baseline refresh failed: %v", err)
			return 1
		}
	} else if *precompute {
		if _, err := bridge.RunPrecomputeOnly(ctx, max(1, *lookbackDays)); err != nil {
			log.Printf("[ERROR] Precompute failed: %v", err)
			return 1
		}
	}
	return 0
}
