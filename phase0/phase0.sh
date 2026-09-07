#!/bin/sh
# Phase 0 — does the prebuilt Needle 2 ARM64 engine run on this camera at all?
#
# Runs ON THE CAMERA. Written for busybox ash (no bashisms, no curl assumed).
# Proves, in order:
#   1. the ELF loads at all (libc / linker / CPU features)
#   2. it produces a grammar-valid tool call
#   3. how fast, and how much RAM it actually peaks at
#   4. whether the multi-tool retrieval head works (5 tools declared)
#
# Usage (from the dir holding `needle` and `tools.json`):
#   sh phase0.sh
set -u

HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/needle"
TOOLS="$HERE/tools.json"
IDX="$HERE/tools.idx"
LOG="$HERE/phase0.log"

: > "$LOG"
say() { echo "$@" | tee -a "$LOG"; }

say "=== Needle Phase 0 on $(uname -a) ==="
say ""

# ---- 0. Environment facts worth having in the log ---------------------------
say "--- environment ---"
say "arch:      $(uname -m)"
say "kernel:    $(uname -r)"
say "libc:      $(ls -l /lib/libc.so* 2>/dev/null | head -2)"
if [ -r /proc/cpuinfo ]; then
  say "cpu:       $(grep -m1 -i 'model name\|Processor\|Features' /proc/cpuinfo || true)"
  say "cores:     $(grep -c '^processor' /proc/cpuinfo)"
fi
say "memfree:   $(grep -E 'MemFree|MemAvailable' /proc/meminfo | tr '\n' ' ')"
say "loadavg:   $(cat /proc/loadavg)"
say "here:      $HERE  ($(df -h "$HERE" 2>/dev/null | tail -1))"
say ""

# ---- 1. Does the ELF load? --------------------------------------------------
say "--- 1. binary sanity ---"
if [ ! -f "$BIN" ]; then say "FAIL: $BIN not found"; exit 1; fi
say "size:      $(wc -c < "$BIN" | tr -d ' ') bytes"
chmod +x "$BIN" 2>/dev/null || say "note: chmod failed (read-only fs?) — trying anyway"
if [ ! -x "$BIN" ]; then say "FAIL: $BIN is not executable and chmod did not stick"; exit 1; fi

# The most informative failure in the whole project happens right here. Capture
# it verbatim: "not found" from the loader means a missing interpreter, and
# "Exec format error" means the wrong ABI.
say "probe:     running with no arguments (expect a usage message)"
OUT="$("$BIN" 2>&1 | head -20)"
RC=$?
say "exit:      $RC"
say "output:    $OUT"
case "$OUT" in
  *"not found"*|*"No such file or directory"*)
    say ""
    say "FAIL: the dynamic loader could not start it. Get the interpreter + needed libs:"
    say "      (paste the next two lines' output back)"
    head -c 128 "$BIN" | od -c | head -8 | tee -a "$LOG"
    if command -v ldd >/dev/null 2>&1; then ldd "$BIN" 2>&1 | tee -a "$LOG"; fi
    say "-> fallback: musllinux engine build, or static-link libneedle.a via the ACAP SDK"
    exit 1 ;;
  *"Exec format error"*)
    say "FAIL: wrong architecture. This camera is $(uname -m)."; exit 1 ;;
esac
say "OK: the binary starts."
say ""

# ---- 2 & 3. One real call, timed, with peak RSS -----------------------------
say "--- 2. first tool call (5 tools declared -> retrieval head engaged) ---"
run_prompt() {
  PROMPT="$1"
  # Poll /proc for the child's peak RSS while it runs; VmHWM is the high-water
  # mark, which is exactly the number we care about for an ACAP memory budget.
  "$BIN" --tools "$TOOLS" --tool-index "$IDX" --prompt "$PROMPT" > "$HERE/.out" 2>"$HERE/.err" &
  PID=$!
  PEAK=0
  while kill -0 "$PID" 2>/dev/null; do
    if [ -r "/proc/$PID/status" ]; then
      HWM=$(awk '/VmHWM/{print $2}' "/proc/$PID/status" 2>/dev/null)
      [ -n "${HWM:-}" ] && [ "$HWM" -gt "$PEAK" ] 2>/dev/null && PEAK=$HWM
    fi
    sleep 0.1 2>/dev/null || sleep 1
  done
  wait "$PID"; PRC=$?
  say "prompt:    $PROMPT"
  say "exit:      $PRC"
  say "stdout:    $(cat "$HERE/.out")"
  [ -s "$HERE/.err" ] && say "stderr:    $(head -5 "$HERE/.err")"
  say "peak RSS:  $((PEAK / 1024)) MB  (VmHWM ${PEAK} kB)"
  say ""
}

# First run also builds the tool-embedding index, so it is the slow one.
START=$(date +%s)
run_prompt "go to preset dock"
END=$(date +%s)
say "first run (includes embedding 5 tools + writing tools.idx): $((END - START)) s"
say ""

say "--- 3. warm runs (tools.idx now cached) ---"
for P in \
  "dim the IR to 30 percent" \
  "switch relay 2 off" \
  "start recording" \
  "pan left" \
  "what is the capital of France"
do
  S=$(date +%s)
  run_prompt "$P"
  E=$(date +%s)
  say "wall:      $((E - S)) s"
  say ""
done

say "=== expectations ==="
say "* every prompt above should return ONE function call, except the last one:"
say "  'capital of France' must come back with an EMPTY call list [] — that is"
say "  the refusal contract, and seeing it proves the grammar is doing its job."
say "* peak RSS should land near 28 MB. Much more means the ACAP budget needs"
say "  a rethink before two profiles run side by side."
say "* look for decode_tps in the JSON; a Raspberry Pi 5 does ~500 tok/s, so"
say "  anything above ~100 on ARTPEC-8 is fine for event routing."
say ""
say "Full log: $LOG"
