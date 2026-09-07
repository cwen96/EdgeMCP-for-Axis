#!/bin/sh
# Package the EdgeMCP for Axis as a CamScripter microapp, for the two M1137
# units capped at AXIS OS 10.12 (Native SDK reverseProxy needs OS >= 11.8,
# so the FW12 build.sh/.eap path doesn't work there -- see camscripter/manifest.json
# and the discussion in this project's chat history for why).
#
# Unlike build.sh (Native SDK .eap via Docker, FW11/12), this needs no Docker
# and no ACAP SDK: CamScripter supplies the Node runtime on-device. We just
# compile the same TypeScript and zip dist/ + html/ + node_modules/ +
# package.json + the two CamScripter-only files (manifest.json, main.js).
#
# Everything under app/src and app/html is shared, unmodified, with the FW12
# build -- only the manifest, entry point, and packaging differ.
set -e
cd "$(dirname "$0")"

APP_DIR="app"
STAGE_DIR="camscripter-build"
VERSION="$(node -p "require('./$APP_DIR/package.json').version")"
OUT_ZIP="axis_mcp_camscripter_$(echo "$VERSION" | tr '.' '_').zip"

echo "=== Compiling TypeScript ($APP_DIR) ==="
(cd "$APP_DIR" && npm install && npm run build && npm prune --omit=dev)

echo "=== Staging $STAGE_DIR ==="
# Strip macOS .DS_Store metadata files from the source first -- on some mounted
# volumes a stray .DS_Store in the destination makes `cp -R` fail with
# "File exists" partway through the copy.
find "$APP_DIR/dist" "$APP_DIR/html" "$APP_DIR/node_modules" -name '.DS_Store' -delete 2>/dev/null || true
rm -rf "$STAGE_DIR" "$OUT_ZIP" 2>/dev/null || true
mkdir -p "$STAGE_DIR"
# Stamp package_version from app/package.json (the single source of truth,
# same as src/version.ts) so the CamScripter manifest can never drift.
node -e "
  const fs = require('fs');
  const m = JSON.parse(fs.readFileSync('camscripter/manifest.json', 'utf8'));
  m.package_version = process.argv[1];
  fs.writeFileSync('$STAGE_DIR/manifest.json', JSON.stringify(m, null, 2) + '\n');
" "$VERSION"
cp camscripter/main.js "$STAGE_DIR/"
cp "$APP_DIR/package.json" "$STAGE_DIR/"
cp -R "$APP_DIR/dist" "$STAGE_DIR/dist"
cp -R "$APP_DIR/html" "$STAGE_DIR/html"
cp -R "$APP_DIR/node_modules" "$STAGE_DIR/node_modules"
# Deliberately no bin/ -- CamScripter supplies Node; we don't bundle a runtime here.
find "$STAGE_DIR" -name '.DS_Store' -delete 2>/dev/null || true

echo "=== Zipping ==="
(cd "$STAGE_DIR" && zip -rq "../$OUT_ZIP" . -x '*.DS_Store')
rm -rf "$STAGE_DIR" 2>/dev/null || true

echo "Done: $OUT_ZIP"
echo "Install: camera UI -> System -> Apps -> CamScripter -> Package -> upload $OUT_ZIP"
echo "  (or POST http://<camera-ip>/local/camscripter/package/install.cgi, multipart field 'file', Basic auth)"
