#!/bin/sh
# Fetch the Needle 2 engine binary for the camera's architecture.
#
# The engine is a single self-contained executable with the 45M-parameter
# weights baked in — no runtime, no model download on the device. Run this on
# your Mac before building the .eap; the file lands in app/bin/ and the
# Dockerfile copies it into the package.
#
#   sh fetch-needle.sh            # arm64 (ARTPEC-8/9 — Q1656)
#   sh fetch-needle.sh armhf      # armv7 (ARTPEC-7)
#
# Source: https://huggingface.co/Cactus-Compute/needle2  (Apache-2.0)
set -e
cd "$(dirname "$0")"

TARGET="${1:-arm64}"
case "$TARGET" in
  arm64) HF_DIR=linux-arm64;  OUT=app/bin/needle-arm64 ;;
  armhf) HF_DIR=linux-armv7;  OUT=app/bin/needle-armhf ;;
  *) echo "Usage: $0 [arm64|armhf]" >&2; exit 1 ;;
esac

BASE=https://huggingface.co/Cactus-Compute/needle2/resolve/main
mkdir -p app/bin

echo "Fetching $HF_DIR/needle -> $OUT"
curl -fL --progress-bar "$BASE/$HF_DIR/needle" -o "$OUT"
chmod +x "$OUT" 2>/dev/null || true

SIZE=$(wc -c < "$OUT" | tr -d ' ')
echo "Got $SIZE bytes."
# Sanity check: the engine is ~15 MB. Anything tiny is an HTML error page or an
# LFS pointer, which would otherwise only fail on the camera.
if [ "$SIZE" -lt 1000000 ]; then
  echo "ERROR: $OUT is too small to be the engine — check the URL / LFS redirect." >&2
  head -c 200 "$OUT" >&2; echo >&2
  exit 1
fi

# Report the ELF details so a libc surprise shows up here, not on the camera.
if command -v file >/dev/null 2>&1; then file "$OUT"; fi
echo "Done. Now: sh build.sh $TARGET"
