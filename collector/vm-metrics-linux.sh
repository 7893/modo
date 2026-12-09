#!/bin/sh
# Lightweight zero-dependency Linux system metrics collector for Fluent Bit exec input.
# Outputs one JSON line per invocation; stores previous counters in /run (tmpfs).
# Optional RTT probe URL can be configured in /etc/modo-ping.url (or "self" for hub = 0ms).
set -eu

PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
STATE_FILE="/run/vm-metrics.prev"
TMP_FILE="/run/vm-metrics.prev.$$"
PING_CFG="/etc/modo-ping.url"
trap 'rm -f "$TMP_FILE"' EXIT HUP INT TERM

read -r UP_RAW _ < /proc/uptime
UP_INT=${UP_RAW%.*}

read -r LOAD1 _ < /proc/loadavg

# CPU cumulative ticks from first line of /proc/stat
read -r _ U N S I IO IRQ SIRQ ST _ < /proc/stat
CPU_IDLE=$((I + IO))
CPU_TOTAL=$((U + N + S + I + IO + IRQ + SIRQ + ST))

# Memory total/available bytes and usage % (1 - MemAvailable / MemTotal)
MEM_OUT=$(awk '
  /^MemTotal:/ { t = $2 }
  /^MemAvailable:/ { a = $2; has_a = 1 }
  /^MemFree:/ { f = $2 }
  /^Buffers:/ { b = $2 }
  /^Cached:/ { c = $2 }
  END {
    if (!has_a) a = f + b + c
    tb = t * 1024
    ab = a * 1024
    p = 0.0
    if (t > 0) {
      p = (1 - a / t) * 100
      if (p < 0) p = 0
      if (p > 100) p = 100
    }
    printf "%.1f %.0f %.0f", p, tb, ab
  }
' /proc/meminfo)
set -- $MEM_OUT
MEM_PCT=$1
MEM_TOTAL_B=$2
MEM_AVAIL_B=$3

# Root filesystem usage %, total GB, used GB
DISK_OUT=$(df -Pk / | awk '
  NR == 2 {
    t = $2; u = $3; a = $4
    p = 0.0
    if (t > 0) {
      p = (1 - a / t) * 100
      if (p < 0) p = 0
      if (p > 100) p = 100
    }
    printf "%.1f %.2f %.2f", p, t / 1048576.0, u / 1048576.0
  }
')
set -- $DISK_OUT
DISK_PCT=$1
DISK_TOTAL_GB=$2
DISK_USED_GB=$3

# Network bytes across physical interfaces (excluding lo, docker*, veth*, wg*)
NET_SUM=$(awk '
  NR > 2 {
    sub(/^[[:space:]]+/, "")
    split($0, a, ":")
    iface = a[1]
    if (iface ~ /^(lo|docker|veth|wg)/) next
    sub(/^[[:space:]]+/, "", a[2])
    split(a[2], f, /[[:space:]]+/)
    rx += f[1]
    tx += f[9]
  }
  END { printf "%.0f %.0f", rx + 0, tx + 0 }
' /proc/net/dev)
RX_TOTAL=${NET_SUM%% *}
TX_TOTAL=${NET_SUM##* }

# Compute CPU % and RX/TX B/s using monotonic /proc/uptime delta
PREV_UP=""
PREV_TOTAL=""
PREV_IDLE=""
PREV_RX=""
PREV_TX=""
if [ -r "$STATE_FILE" ]; then
  read -r PREV_UP PREV_TOTAL PREV_IDLE PREV_RX PREV_TX < "$STATE_FILE" || true
fi

printf '%s %s %s %s %s\n' "$UP_RAW" "$CPU_TOTAL" "$CPU_IDLE" "$RX_TOTAL" "$TX_TOTAL" > "$TMP_FILE"
mv -f "$TMP_FILE" "$STATE_FILE"

RATES=$(awk -v u1="$PREV_UP" -v u2="$UP_RAW" \
            -v t1="$PREV_TOTAL" -v t2="$CPU_TOTAL" \
            -v i1="$PREV_IDLE" -v i2="$CPU_IDLE" \
            -v r1="$PREV_RX" -v r2="$RX_TOTAL" \
            -v x1="$PREV_TX" -v x2="$TX_TOTAL" '
  BEGIN {
    cpu = 0.0; rx = 0.0; tx = 0.0
    if (u1 != "" && t1 != "") {
      dt = u2 - u1
      dtot = t2 - t1
      didle = i2 - i1
      if (dtot > 0) {
        cpu = (1 - didle / dtot) * 100
        if (cpu < 0) cpu = 0
        if (cpu > 100) cpu = 100
      }
      if (dt > 0) {
        if (r2 >= r1) rx = (r2 - r1) / dt
        if (x2 >= x1) tx = (x2 - x1) / dt
      }
    }
    printf "%.1f %.2f %.2f", cpu, rx, tx
  }
')
set -- $RATES
CPU_PCT=$1
RX_BPS=$2
TX_BPS=$3

# Measure pure TCP handshake RTT (time_connect - time_namelookup) to configured hub URL
RTT_JSON="null"
PING_URL="${MODO_PING_URL:-}"
if [ -z "$PING_URL" ] && [ -r "$PING_CFG" ]; then
  read -r PING_URL < "$PING_CFG" || true
fi
if [ "$PING_URL" = "self" ]; then
  RTT_JSON="0"
elif [ -n "$PING_URL" ] && command -v curl >/dev/null 2>&1; then
  CURL_OUT=$(curl -s -o /dev/null --connect-timeout 3 --max-time 5 \
    -w '%{time_namelookup} %{time_connect} %{http_code}' "$PING_URL" 2>/dev/null || true)
  if [ -n "$CURL_OUT" ]; then
    RTT_JSON=$(printf '%s\n' "$CURL_OUT" | awk '
      {
        dns = $1 + 0; conn = $2 + 0; code = $3 + 0
        if (code == 204 && conn >= dns && conn > 0) {
          ms = int(((conn - dns) * 1000) + 0.5)
          if (ms < 1) ms = 1
          printf "%d", ms
        } else {
          printf "null"
        }
      }
    ')
  fi
fi

printf '{"uptime_s":%s,"load1":%s,"cpu":%s,"mem":%s,"mem_total_bytes":%s,"mem_avail_bytes":%s,"disk":%s,"disk_total_gb":%s,"disk_used_gb":%s,"rx_bps":%s,"tx_bps":%s,"rx_total":%s,"tx_total":%s,"rtt_ms":%s}\n' \
  "$UP_INT" "$LOAD1" "$CPU_PCT" "$MEM_PCT" "$MEM_TOTAL_B" "$MEM_AVAIL_B" \
  "$DISK_PCT" "$DISK_TOTAL_GB" "$DISK_USED_GB" "$RX_BPS" "$TX_BPS" \
  "$RX_TOTAL" "$TX_TOTAL" "$RTT_JSON"
