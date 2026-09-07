#!/bin/sh
# Build the release .eap and its notes.
#
#   sh release.sh
#
# One package. EdgeMCP is an MCP server and nothing else, so there is nothing
# optional to bundle or leave out — the three variants this script used to build
# (minimal / standard / airgap) existed only for the on-camera agent's engine and
# speech models, which left the project in 2.0.0.
set -e
cd "$(dirname "$0")"

VER=$(sed -n 's/.*"version"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
FRIENDLY=$(sed -n 's/.*"friendlyName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
APPNAME=$(sed -n 's/.*"appName"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
VENDOR=$(sed -n 's/.*"vendor"[[:space:]]*:[[:space:]]*"\([^"]*\)".*/\1/p' app/manifest.json | head -1)
RELEASE_DIR="${RELEASE_DIR:-releases}"
WORK=".release-stash"

# ---- signing pre-flight -----------------------------------------------------
# A Docker acap-build only ever produces an UNSIGNED .eap. Signing is a manual
# portal step, and there is no CLI for it. What CAN be checked here is the one
# field that makes that upload fail, before spending a build and a round trip:
# the portal matches `vendor` EXACTLY against the My Axis account email and
# rejects anything else with ACAP000045. The manifest is baked in at build time,
# so a rejected package is a full rebuild, not an edit.
case "$VENDOR" in
  *@*.*) ;;
  *) echo "REFUSING TO BUILD: manifest vendor is \"$VENDOR\"." >&2
     echo "  The ACAP signing portal matches this against your My Axis account" >&2
     echo "  email and rejects anything else with ACAP000045." >&2
     exit 1 ;;
esac

mkdir -p "$WORK" "$RELEASE_DIR"
cleanup() { rm -f "$WORK/contents.txt"; rmdir "$WORK" 2>/dev/null || true; }
trap cleanup EXIT INT TERM

# Offline-tolerant build: BuildKit re-resolves the FROM tag against the registry
# every time, so a DNS blip breaks a build that needs nothing new. A local-only
# tag is never resolved — see the comment on FROM in the Dockerfile.
SDK_REF=axisecp/acap-native-sdk:12.11.0-aarch64-ubuntu24.04
SDK_LOCAL=acap-sdk:local

echo "== building $FRIENDLY $VER =="
SDK_ARG=""
if docker image inspect "$SDK_LOCAL" >/dev/null 2>&1 \
   || { docker image inspect "$SDK_REF" >/dev/null 2>&1 && docker tag "$SDK_REF" "$SDK_LOCAL"; }; then
  SDK_ARG="--build-arg SDK_IMAGE=$SDK_LOCAL"
fi
# shellcheck disable=SC2086
if ! docker build --pull=false $SDK_ARG --build-arg ARCH=aarch64 --build-arg VERSION=12.11.0 \
     --build-arg OS_VERSION=ubuntu24.04 -t edgemcp:release . > "$WORK/build.log" 2>&1; then
  if grep -qiE 'docker\.io|no such host|failed to authorize|failed to resolve reference' "$WORK/build.log"; then
    echo "  registry unreachable — retrying with the classic builder"
    # shellcheck disable=SC2086
    DOCKER_BUILDKIT=0 docker build --pull=false $SDK_ARG --build-arg ARCH=aarch64 \
      --build-arg VERSION=12.11.0 --build-arg OS_VERSION=ubuntu24.04 \
      -t edgemcp:release . >> "$WORK/build.log" 2>&1
  else
    echo "BUILD FAILED — see $WORK/build.log" >&2
    tail -20 "$WORK/build.log" >&2
    exit 1
  fi
fi

# Compute the package name from the manifest rather than guessing: docker cp
# preserves in-container mtimes, so "newest file" is not a reliable test of
# which package you are holding.
EAP="$(echo "$FRIENDLY" | tr ' ' '_')_$(echo "$VER" | tr '.' '_')_aarch64.eap"
CID=$(docker create edgemcp:release)
docker cp "$CID:/opt/app/$EAP" "./$EAP" >/dev/null || {
  docker rm -f "$CID" >/dev/null 2>&1
  echo "could not extract $EAP from the image" >&2; exit 1; }
docker rm -f "$CID" >/dev/null 2>&1

# ---- verify ----------------------------------------------------------------
# The listing goes to a file rather than a pipe: `grep -q` exits at the first
# match, closing the pipe under it, and the feeding echo then dies of SIGPIPE.
echo "== verifying =="
LIST="$WORK/contents.txt"
tar tzf "$EAP" > "$LIST"
BAD=0
check()  { grep -q "$1" "$LIST" && echo "  ok      $1" || { echo "  MISSING $1" >&2; BAD=1; }; }
refuse() { grep -q "$1" "$LIST" && { echo "  PRESENT $1 (must not ship)" >&2; BAD=1; } || echo "  absent  $1"; }

# AXIS OS launches the file named after appName. A rename that misses this file
# produces an .eap that installs and then does nothing at all.
check "$APPNAME\$"
check "bin/node-arm64"
check "dist/bootstrap.js"
check "dist/mcpServer.js"
check "dist/guardrails.js"
check "html/index.html"
check "package.json"          # version.ts require()s it at runtime
# 2.0.0 removed the on-camera agent. These must never reappear in an MCP-server
# package: they are 200 MB and nine endpoints of surface that is not MCP.
refuse "needle"
refuse "html/vendor"
refuse "console.html"
[ "$BAD" -eq 0 ] || { echo "VERIFY FAILED — not released" >&2; rm -f "$EAP"; exit 1; }

SIZE=$(wc -c < "$EAP" | tr -d ' ')
MB=$((SIZE / 1048576))
TOOLS=$( (cd app && npm test 2>/dev/null) | sed -n 's/.*\([0-9]\{3\}\) tools across \([0-9]*\) modules.*/\1 tools across \2 modules/p' | head -1)
mv "$EAP" "$RELEASE_DIR/$EAP"
( cd "$RELEASE_DIR" && shasum -a 256 "$EAP" > "$EAP.sha256" )
SHA=$(cut -d' ' -f1 < "$RELEASE_DIR/$EAP.sha256")

cat > "$RELEASE_DIR/RELEASE-$VER.md" <<NOTES
# $FRIENDLY $VER

**A Model Context Protocol server that runs inside the camera.** No gateway, no
middleware, no cloud round-trip — point any MCP client at the camera and it gains
${TOOLS:-269 tools} for that device, guarded by operator-set access levels.

Built $(date '+%Y-%m-%d %H:%M %Z') · aarch64 (ARTPEC-8/9) · **AXIS OS 12.10 – 13** · unsigned
(camera needs "Allow unsigned apps")

| File | Size | SHA-256 |
|---|---|---|
| \`$EAP\` | ${MB} MB | \`$SHA\` |

> ### Read this before upgrading from 1.x
>
> **Will not install on AXIS OS below 12.10.** ACAP manifest schema v2 is mandatory
> for AXIS OS 13, and schema v2 itself requires 12.10. That floor is a consequence
> of OS 13 readiness, not a choice.
>
> **The package id changed** from \`needle_mcp\` to \`$APPNAME\`. Existing installs are
> not upgraded in place — remove the old app first — and every MCP client URL moves
> to \`/local/$APPNAME/mcp\`.
>
> **The on-camera agent is gone.** 1.x bundled a 45M language model, speech-to-text
> and a neural voice alongside the MCP server. They were 89 % of the download and
> nine of the thirteen endpoints, inside a product called EdgeMCP. This release is
> an MCP server and nothing else; the agent continues as its own project.
>
> **Reinstalling resets settings.** VAPIX credentials, the access level and the
> direct port's bearer token return to defaults. Re-copy the newly generated token
> into your MCP client — a stale token is the 401 you will otherwise spend ten
> minutes on.

## What it is

- ${TOOLS:-269 tools} over Streamable HTTP, backed by VAPIX, running on the camera.
- **Both MCP protocol revisions from one endpoint.** 2025-era clients over the
  stateless legacy path, and **2026-07-28** — which removed the \`initialize\`
  handshake and protocol sessions entirely — natively, including \`server/discover\`
  and \`subscriptions/listen\`. Current Claude Code uses the new revision; a
  2025-only server cannot answer it at all.
- **Three access levels**, operator-set, applied immediately: *Read-only* (154
  tools), *Operate* (232, the default), *Full* (all). \`tools/list\` is filtered to
  the level, so the camera never advertises what it will refuse.
- **Annotations on every tool** — \`readOnlyHint\`, \`destructiveHint\`,
  \`idempotentHint\`, \`openWorldHint\` — derived from the same classification the
  guardrails enforce, so a tool cannot advertise itself read-only while being
  treated as a write.
- **A one-hour cache hint on \`tools/list\`**, which is ~176 KB; without it a modern
  client re-fetches the whole thing every turn.
- Full audit trail: every request, tool call and refusal in the Live Log and the
  AXIS system log.

## Install

Camera UI → System → Apps → enable *Allow unsigned apps* → **Add app** → upload the
\`.eap\` → **Start**. Open the app's settings page and enter VAPIX admin credentials.

Then point a client at it:

\`\`\`
claude mcp add --transport http <name> http://<camera-ip>:8000/mcp \\
  --header "Authorization: Bearer <token from the settings page>"
\`\`\`

The reverse-proxy path \`http://<camera-ip>/local/$APPNAME/mcp\` is the same server
behind the camera's own admin digest auth; the direct port exists for clients that
cannot do digest.

## Endpoints

\`\`\`
/local/$APPNAME/mcp           MCP, Streamable HTTP (both protocol revisions)
/local/$APPNAME/status.cgi    health + VAPIX self-test
/local/$APPNAME/settings.cgi  configuration (GET/POST)
/local/$APPNAME/log.cgi       the Live Log
\`\`\`

## Verified on

AXIS **Q1656** (ARTPEC-8), **AXIS OS 12.11.77** — installs, VAPIX connects, 232
tools at the default access level, real tool calls return live data, and Claude
Code drives it over the 2026-07-28 revision.

## Signing

This package is unsigned, which AXIS OS 12 accepts with *Allow unsigned apps*.
AXIS OS 13 removes unsigned installs — sign it through the Axis Service Portal
before deploying there.
NOTES

echo ""
echo "Released: $RELEASE_DIR/$EAP (${MB} MB)"
echo "          $RELEASE_DIR/$EAP.sha256"
echo "          $RELEASE_DIR/RELEASE-$VER.md"
