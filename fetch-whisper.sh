#!/bin/sh
# Bundle offline speech-to-text into the ACAP, so the mic never leaves your LAN.
#
# Run on your Mac before building. Downloads transformers.js, the ONNX Runtime
# WASM, and quantised whisper-tiny.en into app/html/vendor/whisper/, which the
# camera then serves same-origin. After this the console's offline mode needs no
# internet at all — not on the camera, not in the browser.
#
#   sh fetch-whisper.sh          # ~45 MB, once
#   sh fetch-whisper.sh clean    # remove it, keep the .eap small
#
# The MICROPHONE IS YOUR BROWSER'S, not the camera's. Nothing here touches the
# camera's audio input.
#
# The ONNX Runtime WASM is the part that quietly breaks things: transformers.js
# fetches it from a CDN at runtime if it is not sitting next to the library, so a
# build "with the model bundled" can still reach for the internet on first use
# and fail on an air-gapped site. This script REQUIRES it and fails loudly if it
# cannot be found, rather than leaving you to discover it at the microphone.
set -eu
cd "$(dirname "$0")"

DEST=app/html/vendor/whisper
LIB_VER=3.0.2
ORT_VER=1.20.1
MODEL=Xenova/whisper-tiny.en
HF=https://huggingface.co/$MODEL/resolve/main
JSD=https://cdn.jsdelivr.net/npm/@huggingface/transformers@$LIB_VER/dist
ORT=https://cdn.jsdelivr.net/npm/onnxruntime-web@$ORT_VER/dist

if [ "${1:-}" = "clean" ]; then
  rm -rf app/html/vendor
  echo "Removed app/html/vendor — offline mode will report itself unavailable."
  exit 0
fi

mkdir -p "$DEST/models/$MODEL/onnx"

get() {   # get <url> <path> [optional]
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

echo "== transformers.js $LIB_VER =="
get "$JSD/transformers.min.js" "$DEST/transformers.min.js" \
  || { echo "ERROR: could not fetch transformers.min.js" >&2; exit 1; }

echo "== ONNX Runtime WASM (required for offline use) =="
WASM_OK=0
# Filenames differ between transformers.js and onnxruntime-web releases, so try
# the library's own dist first, then onnxruntime-web, then the older names.
for f in ort-wasm-simd-threaded.jsep.wasm ort-wasm-simd-threaded.jsep.mjs \
         ort-wasm-simd-threaded.wasm ort-wasm-simd-threaded.mjs; do
  if get "$JSD/$f" "$DEST/$f" || get "$ORT/$f" "$DEST/$f"; then
    case "$f" in *.wasm) WASM_OK=1 ;; esac
  fi
done
if [ "$WASM_OK" -eq 0 ]; then
  echo "" >&2
  echo "ERROR: no ONNX Runtime .wasm could be downloaded." >&2
  echo "Without it the browser would try to fetch it from a CDN at runtime," >&2
  echo "which defeats the point. Check the version pins at the top of this" >&2
  echo "script against what jsdelivr currently publishes." >&2
  exit 1
fi

echo "== $MODEL (quantised) =="
for f in config.json generation_config.json preprocessor_config.json tokenizer.json tokenizer_config.json; do
  get "$HF/$f" "$DEST/models/$MODEL/$f" || { echo "ERROR: missing $f" >&2; exit 1; }
done
for f in encoder_model_quantized.onnx decoder_model_merged_quantized.onnx; do
  get "$HF/onnx/$f" "$DEST/models/$MODEL/onnx/$f" || { echo "ERROR: missing $f" >&2; exit 1; }
done

TOTAL=$(du -sk "$DEST" | cut -f1)
echo ""
echo "Bundled $((TOTAL / 1024)) MB into $DEST"
echo "Files:"
find "$DEST" -type f -exec sh -c 'printf "  %8s  %s\n" "$(wc -c < "$1" | tr -d " ")" "$1"' _ {} \;
echo ""
echo "Next: sh dev-loop.sh build   (the .eap grows to roughly 93 MB)"
