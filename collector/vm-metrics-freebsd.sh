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

LOAD_OUT=$(sysctl -n vm.loadavg | awk '{ print $2, $3, $4 }')
set -- $LOAD_OUT
LOAD1=$1
LOAD5=$2
LOAD15=$3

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
    tb = t * ps; ab = (f + i) * ps; p = 0.0
    if (t > 0) {
      p = (1 - (f + i) / t) * 100
      if (p < 0) p = 0; if (p > 100) p = 100
    }
    printf "%.1f %.0f %.0f", p, tb, ab
  }
')
set -- $MEM_OUT
MEM_PCT=$1
MEM_TOTAL_B=$2
MEM_AVAIL_B=$3

SWAP_JSON=$(swapinfo -k 2>/dev/null | awk '
  NR > 1 { t += $2; u += $3 }
  END {
    if (t > 0) {
      p = (u / t) * 100
      if (p < 0) p = 0; if (p > 100) p = 100
      printf "%.1f", p
    } else { printf "null" }
  }
' || echo "null")
[ -n "$SWAP_JSON" ] || SWAP_JSON="null"

# Root filesystem usage %, total GB, used GB
DISK_OUT=$(df -Pk / | awk '
  NR == 2 {
    t = $2; u = $3; a = $4; p = 0.0
    if (t > 0) {
      p = (1 - a / t) * 100
      if (p < 0) p = 0; if (p > 100) p = 100
    }
    printf "%.1f %.2f %.2f", p, t / 1048576.0, u / 1048576.0
  }
')
set -- $DISK_OUT
DISK_PCT=$1
DISK_TOTAL_GB=$2
DISK_USED_GB=$3

# Network bytes and errors/drops on link-level physical interfaces
NET_SUM=$(netstat -ibn | awk '
  $3 ~ /^<Link#/ {
    if ($1 ~ /^(lo|pflog|enc|wg|docker|veth)/) next
    rx += $(NF - 4); tx += $(NF - 1)
    err += $(NF - 6) + $(NF - 5) + $(NF - 2)
  }
  END { printf "%.0f %.0f %.0f", rx + 0, tx + 0, err + 0 }
')
set -- $NET_SUM
RX_TOTAL=$1
TX_TOTAL=$2
ERR_TOTAL=$3

# Disk cumulative read/write bytes via iostat -I
DISK_IO=$(iostat -x -d -I -c 1 2>/dev/null | awk '
  NR > 2 && $1 !~ /^(pass|cd)/ { r += $4 * 1024; w += $5 * 1024 }
  END { printf "%.0f %.0f", r + 0, w + 0 }
' || echo "0 0")
DR_TOTAL=${DISK_IO%% *}
DW_TOTAL=${DISK_IO##* }

# Established TCP connections
TCP_CONNS=$(netstat -an -p tcp 2>/dev/null | awk '$NF == "ESTABLISHED" { c++ } END { print c + 0 }' || echo "null")
[ -n "$TCP_CONNS" ] || TCP_CONNS="null"

# Host metadata
CORES=$(sysctl -n hw.ncpu 2>/dev/null || echo "1")
FB_VER=$(freebsd-version -u 2>/dev/null || uname -r 2>/dev/null || echo "")
OS_NAME=$(printf 'FreeBSD %s' "$FB_VER" | tr -d '"\\\r\n' | cut -c1-64)
KERNEL=$(uname -r 2>/dev/null | tr -d '"\\\r\n' | cut -c1-64 || echo "")
ARCH=$(uname -m 2>/dev/null | tr -d '"\\\r\n' | cut -c1-32 || echo "")

PREV_T="" PREV_TOTAL="" PREV_IDLE="" PREV_RX="" PREV_TX="" PREV_ERR="" PREV_DR="" PREV_DW=""
if [ -r "$STATE_FILE" ]; then
  read -r PREV_T PREV_TOTAL PREV_IDLE PREV_RX PREV_TX PREV_ERR PREV_DR PREV_DW < "$STATE_FILE" || true
fi

printf '%s %s %s %s %s %s %s %s\n' \
  "$NOW_S" "$CPU_TOTAL" "$CPU_IDLE" "$RX_TOTAL" "$TX_TOTAL" "$ERR_TOTAL" "$DR_TOTAL" "$DW_TOTAL" > "$TMP_FILE"
mv -f "$TMP_FILE" "$STATE_FILE"

RATES=$(awk -v u1="$PREV_T" -v u2="$NOW_S" \
            -v t1="$PREV_TOTAL" -v t2="$CPU_TOTAL" \
            -v i1="$PREV_IDLE" -v i2="$CPU_IDLE" \
            -v r1="$PREV_RX" -v r2="$RX_TOTAL" \
            -v x1="$PREV_TX" -v x2="$TX_TOTAL" \
            -v e1="$PREV_ERR" -v e2="$ERR_TOTAL" \
            -v dr1="$PREV_DR" -v dr2="$DR_TOTAL" \
            -v dw1="$PREV_DW" -v dw2="$DW_TOTAL" '
  BEGIN {
    cpu = 0.0; rx = 0.0; tx = 0.0; err = 0.0; dr = 0; dw = 0
    if (u1 != "" && t1 != "") {
      dt = u2 - u1; dtot = t2 - t1; didle = i2 - i1
      if (dtot > 0) {
        cpu = (1 - didle / dtot) * 100
        if (cpu < 0) cpu = 0; if (cpu > 100) cpu = 100
      }
      if (dt > 0) {
        if (r2 >= r1) rx = (r2 - r1) / dt
        if (x2 >= x1) tx = (x2 - x1) / dt
        if (e1 != "" && e2 >= e1) err = (e2 - e1) / dt
        if (dr1 != "" && dr2 >= dr1) dr = int((dr2 - dr1) / dt)
        if (dw1 != "" && dw2 >= dw1) dw = int((dw2 - dw1) / dt)
      }
    }
    printf "%.1f %.2f %.2f %.2f %.0f %.0f", cpu, rx, tx, err, dr, dw
  }
')
set -- $RATES
CPU_PCT=$1
RX_BPS=$2
TX_BPS=$3
ERR_SEC=$4
DR_BPS=$5
DW_BPS=$6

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
        } else { printf "null" }
      }
    ')
  fi
fi

printf '{"uptime_s":%s,"load1":%s,"load5":%s,"load15":%s,"cpu":%s,"cpu_iowait":null,"cpu_steal":null,"mem":%s,"mem_total_bytes":%s,"mem_avail_bytes":%s,"swap_pct":%s,"disk":%s,"disk_total_gb":%s,"disk_used_gb":%s,"disk_read_bps":%s,"disk_write_bps":%s,"rx_bps":%s,"tx_bps":%s,"rx_total":%s,"tx_total":%s,"net_err_sec":%s,"tcp_conns":%s,"failed_units":null,"rtt_ms":%s,"cores":%s,"os":"%s","kernel":"%s","arch":"%s"}\n' \
  "$UP_INT" "$LOAD1" "$LOAD5" "$LOAD15" "$CPU_PCT" \
  "$MEM_PCT" "$MEM_TOTAL_B" "$MEM_AVAIL_B" "$SWAP_JSON" \
  "$DISK_PCT" "$DISK_TOTAL_GB" "$DISK_USED_GB" "$DR_BPS" "$DW_BPS" \
  "$RX_BPS" "$TX_BPS" "$RX_TOTAL" "$TX_TOTAL" "$ERR_SEC" "$TCP_CONNS" "$RTT_JSON" \
  "$CORES" "$OS_NAME" "$KERNEL" "$ARCH"
