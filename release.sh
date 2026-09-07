#!/bin/sh
# Build distributable .eap packages and drop them in the Needle project folder.
#
#   sh release.sh              # minimal + airgap (what you publish)
#   sh release.sh --minimal    # just the small one
#   sh release.sh --airgap     # just the self-contained one
#   sh release.sh --standard   # engine bundled, speech downloads (the old default)
#   sh release.sh --all        # all three
#   RELEASE_DIR=/some/where sh release.sh
#
# WHY TWO PACKAGES BY DEFAULT, AND NOT ONE.
#
# `minimal` is ~3 MB: no engine, no speech model. Both download on first use from
# the settings page. That is the right thing to hand someone evaluating this on a
# normal network — a 3 MB upload, and the camera fetches the rest itself.
#
# `airgap` is ~78 MB with everything inside it, and it exists because the
# customers this project is actually aimed at — government, utilities, prisons,
# casinos — run cameras with no route to the internet. On those, a minimal
# package installs successfully and then cannot do a single thing, because the
# download it depends on can never complete. Shipping only the small one would
# quietly break the exact deployment the whole pitch is about.
#
# So both are built, both are named for what they are, and the release notes say
# plainly which one an air-gapped site must take. `standard` (engine bundled,
# speech on demand) is the middle option and is no longer built unless asked.
#
# The source stays here, in the ACAP repo, because that is the only place it can
# be built — the .eap needs app/, the Dockerfile and the SDK. What lands in the
# Needle folder is the RELEASE: the packages, checksums, and notes describing
# exactly what is inside each one.
set -eu
cd "$(dirname "$0")"

# Publish inside this project. The old default pointed at "../Needle LLM on
# AXIS/dist" — correct when this code lived in the Needle project, wrong ever
# since it split off: tagged releases were landing outside the repo, beside
# unrelated packages, while .gitignore here whitelists `releases/*.eap`.
# Still overridable: RELEASE_DIR=/some/where sh release.sh
RELEASE_DIR="${RELEASE_DIR:-releases}"

# Which packages this run produces. Default publishes the two that matter: the
# small one most people want, and the self-contained one air-gapped sites need.
case "${1:-}" in
  "")                    VARIANTS="minimal airgap" ;;
  --minimal)             VARIANTS="minimal" ;;
  --airgap|--with-speech) VARIANTS="airgap" ;;
  --standard|--with-engine) VARIANTS="standard" ;;
  --all)                 VARIANTS="minimal standard airgap" ;;
  *) echo "unknown option: $1" >&2
     echo "usage: sh release.sh [--minimal|--airgap|--standard|--all]" >&2
     exit 2 ;;
esac

VER=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
STAMP=$(date +%Y%m%d-%H%M)
STASH=".release-stash"

restore() {
  # Always put the extras back, even if the build fails.
  [ -d "$STASH/vendor" ] && { rm -rf app/html/vendor; mv "$STASH/vendor" app/html/vendor; }
  [ -d "$STASH/voice" ]  && { rm -rf app/voice;       mv "$STASH/voice" app/voice; }
  if [ -d "$STASH/bin" ]; then
    mkdir -p app/bin
    for f in "$STASH/bin"/*; do [ -e "$f" ] && mv "$f" app/bin/; done
    rmdir "$STASH/bin" 2>/dev/null || true
  fi
  # The contents listing is scratch; build.log is deliberately left behind so a
  # failed build can still be read after the trap has run.
  rm -f "$STASH/contents.txt"
  rmdir "$STASH" 2>/dev/null || true
}
trap restore EXIT INT TERM

# Same offline-tolerant build as dev-loop.sh: BuildKit re-resolves the FROM tag
# against the registry every time, so a DNS blip breaks a build that needs
# nothing new. The classic builder uses the local SDK image without asking.
SDK_REF=axisecp/acap-native-sdk:12.11.0-aarch64-ubuntu24.04
SDK_LOCAL=acap-sdk:local

build_it() {
  # A local-only tag is never resolved against the registry — see the comment on
  # FROM in the Dockerfile.
  SDK_ARG=""
  if docker image inspect "$SDK_LOCAL" >/dev/null 2>&1 \
     || { docker image inspect "$SDK_REF" >/dev/null 2>&1 && docker tag "$SDK_REF" "$SDK_LOCAL"; }; then
    SDK_ARG="--build-arg SDK_IMAGE=$SDK_LOCAL"
  fi
  # shellcheck disable=SC2086
  if docker build --pull=false $SDK_ARG --build-arg ARCH=aarch64 --build-arg VERSION=12.11.0 \
       --build-arg OS_VERSION=ubuntu24.04 -t needle_mcp:release . > "$STASH/build.log" 2>&1; then
    return 0
  fi
  if grep -qiE 'docker\.io|no such host|failed to authorize|failed to resolve reference' "$STASH/build.log"; then
    echo "  registry unreachable — retrying with the classic builder"
    # shellcheck disable=SC2086
    DOCKER_BUILDKIT=0 docker build --pull=false $SDK_ARG --build-arg ARCH=aarch64 \
      --build-arg VERSION=12.11.0 --build-arg OS_VERSION=ubuntu24.04 \
      -t needle_mcp:release . >> "$STASH/build.log" 2>&1 && return 0
  fi
  return 1
}

# ---- one package -----------------------------------------------------------
# Called once per variant. Sets aside whatever this variant excludes, builds,
# verifies the result actually matches what was asked for, and copies it out
# under a name that says which package it is.
build_variant() {
  VARIANT="$1"
  case "$VARIANT" in
    minimal)  WITH_ENGINE=0; WITH_SPEECH=0; SUFFIX="_minimal" ;;
    standard) WITH_ENGINE=1; WITH_SPEECH=0; SUFFIX="" ;;
    airgap)   WITH_ENGINE=1; WITH_SPEECH=1; SUFFIX="_airgap" ;;
    *) echo "unknown variant $VARIANT" >&2; return 1 ;;
  esac

  echo ""
  echo "############ $VARIANT ############"
  mkdir -p "$STASH"
  if [ "$WITH_SPEECH" -eq 0 ]; then
    echo "== excluding the offline speech bundle =="
    [ -d app/html/vendor ] && { mv app/html/vendor "$STASH/vendor"; echo "  set aside app/html/vendor (offline speech)"; }
    [ -d app/voice ]       && { mv app/voice       "$STASH/voice";  echo "  set aside app/voice (TTS fragments)"; }
  else
    echo "== including the offline speech bundle =="
  fi
  if [ "$WITH_ENGINE" -eq 0 ]; then
    # The engine downloads on first run from the settings page. Smallest
    # package — and useless on a camera with no route to the internet, which is
    # why `airgap` exists alongside it.
    mkdir -p "$STASH/bin"
    for f in app/bin/needle-arm64 app/bin/needle-armhf; do
      [ -f "$f" ] && { mv "$f" "$STASH/bin/"; echo "  set aside $f (downloads on first run)"; }
    done
  fi

  echo "== building $VER ($VARIANT) =="
  RC=0
  build_it || RC=1
  # Put the tree back before doing anything else — a later step that reads
  # app/ must not see a half-emptied working copy.
  restore
  if [ "$RC" -ne 0 ]; then
    echo "BUILD FAILED ($VARIANT) — see $STASH/build.log" >&2
    tail -20 "$STASH/build.log" >&2 || true
    echo "" >&2
    echo "If this is a DNS failure, the SDK image is probably already local:" >&2
    echo "  docker image ls axisecp/acap-native-sdk" >&2
    return 1
  fi

  # Compute the package name from the manifest rather than guessing, and copy
  # that one path — the same approach dev-loop.sh uses, for the same reason:
  # docker cp preserves in-container mtimes, so "newest file" is not a reliable
  # test of which package you are holding.
  EAP="$(echo "$FRIENDLY" | tr ' ' '_')_$(echo "$VER" | tr '.' '_')_aarch64.eap"
  CID=$(docker create needle_mcp:release)
  docker cp "$CID:/opt/app/$EAP" "./$EAP" >/dev/null || {
    docker rm -f "$CID" >/dev/null 2>&1
    echo "could not extract $EAP from the image" >&2
    return 1
  }
  docker rm -f "$CID" >/dev/null 2>&1
  [ -f "$EAP" ] || { echo "no .eap produced" >&2; return 1; }

  echo "== verifying $VARIANT =="
  # The listing goes to a file rather than a variable piped into grep. `grep -q`
  # exits at the first match, which closes the pipe under it, and the `echo`
  # feeding it then dies of SIGPIPE — printing "echo: write error: Broken pipe"
  # after every successful check. The checks were right; the plumbing was noisy.
  mkdir -p "$STASH"
  LIST="$STASH/contents.txt"
  tar tzf "$EAP" > "$LIST"
  BAD=0
  check()  { grep -q "$1" "$LIST" && echo "  ok      $1" || { echo "  MISSING $1" >&2; BAD=1; }; }
  refuse() { grep -q "$1" "$LIST" && { echo "  PRESENT $1 (should not be in this build)" >&2; BAD=1; } || echo "  absent  $1"; }

  # Verify the variant is what it claims. A minimal package that quietly shipped
  # the engine, or an airgap package that quietly did not, is worse than a build
  # failure: it fails at the customer instead of here.
  if [ "$WITH_ENGINE" -eq 1 ]; then check "bin/needle-arm64"; else refuse "bin/needle-arm64"; fi
  check "bin/node-arm64"
  # AXIS OS launches the file named after appName. A rename that misses this file
  # produces an .eap that installs and then does nothing at all.
  check "$APPNAME$"
  check "dist/needle/index.js"
  check "dist/needle/aoaState.js"
  check "dist/needle/camoverlay.js"
  check "html/console.html"
  check "html/index.html"
  # The neural-voice loader ships in EVERY variant. It is 6 kB, it is inert
  # until the operator ticks the box, and without it the tick silently does
  # nothing — the worst of the three outcomes.
  check "html/neural-voice.js"
  if [ "$WITH_SPEECH" -eq 1 ]; then
    check "html/vendor/whisper"
    # The airgap package's whole promise is that the camera never needs a route
    # out. A build that quietly shipped without the voice model would keep that
    # promise for the microphone and break it for the voice, at the customer.
    # Run fetch-whisper.sh AND fetch-kokoro.sh before releasing this variant.
    check "html/vendor/kokoro"
  else
    refuse "html/vendor/whisper"
    refuse "html/vendor/kokoro"
    refuse "voice/"
  fi
  [ "$BAD" -eq 0 ] || { echo "VERIFY FAILED ($VARIANT) — not released" >&2; rm -f "$EAP"; return 1; }

  MODULES=$(grep -c '^dist/needle/.*\.js$' "$LIST")
  SIZE=$(wc -c < "$EAP" | tr -d ' ')
  MB=$((SIZE / 1048576))

  OUTNAME="$(echo "$FRIENDLY" | tr ' ' '_')_$(echo "$VER" | tr '.' '_')_aarch64${SUFFIX}.eap"
  mkdir -p "$RELEASE_DIR"
  cp "$EAP" "$RELEASE_DIR/$OUTNAME"
  rm -f "$EAP"
  ( cd "$RELEASE_DIR" && shasum -a 256 "$OUTNAME" > "$OUTNAME.sha256" )
  SHA=$(cut -d' ' -f1 < "$RELEASE_DIR/$OUTNAME.sha256")

  # One table row per built package, appended for the notes below.
  ENGINE_TXT=$([ "$WITH_ENGINE" -eq 1 ] && echo "included" || echo "downloads on first run")
  SPEECH_TXT=$([ "$WITH_SPEECH" -eq 1 ] && echo "included" || echo "downloads on request")
  # Voice out rides in the same bundle as speech in, but they are separate
  # downloads on the camera and separate lines in an operator's head.
  VOICE_TXT=$([ "$WITH_SPEECH" -eq 1 ] && echo "included" || echo "optional download")
  printf '| **%s** | `%s` | %s MB | %s | %s | %s |\n' \
    "$VARIANT" "$OUTNAME" "$MB" "$ENGINE_TXT" "$SPEECH_TXT" "$VOICE_TXT" >> "$ROWS"
  printf '| %s | `%s` |\n' "$OUTNAME" "$SHA" >> "$SUMS"
  echo "  -> $RELEASE_DIR/$OUTNAME (${MB} MB)"
  BUILT="$BUILT $VARIANT"
}

# ---- signing pre-flight -----------------------------------------------------
# A Docker acap-build only ever produces an UNSIGNED .eap. Signing is a manual
# portal step (upload the package, download the signed one back) — there is no
# CLI for it. What CAN be checked here is the one field that makes that upload
# fail, before spending a build and a round trip on it:
#
#   the portal matches `vendor` EXACTLY against the My Axis account email, and
#   rejects anything else with ACAP000045. The manifest is baked in at build
#   time, so a rejected package is a full rebuild — not an edit.
#
# AXIS OS 13 removes unsigned installs entirely, so this stops being optional.
VENDOR=$(sed -n 's/.*"vendor"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
case "$VENDOR" in
  *@*.*) ;;
  *) echo "REFUSING TO BUILD: manifest vendor is \"$VENDOR\"." >&2
     echo "  The ACAP signing portal matches this against your My Axis account" >&2
     echo "  email and rejects anything else with ACAP000045. Set it to that" >&2
     echo "  email in app/manifest.json and rebuild." >&2
     exit 1 ;;
esac

FRIENDLY=$(sed -n 's/.*"friendlyName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
APPNAME=$(sed -n 's/.*"appName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
ROWS=$(mktemp); SUMS=$(mktemp); BUILT=""
trap 'restore; rm -f "$ROWS" "$SUMS"' EXIT INT TERM

FAILED=""
for v in $VARIANTS; do
  build_variant "$v" || FAILED="$FAILED $v"
done
[ -n "$BUILT" ] || { echo "" >&2; echo "nothing was released" >&2; exit 1; }

cat > "$RELEASE_DIR/RELEASE-$VER.md" <<NOTES
# EdgeMCP for Axis + Needle $VER

Built $(date '+%Y-%m-%d %H:%M %Z') · aarch64 (ARTPEC-8/9, AXIS OS 11-12) · unsigned
(camera needs "Allow unsigned apps")

## Which package do I want?

<!-- This file is rewritten on every run and lists only the packages built in
     THAT run. Build the whole set in one go (\`sh release.sh\`) so the table is
     complete. -->

| Package | File | Size | Needle engine | Speech in (mic) | Voice out |
|---|---|---|---|---|---|
$(cat "$ROWS")

**If the camera has internet access, take \`minimal\`.** It is a small upload, and
the engine (~15 MB) installs itself from the app's settings page on first use.

**If the camera has no route to the internet, you must take \`airgap\`.** The
minimal package will install cleanly on an isolated camera and then be unable to
do anything at all, because the download it depends on can never complete. This
is the normal case for government, utility, correctional and gaming sites, and it
is the deployment this project exists for — the engine runs entirely on the
camera's own CPU once it is there.

### SHA-256

| File | Hash |
|---|---|
$(cat "$SUMS")

## Install

Camera UI -> System -> Apps -> enable *Allow unsigned apps* -> **Add app** ->
upload the .eap -> **Start**. Open the app's settings page and enter VAPIX admin
credentials. With the minimal package, click **Install** next to the Needle
engine and wait for it to finish before using the voice console. The microphone
(74 MB) and the neural voice (111 MB) are separate one-click downloads on the
same page — neither is required, and the console works without both.

## What is in it

- On-camera MCP server: 268 VAPIX tools over Streamable HTTP, access levels,
  rate limits, audit log.
- **Needle 2** (45M tool-calling model, Apache-2.0) running on the ARM64 CPU:
  ~23 MB RSS. No cloud, no network, no Python.
- Four tool profiles of 5 tools or fewer, so the model sees every tool every
  turn: commands, questions, ALPR query extraction, event actions.
- Schemas shaped by the camera: PTZ preset names, AOA object classes and
  scenario names become grammar enums, and tools the hardware cannot perform are
  never declared.
- Event engine: polls AOA occupancy and crossing counts, reacts to arrivals,
  crossings and dwell time, keeps its own per-day totals.
- Answers on the video via CamOverlay Custom Graphics (show, hold, hide) — for
  \`Try it\`, for the console, and for decisions the camera makes on its own from
  events, where the video is the only place an answer can appear.
- Answers spoken aloud. By default the operator's own system voice, chosen by
  ranking what the machine has rather than taking the platform default.
  Optionally **Kokoro-82M** (111 MB) served by the camera, so every operator
  hears the same voice regardless of what is installed on their laptop — a
  one-click download in \`minimal\`, already inside \`airgap\`.
- Voice console at \`https://<camera>/local/$APPNAME/console.html\` — the
  microphone is the browser's, never the camera's. Spoken questions are answered
  for real; spoken commands are dry runs until you enable them.

## Endpoints (all behind camera admin digest auth)

\`\`\`
/local/$APPNAME/mcp                  MCP, Streamable HTTP
/local/$APPNAME/needle.cgi           status, capabilities, decisions; POST to configure
/local/$APPNAME/needle_ask.cgi       POST {input, dryRun, profile}
/local/$APPNAME/needle_events.cgi    AOA state (?source=onvif for pull-point)
/local/$APPNAME/needle_overlay.cgi   overlay test / hide
/local/$APPNAME/needle_selftest.cgi  run the engine and report speed + RSS
/local/$APPNAME/needle_engine.cgi    engine status; POST to install or remove
/local/$APPNAME/needle_speech.cgi    speech-to-text model status; POST to install
/local/$APPNAME/needle_voice.cgi     neural voice status; POST to install
/local/$APPNAME/speech/<file>        the models themselves, served same-origin
\`\`\`

## Known limits

- Several seconds per decision on ARTPEC-8, and longer on the first request
  after a restart. This is a deliberation engine, not a reflex — leave instant
  reactions to the DLPU's own event rules.
- \`confidence\` is not a usable gate on this toolset: correct calls have scored
  0.13 to 0.97. Default threshold is 0.
- "How many X right now" needs an AOA **Occupancy in area** scenario; an
  "objects in area" scenario is type \`motion\` and has no counting endpoint.
- No colour or make/model on ARTPEC-8 — those fields are removed from the
  vehicle query schema rather than accepted and ignored.
NOTES

echo ""
echo "Released:$BUILT -> $RELEASE_DIR"
[ -n "$FAILED" ] && echo "FAILED:$FAILED" >&2
ls -lh "$RELEASE_DIR" | tail -8
[ -z "$FAILED" ]
