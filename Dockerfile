# Standalone ACAP build for AXIS OS 11/12 (Native SDK), bundling a Node.js app.
# Target: ARTPEC-8 (aarch64) — Axis Q1656. One architecture per build via --build-arg ARCH.
#   docker build --build-arg ARCH=aarch64 --build-arg VERSION=12.11.0 -t needle_mcp:arm64 .
#   docker cp $(docker create needle_mcp:arm64):/opt/app/. ./build-arm64   # .eap lands here

ARG ARCH=aarch64
# SDK 12.11.0 is the floor for manifest schema 2.2.0 (2.0.0 needs 12.10, 2.1.0/2.2.0
# need 12.11). Building this manifest with an older SDK fails with
# "No schema matching schema version" — the two are a matched pair, do not bump
# one without the other.
#
# The Ubuntu suffix is part of the tag (axisecp/acap-native-sdk:<VER>-<ARCH>-<UBUNTU>).
# 12.6.0 shipped as ubuntu24.04; if 12.11.0 moved, the build fails at the FROM with
# a pull error rather than anything subtle — check Docker Hub tags and set OS_VERSION.
# AXIS OS 13 is a different image line again (13.0.0-alpha-<ARCH>-ubuntu26.04, and it
# requires a device on 13.0.33+), so that is a separate build target, not a bump here.
ARG VERSION=12.11.0
ARG OS_VERSION=ubuntu24.04
# The SDK image is a build-arg so it can be pointed at a LOCAL tag.
#
# Docker resolves the reference in FROM against the registry even when the image
# is already on disk — with BuildKit and with the classic builder — so a DNS
# failure breaks a build that needs nothing new ("lookup auth.docker.io: no such
# host"). Retagging the pulled image to a plain local name and passing it here
# keeps the build entirely offline. dev-loop.sh/release.sh do that automatically.
ARG SDK_IMAGE=axisecp/acap-native-sdk:${VERSION}-${ARCH}-${OS_VERSION}
ARG SDK_PLATFORM=linux/amd64
FROM --platform=${SDK_PLATFORM} ${SDK_IMAGE} AS builder

ARG ARCH
WORKDIR /opt/app

# Host Node (to run tsc) + fetch the ARM Node runtimes bundled into the .eap.
# Node 18/20 are fine on AXIS OS 11/12 (glibc >= 2.28).
ARG NODE_VERSION=20.11.0
RUN apt-get update && apt-get install -y curl wget xz-utils jq && \
    curl -fsSL https://deb.nodesource.com/setup_20.x | bash - && \
    apt-get install -y nodejs && \
    mkdir -p bin && \
    wget -q https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-arm64.tar.xz && \
    tar -xf node-v${NODE_VERSION}-linux-arm64.tar.xz && \
    cp node-v${NODE_VERSION}-linux-arm64/bin/node bin/node-arm64 && \
    wget -q https://nodejs.org/dist/v${NODE_VERSION}/node-v${NODE_VERSION}-linux-armv7l.tar.xz && \
    tar -xf node-v${NODE_VERSION}-linux-armv7l.tar.xz && \
    cp node-v${NODE_VERSION}-linux-armv7l/bin/node bin/node-armhf && \
    rm -rf node-v${NODE_VERSION}-linux-*

COPY app/ /opt/app/

# The Needle engine (bin/needle-<arch>, ~15 MB, weights baked in) is fetched on
# the host by fetch-needle.sh — it is not in git. Do NOT ${STRIP} it: the
# weights live in its sections and the SDK strip is a different toolchain.
RUN ls -la bin/ 2>/dev/null || true; \
    if [ ! -f bin/needle-arm64 ] && [ ! -f bin/needle-armhf ]; then \
      echo "WARNING: no Needle engine in app/bin — building without it." >&2; \
      echo "         run: sh fetch-needle.sh arm64   (Needle features stay disabled)" >&2; \
    else \
      echo "Needle engine present: $(ls -la bin/needle-* | tr -s ' ')"; \
    fi

# Production deps + compile TypeScript -> dist/
#
# `npm ci`, not `npm install`: ci installs EXACTLY what package-lock.json says
# and fails if the lock and package.json disagree. `npm install` re-resolves,
# so two builds of the same commit could put different dependency versions on
# a camera — and a camera is not something you roll back casually. Every
# dependency is pinned to an exact version for the same reason.
RUN npm ci && npm run build && npm prune --omit=dev

# GOTCHA #1: sourcing environment-setup* exports its own ARCH (e.g. "arm64"),
# clobbering the build arg. Capture TARGET_ARCH BEFORE sourcing and key off it.
RUN TARGET_ARCH="$ARCH" && \
    . /opt/axis/acapsdk/environment-setup* && \
    echo "Build TARGET_ARCH=[$TARGET_ARCH]" && \
    case "$TARGET_ARCH" in \
      aarch64) rm -f bin/node-armhf bin/needle-armhf; ${STRIP} bin/node-arm64 2>/dev/null || true ;; \
      armv7hf) rm -f bin/node-arm64 bin/needle-arm64; ${STRIP} bin/node-armhf 2>/dev/null || true ;; \
      *) echo "Unknown TARGET_ARCH=[$TARGET_ARCH]" >&2; exit 1 ;; \
    esac && \
    sed -i "s/\"architecture\": \"[^\"]*\"/\"architecture\": \"$TARGET_ARCH\"/" manifest.json && \
    chmod +x needle_mcp 2>/dev/null; \
    echo "=== active manifest.json ===" && cat manifest.json

# Build the .eap. GOTCHA #5: html/ is auto-included — do NOT pass it via -a.
# Add only the dirs/files acap-build won't include on its own. package.json is
# required at runtime by version.ts (require('../package.json')) — without
# `-a package.json` here it's missing from the installed package and the app
# crash-loops on every launch with MODULE_NOT_FOUND.
RUN . /opt/axis/acapsdk/environment-setup* && \
    grep architecture manifest.json && \
    acap-build . -a dist -a bin -a node_modules -a package.json && \
    echo "=== built .eap ===" && ls -la *.eap && \
    tar tzf *.eap 2>/dev/null | sed -n '1,40p'
