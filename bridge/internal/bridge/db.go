package bridge

import (
	"bufio"
	"context"
	"crypto/tls"
	"crypto/x509"
	"database/sql"
	"errors"
	"fmt"
	"net"
	"os"
	"path/filepath"
	"strconv"
	"strings"
	"sync"
	"time"

	"github.com/go-sql-driver/mysql"
)

// DBConfig mirrors the environment-driven MySQL configuration used by MODO bridge.
type DBConfig struct {
	Host     string
	Port     int
	User     string
	Password string
	Database string
	SSLCA    string
}

var (
	poolMu  sync.Mutex
	poolDB  *sql.DB
	tlsOnce sync.Mutex
)

// LoadDotEnv loads KEY=VALUE pairs from candidate .env files without overriding existing env vars.
func LoadDotEnv(paths ...string) {
	for _, p := range paths {
		if p == "" {
			continue
		}
		f, err := os.Open(p)
		if err != nil {
			continue
		}
		sc := bufio.NewScanner(f)
		for sc.Scan() {
			line := strings.TrimSpace(sc.Text())
			if line == "" || strings.HasPrefix(line, "#") {
				continue
			}
			if strings.HasPrefix(line, "export ") {
				line = strings.TrimSpace(strings.TrimPrefix(line, "export "))
			}
			k, v, ok := strings.Cut(line, "=")
			if !ok {
				continue
			}
			key := strings.TrimSpace(k)
			if key == "" {
				continue
			}
			if _, exists := os.LookupEnv(key); exists {
				continue
			}
			val := strings.TrimSpace(v)
			if len(val) >= 2 && ((val[0] == '"' && val[len(val)-1] == '"') || (val[0] == '\'' && val[len(val)-1] == '\'')) {
				val = val[1 : len(val)-1]
			}
			_ = os.Setenv(key, val)
		}
		_ = f.Close()
	}
}

// DefaultEnvPaths returns candidate .env locations matching the bridge repository layout.
func DefaultEnvPaths() []string {
	var paths []string
	if exe, err := os.Executable(); err == nil {
		exeDir := filepath.Dir(exe)
		paths = append(paths,
			filepath.Join(exeDir, "..", "..", ".env"),
			filepath.Join(exeDir, "..", ".env"),
		)
	}
	if cwd, err := os.Getwd(); err == nil {
		paths = append(paths,
			filepath.Join(cwd, "..", ".env"),
			filepath.Join(cwd, ".env"),
		)
	}
	return paths
}

// GetDBConfig reads MySQL connection settings from environment variables.
func GetDBConfig() (DBConfig, error) {
	host := strings.TrimSpace(os.Getenv("MYSQL_HOST"))
	user := strings.TrimSpace(os.Getenv("MYSQL_USER"))
	password := os.Getenv("MYSQL_PASSWORD")
	database := strings.TrimSpace(os.Getenv("MYSQL_DATABASE"))
	if database == "" {
		database = "modo"
	}
	portStr := strings.TrimSpace(os.Getenv("MYSQL_PORT"))
	port := 3306
	if portStr != "" {
		p, err := strconv.Atoi(portStr)
		if err != nil {
			return DBConfig{}, fmt.Errorf("invalid MYSQL_PORT: %w", err)
		}
		port = p
	}
	if host == "" || user == "" || password == "" {
		return DBConfig{}, errors.New("missing required MySQL settings: MYSQL_HOST, MYSQL_USER, MYSQL_PASSWORD")
	}
	return DBConfig{
		Host:     host,
		Port:     port,
		User:     user,
		Password: password,
		Database: database,
		SSLCA:    strings.TrimSpace(os.Getenv("MYSQL_SSL_CA")),
	}, nil
}

func buildDSN(cfg DBConfig, connectTimeout, ioTimeout time.Duration) (string, error) {
	mcfg := mysql.NewConfig()
	mcfg.User = cfg.User
	mcfg.Passwd = cfg.Password
	mcfg.Net = "tcp"
	mcfg.Addr = net.JoinHostPort(cfg.Host, strconv.Itoa(cfg.Port))
	mcfg.DBName = cfg.Database
	mcfg.Loc = time.UTC
	mcfg.Timeout = connectTimeout
	mcfg.ReadTimeout = ioTimeout
	mcfg.WriteTimeout = ioTimeout
	mcfg.Params = map[string]string{
		"time_zone": "'+00:00'",
	}
	if cfg.SSLCA != "" {
		pemBytes, err := os.ReadFile(cfg.SSLCA)
		if err != nil {
			return "", fmt.Errorf("read MYSQL_SSL_CA: %w", err)
		}
		pool := x509.NewCertPool()
		if !pool.AppendCertsFromPEM(pemBytes) {
			return "", errors.New("invalid PEM certificate in MYSQL_SSL_CA")
		}
		tlsName := "modo-ca"
		tlsOnce.Lock()
		err = mysql.RegisterTLSConfig(tlsName, &tls.Config{
			RootCAs:    pool,
			MinVersion: tls.VersionTLS12,
		})
		tlsOnce.Unlock()
		if err != nil {
			return "", fmt.Errorf("register TLS config: %w", err)
		}
		mcfg.TLSConfig = tlsName
	} else {
		mcfg.TLSConfig = "false"
	}
	return mcfg.FormatDSN(), nil
}

// GetPool returns a lazily initialized process-local MySQL connection pool.
func GetPool() (*sql.DB, error) {
	poolMu.Lock()
	defer poolMu.Unlock()
	if poolDB != nil {
		return poolDB, nil
	}
	cfg, err := GetDBConfig()
	if err != nil {
		return nil, err
	}
	dsn, err := buildDSN(cfg, 5*time.Second, 15*time.Second)
	if err != nil {
		return nil, err
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, err
	}
	db.SetMaxOpenConns(6)
	db.SetMaxIdleConns(3)
	db.SetConnMaxLifetime(10 * time.Minute)
	db.SetConnMaxIdleTime(5 * time.Minute)
	poolDB = db
	return poolDB, nil
}

// ClosePool closes the shared process-local MySQL pool if initialized.
func ClosePool() {
	poolMu.Lock()
	defer poolMu.Unlock()
	if poolDB != nil {
		_ = poolDB.Close()
		poolDB = nil
	}
}

// DirectConnection opens a dedicated single-connection handle for maintenance & HeatWave ML jobs.
func DirectConnection(ctx context.Context, readTimeout time.Duration) (*sql.DB, *sql.Conn, error) {
	cfg, err := GetDBConfig()
	if err != nil {
		return nil, nil, err
	}
	dsn, err := buildDSN(cfg, 10*time.Second, readTimeout)
	if err != nil {
		return nil, nil, err
	}
	db, err := sql.Open("mysql", dsn)
	if err != nil {
		return nil, nil, err
	}
	db.SetMaxOpenConns(1)
	db.SetMaxIdleConns(1)
	conn, err := db.Conn(ctx)
	if err != nil {
		_ = db.Close()
		return nil, nil, err
	}
	return db, conn, nil
}

// ExecBatchedInsert executes chunked multi-row INSERT statements inside the provided executor.
func ExecBatchedInsert(
	ctx context.Context,
	exec func(context.Context, string, ...any) (sql.Result, error),
	prefix string,
	suffix string,
	cols int,
	rows [][]any,
	chunkSize int,
) error {
	if len(rows) == 0 {
		return nil
	}
	if chunkSize <= 0 {
		chunkSize = 500
	}
	rowPlaceholder := "(" + strings.Repeat("?,", cols-1) + "?)"
	for start := 0; start < len(rows); start += chunkSize {
		end := min(start+chunkSize, len(rows))
		batch := rows[start:end]
		var sb strings.Builder
		sb.WriteString(prefix)
		args := make([]any, 0, len(batch)*cols)
		for i, r := range batch {
			if i > 0 {
				sb.WriteByte(',')
			}
			sb.WriteString(rowPlaceholder)
			args = append(args, r...)
		}
		sb.WriteString(suffix)
		if _, err := exec(ctx, sb.String(), args...); err != nil {
			return err
		}
	}
	return nil
}
