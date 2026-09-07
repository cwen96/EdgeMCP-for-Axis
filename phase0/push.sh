#!/bin/sh
# Mac side: copy the Phase 0 kit to the camera and run it over SSH.
#
#   sh push.sh 192.168.1.90 root
#
# Requires SSH enabled on the camera (System -> Network -> SSH) and the SSH
# user's password. AXIS OS 12 ships SSH off; if you can't or won't turn it on,
# use the no-SSH path in phase0/README.md instead — it runs the same script
# from inside the ACAP.
set -eu

IP="${1:?usage: sh push.sh <camera-ip> [ssh-user]}"
USER="${2:-root}"
HERE="$(cd "$(dirname "$0")" && pwd)"
BIN="$HERE/../app/bin/needle-arm64"

[ -f "$BIN" ] || { echo "Missing $BIN — run: sh fetch-needle.sh arm64" >&2; exit 1; }

echo "=== target dir on camera ==="
# The engine is 15 MB. /tmp on AXIS OS is tmpfs — that would spend RAM we are
# trying to measure. Prefer the SD card, fall back to /usr/local (flash).
DEST=$(ssh "$USER@$IP" 'if [ -d /var/spool/storage/SD_DISK ] && touch /var/spool/storage/SD_DISK/.w 2>/dev/null; then rm -f /var/spool/storage/SD_DISK/.w; echo /var/spool/storage/SD_DISK/needle_phase0; else echo /usr/local/needle_phase0; fi')
echo "$DEST"

ssh "$USER@$IP" "mkdir -p '$DEST'"
echo "=== copying (15 MB) ==="
scp "$BIN" "$USER@$IP:$DEST/needle"
scp "$HERE/tools.json" "$HERE/phase0.sh" "$USER@$IP:$DEST/"

echo "=== running ==="
ssh "$USER@$IP" "cd '$DEST' && chmod +x needle phase0.sh && sh phase0.sh"

echo ""
echo "Pull the log back with:"
echo "  scp $USER@$IP:$DEST/phase0.log ./phase0.log"
