#!/bin/sh
# Bundle the neural voice into the ACAP, so the answer is spoken the same way
# on every machine that opens the console.
#
# The system voice (speechSynthesis) is free and local, but it is only as good
# as whatever the operator's laptop happens to have installed — excellent on a
# Mac with the Enhanced voices, poor on stock Windows. This bundles Kokoro-82M
# so the voice is a property of the CAMERA, not of the client.
#
#   sh fetch-kokoro.sh          # ~111 MB, once (21.6 MB of that is the ONNX Runtime)
#   sh fetch-kokoro.sh clean    # remove it, keep the .eap small
#
# Alternative, and usually the better one: leave this unbundled and let the
# camera download it on demand from the settings page ("Enable the neural
# voice"). Same files, same directory layout, no 111 MB inside every .eap. Use
# this script for sites where the camera itself must never reach the internet.
#
# A separate directory from vendor/whisper on purpose: kokoro-js is built
# against transformers.js 3.5.1 and the transcriber runs 3.0.2, and the two
# ship an ONNX Runtime wasm UNDER THE SAME FILENAME. Side by side, whichever
# was written last would silently break the other half of the feature.
set -eu
cd "$(dirname "$0")"

DEST=app/html/vendor/kokoro
KOKORO_VER=1.2.1
LIB_VER=3.5.1                     # the transformers.js kokoro-js is built against
MODEL=onnx-community/Kokoro-82M-v1.0-ONNX
VOICES="af_heart bm_george"       # 510 kB each; `ls` the HF repo for the rest
KJSD=https://cdn.jsdelivr.net/npm/kokoro-js@$KOKORO_VER/dist
ORT=https://cdn.jsdelivr.net/npm/@huggingface/transformers@$LIB_VER/dist
HF=https://huggingface.co/$MODEL/resolve/main

if [ "${1:-}" = "clean" ]; then
  rm -rf "$DEST"
  echo "Removed $DEST — the console falls back to the operating system's voice."
  exit 0
fi

mkdir -p "$DEST/onnx" "$DEST/voices"

get() {   # get <url> <path>
  if [ -s "$2" ]; then echo "  have $(basename "$2")"; return 0; fi
  printf '  get  %s ' "$(basename "$2")"
  if curl -fsSL "$1" -o "$2"; then
    case "$(head -c 15 "$2" 2>/dev/null)" in
      *"<!DOCTYPE"*|*"<html"*) echo "-> HTML error page"; rm -f "$2"; return 1 ;;
    esac
    echo "-> $(wc -c < "$2" | tr -d ' ') bytes"
    return 0
  fi
  echo "-> not found"
  rm -f "$2"
  return 1
}

echo "== kokoro-js $KOKORO_VER (self-contained: bundles transformers.js and the phonemizer) =="
get "$KJSD/kokoro.web.js" "$DEST/kokoro.web.js" \
  || { echo "ERROR: could not fetch kokoro.web.js" >&2; exit 1; }

echo "== ONNX Runtime WASM for transformers.js $LIB_VER (required) =="
# Without these the bundle asks jsDelivr for them at synthesis time. The console
# blocks that on purpose, so a missing wasm presents as a blocked-request error
# rather than a mysterious silence — but the fix is to have the files here.
for f in ort-wasm-simd-threaded.jsep.wasm ort-wasm-simd-threaded.jsep.mjs; do
  get "$ORT/$f" "$DEST/$f" || { echo "ERROR: missing $f" >&2; exit 1; }
done

echo "== $MODEL =="
for f in config.json tokenizer.json tokenizer_config.json; do
  get "$HF/$f" "$DEST/$f" || { echo "ERROR: missing $f" >&2; exit 1; }
done

# q8 (~86 MB) is what the model card recommends for wasm. fp32 is 326 MB, which
# is not a serious proposal for a camera; q4 saves 40 MB and sounds like it.
get "$HF/onnx/model_quantized.onnx" "$DEST/onnx/model_quantized.onnx" \
  || get "$HF/onnx/model_q8f16.onnx" "$DEST/onnx/model_quantized.onnx" \
  || { echo "ERROR: no quantised model_*.onnx could be downloaded." >&2; exit 1; }

echo "== voices =="
for v in $VOICES; do
  get "$HF/voices/$v.bin" "$DEST/voices/$v.bin" || { echo "ERROR: missing voice $v" >&2; exit 1; }
done

TOTAL=$(du -sk "$DEST" | cut -f1)
echo ""
echo "Bundled $((TOTAL / 1024)) MB into $DEST"
find "$DEST" -type f -exec sh -c 'printf "  %10s  %s\n" "$(wc -c < "$1" | tr -d " ")" "$1"' _ {} \;
echo ""
echo "Audition it before building:  sh -c 'cd app/html && python3 -m http.server 8000'"
echo "  then open http://localhost:8000/kokoro-test.html"
echo "Next: sh dev-loop.sh build"
