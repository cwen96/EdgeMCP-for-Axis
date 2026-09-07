#!/bin/sh
# Give the camera a voice, offline, in about 1 MB.
#
# Renders a fixed WORD LIST to G.711 mu-law with macOS's built-in `say` and
# `afconvert`, and bundles the fragments into the .eap. At runtime the app
# concatenates fragments and POSTs raw mu-law to the camera's audio output, so
# the camera speaks with no TTS engine on the device and no network anywhere.
#
# Why word fragments rather than whole sentences: Needle only ever emits calls
# from a closed set of tools with enum arguments, so reply.ts composes from a
# FINITE vocabulary. Concatenative synthesis of ~90 words covers every sentence
# the system can produce, in a fraction of the space of pre-rendered sentences,
# and new phrases need no new audio.
#
#   sh fetch-voice.sh                       # default vocabulary
#   sh fetch-voice.sh West South Dock Gate  # plus your own preset names
#   sh fetch-voice.sh clean
#
# Site-specific words (preset and scenario names) must be passed in — the script
# cannot know them. Anything missing at runtime is logged by name so you know
# exactly what to add.
set -eu
cd "$(dirname "$0")"

DEST=app/voice
VOICE="${VOICE:-Samantha}"      # `say -v ?` lists what you have

if [ "${1:-}" = "clean" ]; then
  rm -rf "$DEST"; echo "Removed $DEST — the camera falls back to silence."; exit 0
fi

command -v say >/dev/null 2>&1 || { echo "This needs macOS (say/afconvert)." >&2; exit 1; }
mkdir -p "$DEST"

# Everything reply.ts can say, plus numbers to compose counts and percentages.
WORDS="moving to panning left right up down home stop
relay on off
recording started stopped
overlay set showing switched
counting crossed today so far right now in for
alarm flagged
minutes minute seconds second percent
object objects car cars bus buses truck trucks bike bikes human people
scenario area line
no not found sure enough skipped failed dry run
i cannot do that with the tools have
and installed running firmware degrees presets
zero one two three four five six seven eight nine ten
eleven twelve thirteen fourteen fifteen sixteen seventeen eighteen nineteen
twenty thirty forty fifty sixty seventy eighty ninety hundred"

# Positional arguments are extra site words (preset names, area names).
for extra in "$@"; do WORDS="$WORDS
$extra"; done

echo "Rendering with voice '$VOICE' into $DEST"
COUNT=0
TMP=$(mktemp -d)
trap 'rm -rf "$TMP"' EXIT

for w in $WORDS; do
  # File name is the lower-cased word; the runtime looks words up this way.
  key=$(printf '%s' "$w" | tr '[:upper:]' '[:lower:]' | tr -cd 'a-z0-9')
  [ -n "$key" ] || continue
  out="$DEST/$key.wav"
  if [ -s "$out" ]; then continue; fi
  say -v "$VOICE" -o "$TMP/w.aiff" "$w" 2>/dev/null || { echo "  skip $w (say failed)"; continue; }
  # 8 kHz mono mu-law: what /axis-cgi/audio/transmit.cgi accepts as audio/basic.
  afconvert -f WAVE -d ULAW@8000 -c 1 "$TMP/w.aiff" "$out" >/dev/null 2>&1 \
    || { echo "  skip $w (afconvert failed)"; rm -f "$out"; continue; }
  COUNT=$((COUNT + 1))
done

TOTAL=$(du -sk "$DEST" | cut -f1)
echo ""
echo "Rendered $COUNT new fragments; $(ls -1 "$DEST" | wc -l | tr -d ' ') total, ${TOTAL} kB"
echo "Add site words any time:  sh fetch-voice.sh West South Dock"
echo "Next: sh dev-loop.sh build"
