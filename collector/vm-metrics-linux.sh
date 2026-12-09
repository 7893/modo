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

read -r LOAD1 LOAD5 LOAD15 _ < /proc/loadavg

# CPU cumulative ticks from first line of /proc/stat
read -r _ U N S I IO IRQ SIRQ ST _ < /proc/stat
ST=${ST:-0}
CPU_IDLE=$((I + IO))
CPU_TOTAL=$((U + N + S + I + IO + IRQ + SIRQ + ST))

# Memory total/available bytes, usage %, and swap usage %
MEM_OUT=$(awk '
  /^MemTotal:/ { t = $2 }
  /^MemAvailable:/ { a = $2; has_a = 1 }
  /^MemFree:/ { f = $2 }
  /^Buffers:/ { b = $2 }
  /^Cached:/ { c = $2 }
  /^SwapTotal:/ { st = $2 }
  /^SwapFree:/ { sf = $2 }
  END {
    if (!has_a) a = f + b + c
    tb = t * 1024; ab = a * 1024; p = 0.0
    if (t > 0) {
      p = (1 - a / t) * 100
      if (p < 0) p = 0; if (p > 100) p = 100
    }
    if (st > 0) {
      sp = (1 - sf / st) * 100
      if (sp < 0) sp = 0; if (sp > 100) sp = 100
      sp_str = sprintf("%.1f", sp)
    } else {
      sp_str = "null"
    }
    printf "%.1f %.0f %.0f %s", p, tb, ab, sp_str
  }
' /proc/meminfo)
set -- $MEM_OUT
MEM_PCT=$1
MEM_TOTAL_B=$2
MEM_AVAIL_B=$3
SWAP_JSON=$4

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

# Network bytes and error/drop counters across physical interfaces
NET_SUM=$(awk '
  NR > 2 {
    sub(/^[[:space:]]+/, "")
    split($0, a, ":")
    iface = a[1]
    if (iface ~ /^(lo|docker|veth|wg)/) next
    sub(/^[[:space:]]+/, "", a[2])
    split(a[2], f, /[[:space:]]+/)
    rx += f[1]; tx += f[9]
    err += f[3] + f[4] + f[11] + f[12]
  }
  END { printf "%.0f %.0f %.0f", rx + 0, tx + 0, err + 0 }
' /proc/net/dev)
set -- $NET_SUM
RX_TOTAL=$1
TX_TOTAL=$2
ERR_TOTAL=$3

# Disk cumulative read/write bytes across whole block devices
DISK_IO=$(awk '
  $3 ~ /^(sd[a-z]+|vd[a-z]+|xvd[a-z]+|nvme[0-9]+n[0-9]+)$/ {
    r += $6 * 512; w += $10 * 512
  }
  END { printf "%.0f %.0f", r + 0, w + 0 }
' /proc/diskstats 2>/dev/null || echo "0 0")
DR_TOTAL=${DISK_IO%% *}
DW_TOTAL=${DISK_IO##* }

# Established TCP connections from /proc/net/snmp
TCP_CONNS=$(awk '
  /^Tcp:/ && seen == 1 { print $10 + 0; exit }
  /^Tcp:/ { seen = 1 }
' /proc/net/snmp 2>/dev/null || echo "null")
[ -n "$TCP_CONNS" ] || TCP_CONNS="null"

# Failed systemd units count (lightweight, null if systemd unavailable)
FAILED_JSON="null"
if command -v systemctl >/dev/null 2>&1; then
  FAILED_CNT=$(systemctl --failed --no-legend --plain 2>/dev/null | awk 'NF > 0 { c++ } END { print c + 0 }' || true)
  if [ -n "$FAILED_CNT" ]; then FAILED_JSON="$FAILED_CNT"; fi
fi

# Host metadata (static/slow-changing, sanitized for JSON)
CORES=$(nproc 2>/dev/null || awk '/^processor/{c++} END{print c+0}' /proc/cpuinfo 2>/dev/null || echo "1")
KERNEL=$(uname -r 2>/dev/null | tr -d '"\\\r\n' | cut -c1-64 || echo "")
ARCH=$(uname -m 2>/dev/null | tr -d '"\\\r\n' | cut -c1-32 || echo "")
OS_NAME=""
if [ -r /etc/os-release ]; then
  OS_NAME=$(awk -F= '/^PRETTY_NAME=/{ gsub(/^"|"$/, "", $2); print $2; exit }' /etc/os-release | tr -d '"\\\r\n' | cut -c1-64)
fi
[ -n "$OS_NAME" ] || OS_NAME="Linux"

# Compute delta rates using monotonic /proc/uptime
PREV_UP="" PREV_TOTAL="" PREV_IDLE="" PREV_IO="" PREV_ST=""
PREV_RX="" PREV_TX="" PREV_ERR="" PREV_DR="" PREV_DW=""
if [ -r "$STATE_FILE" ]; then
  read -r PREV_UP PREV_TOTAL PREV_IDLE PREV_RX PREV_TX PREV_IO PREV_ST PREV_ERR PREV_DR PREV_DW < "$STATE_FILE" || true
fi

printf '%s %s %s %s %s %s %s %s %s %s\n' \
  "$UP_RAW" "$CPU_TOTAL" "$CPU_IDLE" "$RX_TOTAL" "$TX_TOTAL" \
  "$IO" "$ST" "$ERR_TOTAL" "$DR_TOTAL" "$DW_TOTAL" > "$TMP_FILE"
mv -f "$TMP_FILE" "$STATE_FILE"

RATES=$(awk -v u1="$PREV_UP" -v u2="$UP_RAW" \
            -v t1="$PREV_TOTAL" -v t2="$CPU_TOTAL" \
            -v i1="$PREV_IDLE" -v i2="$CPU_IDLE" \
            -v io1="$PREV_IO" -v io2="$IO" \
            -v st1="$PREV_ST" -v st2="$ST" \
            -v r1="$PREV_RX" -v r2="$RX_TOTAL" \
            -v x1="$PREV_TX" -v x2="$TX_TOTAL" \
            -v e1="$PREV_ERR" -v e2="$ERR_TOTAL" \
            -v dr1="$PREV_DR" -v dr2="$DR_TOTAL" \
            -v dw1="$PREV_DW" -v dw2="$DW_TOTAL" '
  BEGIN {
    cpu = 0.0; iow = 0.0; stl = 0.0; rx = 0.0; tx = 0.0; err = 0.0; dr = 0; dw = 0
    if (u1 != "" && t1 != "") {
      dt = u2 - u1; dtot = t2 - t1; didle = i2 - i1
      if (dtot > 0) {
        cpu = (1 - didle / dtot) * 100
        if (cpu < 0) cpu = 0; if (cpu > 100) cpu = 100
        if (io1 != "" && io2 >= io1) { iow = ((io2 - io1) / dtot) * 100; if (iow > 100) iow = 100 }
        if (st1 != "" && st2 >= st1) { stl = ((st2 - st1) / dtot) * 100; if (stl > 100) stl = 100 }
      }
      if (dt > 0) {
        if (r2 >= r1) rx = (r2 - r1) / dt
        if (x2 >= x1) tx = (x2 - x1) / dt
        if (e1 != "" && e2 >= e1) err = (e2 - e1) / dt
        if (dr1 != "" && dr2 >= dr1) dr = int((dr2 - dr1) / dt)
        if (dw1 != "" && dw2 >= dw1) dw = int((dw2 - dw1) / dt)
      }
    }
    printf "%.1f %.1f %.1f %.2f %.2f %.2f %.0f %.0f", cpu, iow, stl, rx, tx, err, dr, dw
  }
')
set -- $RATES
CPU_PCT=$1
CPU_IOW=$2
CPU_STL=$3
RX_BPS=$4
TX_BPS=$5
ERR_SEC=$6
DR_BPS=$7
DW_BPS=$8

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

printf '{"uptime_s":%s,"load1":%s,"load5":%s,"load15":%s,"cpu":%s,"cpu_iowait":%s,"cpu_steal":%s,"mem":%s,"mem_total_bytes":%s,"mem_avail_bytes":%s,"swap_pct":%s,"disk":%s,"disk_total_gb":%s,"disk_used_gb":%s,"disk_read_bps":%s,"disk_write_bps":%s,"rx_bps":%s,"tx_bps":%s,"rx_total":%s,"tx_total":%s,"net_err_sec":%s,"tcp_conns":%s,"failed_units":%s,"rtt_ms":%s,"cores":%s,"os":"%s","kernel":"%s","arch":"%s"}\n' \
  "$UP_INT" "$LOAD1" "$LOAD5" "$LOAD15" "$CPU_PCT" "$CPU_IOW" "$CPU_STL" \
  "$MEM_PCT" "$MEM_TOTAL_B" "$MEM_AVAIL_B" "$SWAP_JSON" \
  "$DISK_PCT" "$DISK_TOTAL_GB" "$DISK_USED_GB" "$DR_BPS" "$DW_BPS" \
  "$RX_BPS" "$TX_BPS" "$RX_TOTAL" "$TX_TOTAL" "$ERR_SEC" "$TCP_CONNS" "$FAILED_JSON" "$RTT_JSON" \
  "$CORES" "$OS_NAME" "$KERNEL" "$ARCH"
