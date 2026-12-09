#!/bin/sh
# Lightweight zero-dependency FreeBSD system metrics collector for Fluent Bit exec input.
# Outputs one JSON line per invocation; stores previous counters in /var/run.
# Optional RTT probe URL can be configured in /etc/modo-ping.url (or "self" for hub = 0ms).
set -eu

PATH="/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin"
STATE_FILE="/var/run/vm-metrics.prev"
TMP_FILE="/var/run/vm-metrics.prev.$$"
PING_CFG="/etc/modo-ping.url"
trap 'rm -f "$TMP_FILE"' EXIT HUP INT TERM

NOW_S=$(date +%s)
BOOT_S=$(sysctl -n kern.boottime | awk '{ gsub(/,/, "", $4); print $4 }')
UP_INT=$((NOW_S - BOOT_S))
if [ "$UP_INT" -lt 0 ]; then UP_INT=0; fi

LOAD1=$(sysctl -n vm.loadavg | awk '{ print $2 }')

# CPU cumulative ticks: user nice sys intr idle
CP_LINE=$(sysctl -n kern.cp_time)
set -- $CP_LINE
CPU_IDLE=$5
CPU_TOTAL=$(($1 + $2 + $3 + $4 + $5))

# Memory total/available bytes and usage % (1 - (free + inactive) / total)
VM_STATS=$(sysctl -n hw.pagesize vm.stats.vm.v_page_count vm.stats.vm.v_free_count vm.stats.vm.v_inactive_count)
MEM_OUT=$(printf '%s\n' "$VM_STATS" | awk '
  NR == 1 { ps = $1 }
  NR == 2 { t = $1 }
  NR == 3 { f = $1 }
  NR == 4 { i = $1 }
  END {
    tb = t * ps
    ab = (f + i) * ps
    p = 0.0
    if (t > 0) {
      p = (1 - (f + i) / t) * 100
      if (p < 0) p = 0
      if (p > 100) p = 100
    }
    printf "%.1f %.0f %.0f", p, tb, ab
  }
')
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

# Network bytes on link-level physical interfaces (excluding lo*, pflog*, enc*, wg*, docker*, veth*)
NET_SUM=$(netstat -ibn | awk '
  $3 ~ /^<Link#/ {
    if ($1 ~ /^(lo|pflog|enc|wg|docker|veth)/) next
    rx += $(NF - 4)
    tx += $(NF - 1)
  }
  END { printf "%.0f %.0f", rx + 0, tx + 0 }
')
RX_TOTAL=${NET_SUM%% *}
TX_TOTAL=${NET_SUM##* }

PREV_T=""
PREV_TOTAL=""
PREV_IDLE=""
PREV_RX=""
PREV_TX=""
if [ -r "$STATE_FILE" ]; then
  read -r PREV_T PREV_TOTAL PREV_IDLE PREV_RX PREV_TX < "$STATE_FILE" || true
fi

printf '%s %s %s %s %s\n' "$NOW_S" "$CPU_TOTAL" "$CPU_IDLE" "$RX_TOTAL" "$TX_TOTAL" > "$TMP_FILE"
mv -f "$TMP_FILE" "$STATE_FILE"

RATES=$(awk -v u1="$PREV_T" -v u2="$NOW_S" \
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
