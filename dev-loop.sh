#!/bin/sh
# One command per iteration. Runs on YOUR Mac (it needs your network and Docker).
#
#   sh dev-loop.sh all        # fetch engine (if missing) -> build -> install -> selftest
#   sh dev-loop.sh build      # build + install + selftest
#   sh dev-loop.sh test       # selftest + log only (no rebuild)
#   sh dev-loop.sh ask "go to preset dock and start recording"
#
# PACKAGE SIZE. A dev build is ~3 MB, not 78 MB.
#
# Two things used to ride along on every single iteration: app/html/vendor (the
# 74 MB offline speech bundle) and app/bin/needle-arm64 (the 15 MB engine).
# Neither changes when you edit a TypeScript file, but both were rebuilt, copied
# out of the container and uploaded to the camera to test a one-line change.
# release.sh had always set the speech bundle aside; this script did not, which
# is the whole difference between a 78 MB 1.11.0 and a 33 MB 1.10.0.
#
# Both now stay out by default. The camera keeps them in its own asset directory,
# OUTSIDE the package, so they survive every reinstall — download them once and
# every later iteration is a 3 MB upload. `ensure_engine` below does that first
# download for you, so this is not a manual step.
#
#   DEV_ENGINE=1 sh dev-loop.sh build   # bundle the engine (~18 MB)
#   DEV_FULL=1   sh dev-loop.sh build   # bundle the speech model too (~78 MB)
#
# For anything you hand to someone else, use release.sh — it builds the small
# package AND the self-contained one an air-gapped camera needs.
#
# Everything it learns is written to phase0/results/ as timestamped files.
# Claude reads that folder straight off the disk, so you never have to paste
# output back — just say "done" and which step you ran.
set -u

cd "$(dirname "$0")"
CAM="${CAM:-192.168.1.156}"
USER="${VAPIX_USER:-root}"
PASS="${VAPIX_PASS:-pass2}"
APP=needle_mcp
OUT=phase0/results
mkdir -p "$OUT"
TS=$(date +%Y%m%d-%H%M%S)

C="curl -s -m 90 --digest -u $USER:$PASS"
step="${1:-all}"

log() { echo "=== $* ==="; }

# Fetch the engine to the HOST. Only needed when it is going into the package
# (DEV_ENGINE=1) or for the release build — a minimal dev build never reads it,
# but keeping it on disk costs nothing and release.sh needs it there.
fetch_engine() {
  if [ -f app/bin/needle-arm64 ]; then
    log "engine present: $(wc -c < app/bin/needle-arm64 | tr -d ' ') bytes"
  else
    log "fetching engine"
    sh fetch-needle.sh arm64 || return 1
  fi
  # Record what the binary actually is — this is the Phase 0 evidence.
  { file app/bin/needle-arm64 2>/dev/null
    echo "size: $(wc -c < app/bin/needle-arm64 | tr -d ' ')"
    shasum -a 256 app/bin/needle-arm64 2>/dev/null
  } > "$OUT/$TS-engine-info.txt" 2>&1
  cat "$OUT/$TS-engine-info.txt"
}

# Build against the ALREADY-PULLED SDK image, and survive a dead registry.
#
# BuildKit resolves the tag in `FROM` against the registry on every build, so a
# DNS blip ("lookup auth.docker.io: no such host") fails a build that needs
# nothing new — the SDK image has been on disk since the first build tonight.
# --pull=false is not enough on its own; the classic builder is what actually
# uses the local image without asking, so that is the fallback.
# ---- what goes into a dev package ------------------------------------------
# Default is lean: iteration speed matters more than a self-contained package,
# and the heavy parts are data the camera can fetch once and keep.
DEV_FULL="${DEV_FULL:-0}"      # 1 = bundle app/html/vendor (speech 74 MB + voice 112 MB)
DEV_ENGINE="${DEV_ENGINE:-0}"  # 1 = bundle bin/needle-* (adds 15 MB to every upload)
STASH=".devloop-stash"

# Put everything back, whatever happens. A ^C during a build must not leave the
# working tree missing ~186 MB that then has to be re-downloaded.
restore_extras() {
  [ -d "$STASH/vendor" ] && { rm -rf app/html/vendor; mv "$STASH/vendor" app/html/vendor; }
  [ -d "$STASH/voice" ]  && { rm -rf app/voice;       mv "$STASH/voice"  app/voice; }
  if [ -d "$STASH/bin" ]; then
    mkdir -p app/bin
    for f in "$STASH/bin"/*; do [ -e "$f" ] && mv "$f" app/bin/; done
    rmdir "$STASH/bin" 2>/dev/null || true
  fi
  rmdir "$STASH" 2>/dev/null || true
}
trap restore_extras EXIT INT TERM

set_aside_extras() {
  mkdir -p "$STASH"
  if [ "$DEV_FULL" -eq 0 ]; then
    [ -d app/html/vendor ] && { mv app/html/vendor "$STASH/vendor"; \
      echo "  set aside app/html/vendor — $(du -sh "$STASH/vendor" 2>/dev/null | cut -f1) of speech model, downloads on demand"; }
    [ -d app/voice ] && { mv app/voice "$STASH/voice"; echo "  set aside app/voice"; }
  else
    echo "  DEV_FULL=1 — bundling app/html/vendor: $(du -sh app/html/vendor 2>/dev/null | cut -f1) of speech and voice models"
  fi
  if [ "$DEV_ENGINE" -eq 0 ]; then
    mkdir -p "$STASH/bin"
    for f in app/bin/needle-arm64 app/bin/needle-armhf; do
      [ -f "$f" ] && { mv "$f" "$STASH/bin/"; echo "  set aside $f — engine downloads on first run"; }
    done
  fi
}

SDK_REF=axisecp/acap-native-sdk:12.11.0-aarch64-ubuntu24.04
SDK_LOCAL=acap-sdk:local

# Retag the pulled SDK image under a plain local name.
#
# Docker resolves the reference in FROM against the registry even when the image
# is on disk, with BuildKit AND with the classic builder — so one DNS failure
# breaks a build that needs nothing. A local-only tag is found locally and never
# looked up. This is the offline build path.
sdk_local() {
  if docker image inspect "$SDK_LOCAL" >/dev/null 2>&1; then return 0; fi
  if docker image inspect "$SDK_REF" >/dev/null 2>&1; then
    docker tag "$SDK_REF" "$SDK_LOCAL" && echo "  tagged $SDK_REF as $SDK_LOCAL (offline builds)"
    return 0
  fi
  return 1
}

docker_build() {
  TAG="$1"; LOG="$2"
  SDK_ARG=""
  sdk_local && SDK_ARG="--build-arg SDK_IMAGE=$SDK_LOCAL"

  # shellcheck disable=SC2086
  if docker build --pull=false $SDK_ARG --build-arg ARCH=aarch64 --build-arg VERSION=12.11.0 \
       --build-arg OS_VERSION=ubuntu24.04 -t "$TAG" . > "$LOG" 2>&1; then
    return 0
  fi
  if grep -qiE 'auth\.docker\.io|registry-1\.docker\.io|no such host|failed to authorize|failed to fetch oauth|failed to resolve reference' "$LOG"; then
    echo "  registry unreachable — retrying with the classic builder"
    # shellcheck disable=SC2086
    if DOCKER_BUILDKIT=0 docker build --pull=false $SDK_ARG --build-arg ARCH=aarch64 \
         --build-arg VERSION=12.11.0 --build-arg OS_VERSION=ubuntu24.04 \
         -t "$TAG" . >> "$LOG" 2>&1; then
      return 0
    fi
    if [ -z "$SDK_ARG" ]; then
      echo "" >&2
      echo "  The SDK image is not on this machine, so an offline build is impossible." >&2
      echo "  Fix DNS, then:  docker pull $SDK_REF" >&2
    else
      echo "  Still failing with a local image — the error is not the registry." >&2
    fi
    echo "  DNS check:  ping -c1 registry-1.docker.io" >&2
  fi
  return 1
}

build() {
  log "trimming the package"
  set_aside_extras

  log "docker build"
  docker_build needle_mcp:arm64 "$OUT/$TS-build.log"
  RC=$?
  # Back in the tree immediately: the .eap is built, and leaving the working
  # copy short of 74 MB while the rest of the script runs invites confusion.
  restore_extras
  tail -20 "$OUT/$TS-build.log"
  [ $RC -eq 0 ] || { echo "BUILD FAILED — full log: $OUT/$TS-build.log"; return 1; }

  # Extraction. Everything here is logged to $TS-extract.log — the last two
  # rounds of this failing silently cost more time than the actual bug did.
  #
  # Strategy 1 is deterministic: acap-build names the package from the
  # manifest (friendlyName with spaces -> _, version dots -> _, architecture),
  # so we can compute the path and copy exactly it. `docker run` on an amd64
  # image under emulation is the flaky part, so it is only the fallback, and it
  # bypasses any ENTRYPOINT the SDK image sets.
  log "extracting .eap"
  XLOG="$OUT/$TS-extract.log"
  : > "$XLOG"

  FRIENDLY=$(sed -n 's/.*"friendlyName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
  VER=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
  EXPECT="$(echo "$FRIENDLY" | tr ' ' '_')_$(echo "$VER" | tr '.' '_')_aarch64.eap"
  echo "computed expected name: $EXPECT" >> "$XLOG"

  CID=$(docker create needle_mcp:arm64 2>>"$XLOG")
  echo "container: $CID" >> "$XLOG"
  EAP=""

  if [ -n "$CID" ]; then
    if docker cp "$CID:/opt/app/$EXPECT" "./$EXPECT" >>"$XLOG" 2>&1; then
      EAP="$EXPECT"
      echo "strategy 1 (computed name): OK" >> "$XLOG"
    else
      echo "strategy 1 (computed name): failed" >> "$XLOG"
      NAME=$(docker run --rm --entrypoint sh needle_mcp:arm64 \
               -c 'ls -1 /opt/app/*.eap 2>/dev/null | head -1' 2>>"$XLOG" | tr -d "\r")
      echo "strategy 2 listed: [$NAME]" >> "$XLOG"
      if [ -n "$NAME" ]; then
        B=$(basename "$NAME")
        docker cp "$CID:$NAME" "./$B" >>"$XLOG" 2>&1 && EAP="$B" \
          && echo "strategy 2 (image listing): OK" >> "$XLOG"
      fi
    fi
    docker rm -f "$CID" >/dev/null 2>&1
  fi

  if [ -z "$EAP" ] || [ ! -f "$EAP" ]; then
    echo "EXTRACTION FAILED. What was tried:"
    cat "$XLOG"
    echo ""
    echo "Manual escape hatch:"
    echo "  CID=\$(docker create needle_mcp:arm64)"
    echo "  docker cp \"\$CID:/opt/app/\" ./eap-out && docker rm -f \$CID"
    echo "  ls eap-out/*.eap"
    return 1
  fi
  touch "$EAP"          # make it locally newest, for your own sanity in ls -t

  log "built: $EAP ($(( $(wc -c < "$EAP" | tr -d ' ') / 1048576 )) MB)"
  echo "$EAP" > "$OUT/.last-eap"

  # Correctness gate: the engine and the compiled Needle modules must be inside
  # the package. This is what "fresh" actually means here.
  tar tzf "$EAP" 2>/dev/null | grep -E "bin/needle|bin/node-|dist/needle/" \
    > "$OUT/$TS-eap-contents.txt" 2>&1
  cat "$OUT/$TS-eap-contents.txt"
  if [ "$DEV_ENGINE" -eq 1 ] && ! grep -q "bin/needle-arm64" "$OUT/$TS-eap-contents.txt"; then
    echo "ABORT: no bin/needle-arm64 inside $EAP — run: sh dev-loop.sh fetch, then rebuild."
    return 1
  fi
  if [ "$DEV_ENGINE" -eq 0 ]; then
    echo "NOTE: engine deliberately excluded (DEV_ENGINE=0). If this camera has"
    echo "      never downloaded it, install it once from the settings page."
  fi
  if ! grep -q "dist/needle/index.js" "$OUT/$TS-eap-contents.txt"; then
    echo "ABORT: dist/needle/ missing — tsc did not emit the Needle modules."
    return 1
  fi
  # Confirm the manifest inside the package is the version we think it is.
  tar xzOf "$EAP" manifest.json 2>/dev/null | grep -E '"version"|"schemaVersion"' || true
}

install_eap() {
  # An explicit path wins, so a release build can be installed straight from
  # dist/ without copying it back into the repo root:
  #   sh dev-loop.sh install "../Needle LLM on AXIS/dist/Axis_MCP_Server_1_9_0_aarch64.eap"
  EAP="${2:-}"
  [ -n "$EAP" ] || EAP=$(cat "$OUT/.last-eap" 2>/dev/null || ls -t *.eap 2>/dev/null | head -1)
  [ -n "${EAP:-}" ] && [ -f "$EAP" ] || { echo "no .eap to install (looked for '${EAP:-}')"; return 1; }
  SIZE=$(wc -c < "$EAP" | tr -d ' ')

  log "stopping $APP"
  $C "http://$CAM/axis-cgi/applications/control.cgi?action=stop&package=$APP"; echo

  # A 48 MB upload needs its own timeout — the default -m 90 was cutting it off
  # and leaving the app STOPPED with nothing installed, which looks exactly like
  # the camera having died. Whatever happens here, we start the app again below.
  log "uploading $EAP ($SIZE bytes) — up to 5 minutes"
  UP=$(curl -s -m 300 --digest -u "$USER:$PASS" -w '\nHTTP:%{http_code} in %{time_total}s\n' \
       -F "packfile=@$EAP" "http://$CAM/axis-cgi/applications/upload.cgi" 2>&1)
  echo "$UP" | tee "$OUT/$TS-upload.txt"

  case "$UP" in
    *OK*) : ;;
    *) echo "!! upload did not report OK — starting the old version back up so the camera is not left dead." ;;
  esac

  log "starting $APP"
  $C "http://$CAM/axis-cgi/applications/control.cgi?action=start&package=$APP"; echo
  # Node + express + the MCP tool registration need a moment.
  sleep 8
  $C "http://$CAM/axis-cgi/applications/list.cgi" > "$OUT/$TS-applist.xml" 2>&1
  grep -o "Name=\"$APP\"[^>]*" "$OUT/$TS-applist.xml" || cat "$OUT/$TS-applist.xml"
}

# The engine is not in the package any more, so make sure the CAMERA has it.
#
# It lives in the app's asset directory, which survives a reinstall — so this
# downloads once and then costs one cheap status check per iteration. Without
# it, a minimal build installs perfectly and then answers every request with
# "no engine binary", which looks like a code failure and is not one.
ensure_engine() {
  ST=$($C "http://$CAM/local/$APP/needle_engine.cgi" 2>/dev/null)
  case "$ST" in
    *'"ready":true'*|*'"installed":true'*)
      log "engine present on camera"
      return 0 ;;
  esac
  log "engine not on the camera yet — asking it to download (~15 MB, once)"
  $C -H 'Content-Type: application/json' -d '{"action":"install"}' \
     "http://$CAM/local/$APP/needle_engine.cgi" >/dev/null 2>&1
  # Poll rather than guess: the download is fire-and-forget on the camera side.
  N=0
  while [ $N -lt 40 ]; do
    sleep 5
    N=$((N + 1))
    ST=$($C "http://$CAM/local/$APP/needle_engine.cgi" 2>/dev/null)
    case "$ST" in
      *'"ready":true'*|*'"installed":true'*)
        log "engine downloaded after $((N * 5))s"
        echo "$ST" > "$OUT/$TS-engine-install.json"
        return 0 ;;
      *'"error"'*)
        echo "$ST" | tee "$OUT/$TS-engine-install.json"
        echo "ENGINE DOWNLOAD FAILED — the camera may have no route to Hugging Face." >&2
        echo "  Build with the engine bundled instead:  DEV_ENGINE=1 sh dev-loop.sh all" >&2
        return 1 ;;
    esac
    printf '.'
  done
  echo ""
  echo "engine download still not ready after 200s — check the settings page." >&2
  return 1
}

enable() {
  # needleEnabled defaults to false (opt-in, like directPortEnabled) and there
  # is no UI for it until the settings tab lands, so flip it over HTTP.
  # This only permits the subsystem; no engine process starts until an ask
  # comes in or the event watcher is turned on separately.
  log "enabling Needle (dry run left as you set it)"
  # minConfidence 0 = gate off, log only. Measured on ARTPEC-8, the base model
  # reports 0.13-0.97 for calls that are all CORRECT, so the documented
  # "pick a threshold and act above it" contract needs real data on this
  # toolset before any threshold is safe. Gating at 0.6 would have blocked two
  # of three correct commands in the Phase 0 run.
  #
  # needleDryRun is deliberately NOT sent. This function runs on every install,
  # so setting it here silently re-armed dry run each time — you could untick it
  # in the UI, save, reinstall, and find it ticked again with no idea why. Saved
  # settings are patched, so omitting the key leaves whatever you chose. Use
  #   NEEDLE_DRY=false sh dev-loop.sh enable
  # to set it explicitly.
  DRY_PATCH=""
  if [ -n "${NEEDLE_DRY:-}" ]; then
    DRY_PATCH=",\"needleDryRun\":$NEEDLE_DRY"
    log "forcing needleDryRun=$NEEDLE_DRY"
  fi
  $C -H 'Content-Type: application/json' \
     -d "{\"needleEnabled\":true,\"needleMinConfidence\":0$DRY_PATCH}" \
     "http://$CAM/local/$APP/needle.cgi"; echo
  # Say what dry run is actually set to, so it is never a surprise.
  $C "http://$CAM/local/$APP/needle.cgi" \
    | sed -n 's/.*"dryRun":\([a-z]*\).*/  dry run is now: \1/p' | head -1
}

queries() {
  # Run a whole query list through the extraction profile and record what came
  # back. One request per query rather than one big batch: each takes ~5 s on
  # ARTPEC-8, and a 33-query batch in a single HTTP call would just time out.
  FILE="${2:-phase0/lpr-queries.txt}"
  [ -f "$FILE" ] || { echo "No query file at $FILE"; return 1; }
  OUTF="$OUT/$TS-queries.jsonl"
  SUMF="$OUT/$TS-queries.txt"
  : > "$OUTF"; : > "$SUMF"

  TOTAL=$(grep -vc '^[[:space:]]*#\|^[[:space:]]*$' "$FILE")
  log "$TOTAL queries from $FILE -> $OUTF"
  N=0
  # Strip comments and blank lines; keep the order.
  grep -v '^[[:space:]]*#' "$FILE" | grep -v '^[[:space:]]*$' | while IFS= read -r Q; do
    N=$((N + 1))
    printf '%2d/%s  %s\n' "$N" "$TOTAL" "$Q"
    ESC=$(printf '%s' "$Q" | sed 's/\\/\\\\/g; s/"/\\"/g')
    R=$($C -m 90 -H 'Content-Type: application/json' \
        -d "{\"input\":\"$ESC\",\"profile\":\"query\",\"dryRun\":true}" \
        "http://$CAM/local/$APP/needle_ask.cgi")
    echo "$R" >> "$OUTF"
    # One readable line per query: which schema, and the fields it pulled out.
    echo "$R" | python3 -c '
import sys, json
try:
    d = json.load(sys.stdin)
except Exception as e:
    print("    PARSE FAIL:", e); raise SystemExit
q = d.get("query")
if not q:
    print("    NO SCHEMA CHOSEN  reply=%s" % (d.get("reply") or d.get("error"))[:80]); raise SystemExit
f = {k: v for k, v in (q.get("fields") or {}).items() if v not in (None, "")}
print("    %-16s conf=%s  %s" % (q.get("schema"), q.get("confidence"), json.dumps(f, ensure_ascii=False)))
print("    %sms" % d.get("ms"))
' | tee -a "$SUMF"
  done
  echo ""
  echo "Full JSON: $OUTF"
  echo "Summary:   $SUMF"
  echo "Tell Claude '$TS queries done'."
}

reprobe() {
  # Re-ask the camera what it has: capabilities, AOA classes and scenarios, PTZ
  # presets. Needed after changing anything in the AOA or PTZ UI — the probes
  # are cached at startup, and engines are pinned to the toolset they started
  # with. Far cheaper than rebuilding and reinstalling the .eap.
  log "re-probing the camera"
  $C -m 120 -H 'Content-Type: application/json' -d '{"reprobe":true}' \
     "http://$CAM/local/$APP/needle.cgi" | tee "$OUT/$TS-reprobe.json"; echo
  echo ""
  log "needle.cgi after re-probe"
  $C "http://$CAM/local/$APP/needle.cgi" | tee "$OUT/$TS-needle.json"; echo
}

topics() {
  # Show what the camera is emitting BEFORE arming anything. An armed watcher
  # with no event traffic looks exactly like a broken one.
  SECS="${2:-8}"
  log "AOA state (what the watcher polls)"
  $C -m 60 "http://$CAM/local/$APP/needle_events.cgi" | tee "$OUT/$TS-topics.json"; echo
  echo ""
  log "ONVIF pull-point, for comparison (${SECS}s) — expected to be the flaky one"
  $C -m 60 "http://$CAM/local/$APP/needle_events.cgi?source=onvif&seconds=$SECS" \
    | tee "$OUT/$TS-onvif.json"; echo
}

events() {
  # Arm (or disarm) the event watcher. Poll 10 s because one decision takes ~6-10 s
  # on ARTPEC-8; a 3 s poll just queues work it cannot finish.
  MODE="${2:-on}"
  if [ "$MODE" = "off" ]; then
    log "disarming event watcher"
    $C -H 'Content-Type: application/json' -d '{"needleEventsEnabled":false}' \
       "http://$CAM/local/$APP/needle.cgi"; echo
    return 0
  fi
  # needleTopics is now an OBJECT CLASS filter (car, truck, human...), not an
  # ONVIF topic filter — the watcher polls AOA state instead of subscribing.
  # Empty means react to every class the camera reports.
  #
  # DRY RUN IS NOT FORCED HERE ANY MORE. needleDryRun is a GLOBAL app setting,
  # not a watcher-only one, so arming the watcher used to silently re-arm dry run
  # for everything — typed asks, voice, the lot — and there was nothing on screen
  # saying why the setting you had just turned off was back on. Opt in per run:
  #
  #   WATCH_DRY=true sh dev-loop.sh watch      # watcher decides but never acts
  WATCH_DRY="${WATCH_DRY:-}"
  if [ -n "$WATCH_DRY" ]; then
    WATCH_DRY_PATCH="\"needleDryRun\": $WATCH_DRY,"
    log "arming AOA watcher (needleDryRun=$WATCH_DRY, 10 s poll)"
  else
    WATCH_DRY_PATCH=""
    log "arming AOA watcher (10 s poll; dry run left as you set it)"
  fi
  $C -H 'Content-Type: application/json' -d "{
      \"needleEnabled\": true,
      \"needleEventsEnabled\": true,
      $WATCH_DRY_PATCH
      \"needlePollMs\": 10000,
      \"needleMinConfidence\": 0,
      \"needleTopics\": \"\",
      \"needleContext\": \"site: office; alarm relay 1; hours 08:00-18:00\"
    }" "http://$CAM/local/$APP/needle.cgi"; echo
  sleep 3
  log "watcher state"
  $C "http://$CAM/local/$APP/needle.cgi" | tee "$OUT/$TS-needle.json"; echo
  echo ""
  echo "Leave it running. In the morning:  sh dev-loop.sh decisions"
}

decisions() {
  log "decisions the watcher made"
  $C "http://$CAM/local/$APP/needle.cgi" > "$OUT/$TS-needle.json" 2>&1
  cat "$OUT/$TS-needle.json"; echo
  echo ""
  log "app log"
  $C "http://$CAM/local/$APP/log.cgi" > "$OUT/$TS-log.json" 2>&1
  tail -c 2000 "$OUT/$TS-log.json"; echo
  echo ""
  echo "Saved to $OUT/ — tell Claude '$TS done'."
}

selftest() {
  log "status.cgi"
  $C "http://$CAM/local/$APP/status.cgi" | tee "$OUT/$TS-status.json"; echo
  log "needle.cgi"
  $C "http://$CAM/local/$APP/needle.cgi" | tee "$OUT/$TS-needle.json"; echo
  log "needle_selftest.cgi  (runs the engine 4x — this is Phase 0)"
  $C -m 180 "http://$CAM/local/$APP/needle_selftest.cgi" | tee "$OUT/$TS-selftest.json"; echo
  log "app log"
  $C "http://$CAM/local/$APP/log.cgi" > "$OUT/$TS-log.json" 2>&1
  tail -c 1500 "$OUT/$TS-log.json"; echo
  echo ""
  echo "Results in $OUT/ — tell Claude '$TS done'."
}

ask() {
  Q="${2:-go to preset dock and start recording}"
  DRY="${DRY:-true}"
  log "ask (dryRun=$DRY): $Q"
  $C -m 120 -H 'Content-Type: application/json' \
     -d "$(printf '{"input":%s,"dryRun":%s}' "$(printf '%s' "$Q" | sed 's/\\/\\\\/g; s/"/\\"/g; s/^/"/; s/$/"/')" "$DRY")" \
     "http://$CAM/local/$APP/needle_ask.cgi" | tee "$OUT/$TS-ask.json"; echo
  echo ""
  log "app log tail (look for [needle] lines)"
  $C "http://$CAM/local/$APP/log.cgi" > "$OUT/$TS-log.json" 2>&1
  tail -c 1200 "$OUT/$TS-log.json"; echo
}

# With DEV_ENGINE=0 the package carries no engine, so the camera has to have
# fetched it once. Cheap status check when it already has; a one-time download
# when it has not. Skipped entirely when the engine is bundled.
provision() {
  [ "$DEV_ENGINE" -eq 1 ] && return 0
  ensure_engine
}

case "$step" in
  all)   fetch_engine && build && install_eap && enable && provision && selftest ;;
  fetch) fetch_engine ;;
  build) build && install_eap && enable && provision && selftest ;;
  install) install_eap "$@" && enable && provision && selftest ;;
  test)  selftest ;;
  enable) enable ;;
  events) events "$@" ;;
  topics) topics "$@" ;;
  reprobe) reprobe ;;
  queries) queries "$@" ;;
  decisions) decisions ;;
  ask)   enable >/dev/null 2>&1; ask "$@" ;;
  # Same thing, but actually touches the camera. PTZ moves, recording starts.
  live)  enable >/dev/null 2>&1; DRY=false; export DRY; ask "$@" ;;
  *) echo "usage: sh dev-loop.sh [all|build|install|enable|test|ask <q>|live <q>|events on|off|topics|reprobe|queries [file]|decisions|install [eap]]"; exit 1 ;;
esac
