# improvements.md — review of `EdgeMCP-for-Axis` (appName needle_mcp, 1.17.0)

Reviewed 2026-09-07 (rename applied same day) against the source in `app/src/` (269 tools across 34 modules — 259 literal `registerTool` calls of which 4 are factory templates expanded to 14, verified at runtime; `@modelcontextprotocol/sdk` resolved to 1.29.0, Node 20.11.0 bundled, ACAP Native SDK 12.6.0, manifest schema 1.7.4).

Verdict up front: the code is in good shape — clean guardrail layer, fail-closed classification, correct SHA-256 digest handling, stateless transport that survives `respawn`. Nothing here is broken today. But two things that happened since it was built change the picture: **AXIS OS 13 ships this month** and **MCP 2026-07-28 removed the initialize/session model**. Both are “act before the next release” items, not polish.

Priority order: P0 = will break or be blocked soon · P1 = real security/robustness gain · P2 = quality/token-cost · P3 = hygiene.

---

## P0 — AXIS OS 13 (September 2026)

Axis's own words: an SDK-12 build "will not automatically work on OS 13", and an incompatible ACAP triggers a whole-device rollback. Your Preflight project is built on this thesis; this ACAP is currently on the wrong side of it.

**P0.1 Manifest schema 1.7.4 → 2.x.** — ✅ **DONE AND BUILD-VERIFIED** (2026-09-07). Now `schemaVersion 2.2.0` with `vendorId: 19f191bb41` and `compatibleOsVersions: [{min: "12.10", max: "13"}]`. `appName`, `friendlyName`, `vendor`, `version`, `architecture`, `runMode` and all 13 `reverseProxy` entries carried over untouched. `embeddedSdkVersion`/`containers` were never present.  Was:  `app/manifest.json`. Schema v2 is mandatory for OS 13 and adds three required fields: `compatibleOsVersions`, `vendorId`, and `architecture` (already present). Your vendorId is `19f191bb41`. The Dockerfile `sed` that rewrites `architecture` still works on v2. Do this first — it is the cheapest change and it blocks everything else.

**P0.2 Rebuild against SDK ≥ 12.10 now, 13.0 when GA.** — ✅ **SDK 12.11.0 BUILD-VERIFIED** (2026-09-07); the 64-bit-time recompile of `bin/needle-arm64` and the 13.0-alpha image remain open. `Dockerfile` `ARG VERSION` 12.6.0 → **12.11.0** (the floor for schema 2.2.0), `OS_VERSION` left at ubuntu24.04. The 64-bit-time recompile of `bin/needle-arm64` and the move to the 13.0-alpha image are still open.  Was:  `Dockerfile` line `ARG VERSION=12.6.0`. Schema 2.0.0 needs SDK 12.10.0 minimum; the OS 13 alpha image is `axisecp/acap-native-sdk:13.0.0-alpha-aarch64-ubuntu26.04` (min device OS 13.0.33). Recompiling matters for the 64-bit-time requirement: the Node binary you bundle is upstream-built (fine), but `bin/needle-arm64` is your own native engine — confirm it was built with 64-bit `time_t`, or it is the thing that rolls the camera back.

**P0.3 Verify loopback VAPIX under "HTTPS-only by default".**  `app/src/vapix.ts` `rawRequest()` hardcodes `http.request` to `127.0.0.1:80` (`VAPIX_PORT` default `'80'`). If OS 13 disables plain HTTP on the device — including loopback — every one of the 269 tools dies with ECONNREFUSED. Test on the alpha before assuming loopback is exempt. Cheap insurance regardless: add an `https` path (`rejectUnauthorized: false` is acceptable for 127.0.0.1 — the camera's self-signed cert is the camera) selected by a `vapixScheme` setting, and make `vapixHostPort()` in `ptzControlWs.ts` follow it (`ws://` → `wss://`).

**P0.4 Mandatory signing.** — ◑ PARTLY DONE (2026-09-07). The blocker that would have failed the first portal upload is fixed and guarded; the portal step itself is manual and cannot be scripted.  Was:  Unsigned installs are removed on OS 13. Your signing flow is manual via the portal today (see the `axis-acap-signing` skill); fold it into `release.sh` so an unsigned `.eap` can never be uploaded to a GitHub release by accident.

**P0.5 PTZ continuous pan auto-stops after 10 minutes on OS 13.**  `ptz_continuous_move` / `ptzws_continuous_move` descriptions should say so, otherwise an agent that "starts a slow pan and forgets it" reads the stop as a fault.

---

## P0 — MCP spec 2026-07-28

The July spec made the protocol stateless the way you already run it — but it did so by *removing* `initialize`/`initialized`, `Mcp-Session-Id`, the GET stream and `ping`, adding `server/discover`, requiring `Mcp-Method`/`Mcp-Name` headers on POST, a `resultType` on every result, and `ttlMs`/`cacheScope` on `tools/list`. Clients on the new revision will not speak to a 1.x SDK server; the 12-month deprecation window means 2025-era clients will keep working, but new ones (Claude Desktop/Code, Gemini, ChatGPT connectors) will move.

**P0.6 Move to the v2 SDK.** — ✅ DONE (2026-09-07). Serving both protocol eras, verified over live HTTP. See the phase note below.  Was:  `app/package.json`. v1 (`@modelcontextprotocol/sdk`) does not implement 2026-07-28; v2 is split into `@modelcontextprotocol/server`, `@modelcontextprotocol/core`, and `@modelcontextprotocol/node` (or `@modelcontextprotocol/express`). The HTTP entry is `createMcpHandler(factory)` with `legacy: 'stateless'` (default) — it serves **both** 2025 and 2026 clients on one endpoint with no branching. Your `handleMcpPost` (server-per-request) maps onto `factory` almost 1:1. Costs: **zod ≥ 4.2 is mandatory** (zod 3 fails silently at tool registration — you are on 3.25); raw shapes must be wrapped in `z.object()` (grep `inputSchema: {}` → `inputSchema: z.object({})`); `extra` → `ctx`. Migration guide: ts.sdk.modelcontextprotocol.io/v2/migration.

**P0.7 Set cache hints deliberately.** — ✅ DONE (2026-09-07). `cacheHints: { 'tools/list': { ttlMs: 3_600_000, cacheScope: 'private' } }`; confirmed on the wire for 2026 clients and correctly absent for 2025 ones.  Was:  With v2, `ServerOptions.cacheHints` defaults to `ttlMs: 0` ("never cache"). Your tool list only changes when the ACAP is upgraded — set `ttlMs` to something like 3 600 000 with `cacheScope: 'private'`. This is the single biggest token saving available to you (see P2.1) because clients stop re-fetching 269 schemas per turn.

**P0.8 `describeMcp()` in `logbuf.ts` keys on `initialize`/`clientInfo`.**  Under 2026-07-28 there is no initialize; the client identifies itself per-request in `_meta['io.modelcontextprotocol/clientInfo']`. The Live Log logo detection will silently degrade to UA-only for new clients. Read both.

---

## P1 — security & robustness

**P1.1 Timing-unsafe bearer compare.** — ✅ DONE (2026-09-07). Replaced with `safeEqual()` (SHA-256 both sides, then `crypto.timingSafeEqual`), which removes the length leak too.  Was:  `bootstrap.ts` `bearerGate()`: `auth === \`Bearer ${token}\``. Use `crypto.timingSafeEqual` on equal-length buffers. Two lines.

**P1.2 Direct port is plaintext HTTP on `0.0.0.0` with a bearer token.**  Same file, `syncDirectServer()`. The token crosses the LAN in clear on every call, and OS 13's HTTPS-default posture makes this stand out in an audit. Options, in order of effort: bind to a specific interface / allow-list CIDRs in settings; serve it over `https.createServer` with the camera's own cert read from disk (or a self-signed one generated on first boot into `PERSISTENT_DATA_PATH`); or drop the direct port for OS 13 and point clients at the reverse-proxy path (the SDK v2 client handles digest → no, it does not; see P1.3).

**P1.3 The reason the direct port exists — clients can't do digest — has an official answer now.** — ✅ DONE (2026-09-07). The 401 now carries `WWW-Authenticate: Bearer realm="EdgeMCP for Axis"`.  Was:  MCP auth is OAuth 2.1 resource-server style. Full OAuth on a camera is overkill, but the spec-conformant middle ground is: keep `/local/needle_mcp/mcp` behind the camera's admin digest **and** advertise the bearer scheme in a `WWW-Authenticate` on 401 from the direct port so clients that support static bearer (all major ones) prompt for it instead of failing. Today the 401 body is JSON-RPC only; add the header.

**P1.4 No `Origin` / Host validation (DNS-rebinding).** — ✅ DONE (2026-09-07). `originValidation(['localhost','127.0.0.1','[::1]'])` from `@modelcontextprotocol/node`, on the direct listener, ahead of the bearer gate.  Was:  Neither `buildPrimaryApp` nor `buildDirectApp` checks `Origin`. v1 SDK has `enableDnsRebindingProtection` + `allowedHosts` on `StreamableHTTPServerTransport`; v2 has the equivalent on the handler. The reverse-proxy path is protected by digest, but the direct port is exactly the case rebinding targets (browser on the LAN → `http://<camera>:8000/mcp`). Turn it on; allow the camera's own hostname/IP and `127.0.0.1`.

**P1.5 Two tools fall into the fail-closed bucket by accident.** — ✅ DONE (2026-09-07). Both now `operate`; the split is readonly 154 / operate 78 / full 37.  Was:  `guardrails.ts` `toolLevel()` returns `'full'` for anything unclassified; that catches `ptzws_continuous_move` (`ptzControlWs.ts:187`) and `audio_set_global_settings` (`audio.ts:168`). Both should be `operate` — the WS move is the same operation as `ptz_continuous_move`, which *is* in `OPERATE_TOOLS`. At the default `operate` level an agent that picks the WS variant is refused for no reason. I verified the full classification against the tool list: these two are the only mismatches; the 23 read-only tools whose names contain write-ish substrings (`*_get_settings`, `*_list_*`, `ptz_preset_list`…) are all correctly read-only.

**P1.6 Add a unit test for exactly that.** — ✅ DONE (2026-09-07). `app/test/tools.test.js`, 8 tests, `npm test` (`tsc && node --test`). Confirmed it catches the bug class: deleting the `ptzws_continuous_move` line makes it fail with the tool named. `tsconfig` only includes `src/**`, so the test never reaches `dist/` or the `.eap`.  Was:  There are zero tests. One Node test file that imports every `register*Tools` into a stub `McpServer`, collects names, and asserts (a) no name maps to `'full'` unless it is in `FULL_TOOLS`, (b) no duplicates, (c) deterministic order, would have caught P1.5 and protects every future tool. `node --test`, no framework.

**P1.7 Rate limiter is global, not per-client.** — ✅ DONE (2026-09-07). Buckets keyed by listener plus presenting credential, reaped when their window empties.  Was:  `guardrails.ts` `allCalls`/`writeCalls`. One runaway agent on the direct port locks out the operator on the reverse proxy. Key the windows by `req.ip` (or by bearer token) — the guardrail check already runs inside the request; pass a client key through `createMcpServer(clientKey)`.

**P1.8 Concurrent digest `nc` ordering.**  `vapix.ts` caches one challenge per host and increments `nc` per call. Parallel tool calls (agents do issue them) can put `nc` on the wire out of order; AXIS OS tolerates it today, but OS 13's stricter auth stack is the kind of place that stops tolerating it. Serialize the increment+send with a tiny promise queue per host, or accept the 401→retry path as the fallback and make sure it is exercised by a test.

**P1.9 `vapixPass` is plaintext JSON in `localdata/settings.json`.** — ✅ DOCUMENTED (2026-09-07) in SECURITY.md, with the reasoning and the mitigation. The pre-uninstall wipe is still open.  Was:  Readable by any admin with shell/SSH on the camera, so the exposure is bounded — but note it in `SECURITY.md`, and wipe the file in the ACAP pre-uninstall script (OS 13 changes those script rules anyway, P0.2).

---

## P2 — quality and token cost

**P2.1 269 tools is too many to hand every client on every turn.** — ◑ (a) DONE, (c) DONE, (b) open (2026-09-07). Access-level filtering shipped; profiles still to do.  Was:  A `tools/list` response is **176 KB / ~44 000 tokens** (measured, not estimated — a fifth of a 200k context window just to introduce the toolset); without cache hints (P0.7) that is paid per conversation turn by many clients, and it degrades tool selection accuracy. Three compounding fixes: (a) **filter `tools/list` by the configured access level** — at `readonly` there is no reason to advertise the 115 tools the server will refuse; today the refusal happens at call time, costing a round trip and confusing the model; (b) **profiles** — an operator setting like `toolProfile: core | ptz | analytics | camstreamer | all` that gates registration (Needle already has `profiles.ts` for the same reason; reuse it); (c) **deterministic ordering** — the spec now asks for it explicitly for prompt-cache hits; your registration order is already deterministic, so just don't break it.

**P2.2 Register once, not per request.** — ✅ DONE (2026-09-07). `toolCatalog()` builds the table once per process through a collector stand-in; `createMcpServer()` replays it. 3.66 ms → 1.76 ms per POST on a dev machine (the ARTPEC-8 saving is proportionally larger).  Was:  `bootstrap.ts` `handleMcpPost()` builds a fresh `McpServer` and re-runs all 62 `register*Tools` calls (each converting zod → JSON Schema) on **every POST**, on an ARTPEC-8. Stateless does not require rebuilding the tool table — only the transport must be per-request. Build the tool registry once at boot into a plain array of `{name, config, cb}` and replay it into each per-request server (or, with v2, let `createMcpHandler`'s factory return a server whose registrations come from that cached table). Measure `tools/list` latency before/after; I'd expect 5–10× on this CPU.

**P2.3 Tool annotations are missing entirely.** — ✅ DONE (2026-09-07). `toolAnnotations()` in `guardrails.ts` derives all four hints from `toolLevel()`, injected in the `mcpServer.ts` registration interceptor so all 269 tools get them from one place — a tool cannot claim `readOnlyHint` while the guardrail treats it as a write, and the test asserts it. 154 read-only, 19 destructive, 50 idempotent.  Was:  No `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` anywhere in `app/src/tools/`. You already *have* the classification in `guardrails.ts` — emit it: `readonly` → `readOnlyHint: true`; `reboot_camera`, `factory_default`, `*_remove`, `*_delete`, `log_clear_persistent` → `destructiveHint: true`; URL builders (`get_rtsp_url` etc.) → `openWorldHint: false`. Clients use these to decide when to ask the human before calling; today every tool looks equally dangerous.

**P2.4 No `outputSchema` / `structuredContent`.** — ◑ PARTIAL (2026-09-07): pretty-printing dropped from `jsonResult()`, measured at **24 % of payload** across seven real `status.cgi` captures in `phase0/results/`. `outputSchema` still to do.  Was:  Every result is `JSON.stringify(obj, null, 2)` in a text block (`util.ts` `jsonResult`). Pretty-printing alone inflates token cost ~30 %; drop the `null, 2`. Beyond that, the high-frequency read tools (`get_device_info`, `ptz_query`, `aoa_get_object_counts`, `get_system_status`) deserve an `outputSchema` so clients can bind results without re-parsing; do it for the top ten, not all 269.

**P2.5 Snapshot default size.**  `take_snapshot` (`imaging.ts:125`) already accepts `resolution`/`compression`, but omitting them means "camera default" — on a Q1656 that is a 4 MP JPEG, ~1.5–2 MB of base64 per look, and agents omit optional params almost always. Default to `640x360` when unspecified and say so in the description; the agent can ask for full-res when it needs to read a plate.

**P2.6 Needle should consume the same tool table.** — ❌ **WITHDRAWN (2026-09-07): this recommendation was based on a misreading.**  Was:  `needle/toolBridge.ts` and `mcpServer.ts` are two registries of the same tools. Once P2.2 exists, both can read it; drift between what Needle can call and what MCP exposes goes away.

---

## P3 — hygiene

**P3.1 Node 20 is EOL (30 Apr 2026).**  `Dockerfile` `ARG NODE_VERSION=20.11.0` — also 20.11 is far behind 20.x security patches. Move to **Node 24 LTS** (glibc ≥ 2.28 — fine on AXIS OS 12/13). Node 24 also makes `closeAllConnections()` a typed method (`bootstrap.ts` casts around it).

**P3.2 `package.json` says `^1.12.0`, lock says 1.29.0.** — ✅ DONE (2026-09-07). Every dependency pinned exact, and the Dockerfile now runs `npm ci` rather than `npm install`.  Was:  Pin exact versions in a camera package — you cannot roll a camera fleet back with `npm ci`. Same for `express` (4.22.2; Express 5 is current, not urgent) and `ws`.

**P3.3 `app/github-upload/` is a stale full copy of `src/`.** — ✅ DONE (2026-09-07). Moved to `_to_delete/`; nothing referenced it.  Was:  Anything you fix in `src/` is not fixed there. Delete it and let `release.sh` produce the publishable tree.

**P3.4 Loose files in the project root:** empty `1.11.0`, `Needle` (177 bytes), `*.eap copy`, `.devloop-stash/`, `.release-stash/`, and eleven `.eap` builds totalling ~500 MB. `.gitignore` already excludes `*.eap`; move the kept ones into `releases/` as the ignore rule expects.

**P3.5 The repo is not a git repository** (no `.git` here — presumably the GitHub copy lives elsewhere). If this folder is the working copy, `git init` and push; a review without history is a review without "why".

**P3.6 `version.ts` requires `package.json` at runtime** — and `manifest.json` must be bumped separately. Have `release.sh` write both from one `VERSION` file, or have the Dockerfile inject the version into `manifest.json` with the same `sed` it already uses for `architecture`.

**P3.7 `express.json({ limit: '4mb' })` on the MCP route is generous** for JSON-RPC; 1 MB is plenty and shrinks the DoS surface on the direct port.

---

## Naming — done (2026-09-07)

Renamed to **EdgeMCP for Axis**. Shipping under "Axis MCP Server" used Axis's mark as the product name, which is the thing trademark owners object to; "EdgeMCP for Axis" puts an ownable name first and uses "for Axis" descriptively.

Applied:

- `manifest.json` `friendlyName` → `EdgeMCP for Axis` (**`appName` stays `needle_mcp`** — install path, reverse-proxy prefix `/local/needle_mcp/mcp`, and every existing client config are unchanged, so installs and configs in the field keep working).
- `package.json` `name` and the `McpServer({ name })` identity → `edgemcp-for-axis` (this is the string MCP clients display).
- Log prefix `[needle-mcp]` → `[edgemcp]`; `status.cgi` `app` field → `edgemcp-for-axis`; VAPIX `context:` field → `edgemcp` (write-only, echoed in camera logs).
- Settings UI title/heading, the guardrail refusal text, README, Marketing.md, SECURITY.md, plan.md, and the GitHub Pages landing page.
- All repo/Pages links → `github.com/kotyzap/EdgeMCP-for-Axis` and `kotyzap.github.io/EdgeMCP-for-Axis/`. **Still to do by hand: rename the repo on GitHub** (old URLs then redirect) and confirm Pages republishes.
- Trademark notice added to the README, Marketing.md, the settings-page footer and the landing-page footer: "AXIS is a trademark of Axis AB. EdgeMCP for Axis is an independent project, not affiliated with or endorsed by Axis Communications."

Tool counts were drifting across surfaces (README said 268/37, Marketing 266/38, the landing page still said 55/12 from v1). Counted at runtime from a built `createMcpServer()`: **269 tools across 34 modules** — 154 read-only, 76 operate, 39 full. All four surfaces now say that. P1.6's test should print the number so it can never drift again.

## Status — 1.18.0 batch (2026-09-07)

Applied and verified in this order: **P1.1, P1.5, P2.3, P1.6, P2.4 (partial)**. `tsc` clean, `npm test` 8/8, and each change re-checked against a freshly built `createMcpServer()`. No `.eap` built — deferred to a major phase.

Two numbers moved: the access split is now readonly 154 / operate 78 / full 37 (was 154/76/39 — the two P1.5 tools), and `npm test` prints `269 tools across 34 modules` on every run, so the docs have a source of truth to copy from.

Not started: **P0.1/P0.2** (manifest schema v2 + SDK 12.10/13) — these two must land together and neither can be verified without a build, so they belong at the front of the next phase, not bolted onto this one. Then P0.3 on the OS 13 alpha, then the SDK-v2 migration (P0.6/P0.7 with P2.1/P2.2).

## Status — schema v2 phase (2026-09-07)

**P0.1 + P0.2 applied together**, because they are a matched pair: schema 2.2.0 against the old SDK 12.6.0 fails with "No schema matching schema version".

Two decisions taken, both yours:

- **v2-only, no legacy variant.** Schema v2 imposes an AXIS OS 12.10 floor, so the package no longer installs below that. The M1137 on 10.12 is out of scope from here. armv7hf remains a build target for ARTPEC-7 devices on 12.10+.
- **`max: "13"`.** This is the declaration that keeps the app installed through an OS 13 upgrade instead of triggering the device-wide rollback. It is currently a statement of intent: it becomes true once P0.3 passes on the alpha and `bin/needle-arm64` is confirmed 64-bit-time clean. Until then it is the one claim in the manifest not backed by a test.

**Verification.** No Docker in the review environment, and no published JSON schema to validate against, so `acap-build` remains the authority and the first build is the real test. What is guarded meanwhile: `app/test/manifest.test.js`, 11 tests — schema is v2, every v2-required field present, removed fields absent, `vendorId` is 10-char hex, `compatibleOsVersions` has min and max, the min is not below the schema's own floor, `architecture`/`runMode` are legal values, manifest and `package.json` versions agree, the `/mcp` proxy entry survives with `access: admin`, and `appName` still matches the launcher file. Each was checked by breaking it: reverting to 1.7.4, dropping `vendorId` and renaming `appName` each fail the suite with the right message.

**Deliberately not bundled here:** the Node 20 → 24 bump (P3.1). It changes the bundled runtime, and putting it in the same untested build as a schema migration means a failure tells you nothing about which change caused it.

**What the first build will tell you**, in the order it can fail: a pull error at `FROM` means 12.11.0 does not pair with ubuntu24.04 (check Docker Hub tags, set `OS_VERSION`); "No schema matching schema version" means the SDK is still resolving to an older image; a complaint about `vendor` means schema v2 dropped that field and it should go, leaving `vendorId`. Suite total is now **19 tests**.

## Status — catalog + filtering phase (2026-09-07)

**P2.2 and P2.1(a)+(c) applied.** Measured before and after rather than asserted:

| | before | after |
|---|---|---|
| `createMcpServer()` per POST | 3.66 ms | **1.76 ms** |
| `tools/list` @ full | 269 tools · 176 KB · ~44 000 tok | unchanged |
| `tools/list` @ operate (default) | 269 tools · 176 KB · ~44 000 tok | **232 tools · 145 KB · ~36 400 tok** |
| `tools/list` @ readonly | 269 tools · 176 KB · ~44 000 tok | **154 tools · 90 KB · ~22 400 tok** |

Timings are from a dev machine; the ARTPEC-8 saving is proportionally larger, and the token figures are exact regardless of hardware. Note the corrected estimate above: the list is 176 KB, roughly double what this document originally guessed, which makes P0.7 (cache hints) worth more than it looked.

**Verified end-to-end**, not just by unit test: booted `dist/bootstrap.js` on a local port and spoke real MCP to it over HTTP. `initialize` returns `serverInfo.name: edgemcp-for-axis`; `tools/list` returns 232 tools at the default level with `reboot_camera` absent and `ptzws_continuous_move` present (the P1.5 fix, confirmed live); annotations are on the wire; `status.cgi` reports the new app id.

**Known tradeoff introduced.** A client holding a tool list from before the operator lowered the access level now gets `-32602 Tool not found` instead of the guardrail's explanatory "disabled by the camera operator — an administrator can change this on the settings page". Filtering removes the tool from the server, so the SDK rejects it before `checkGuardrails()` can explain. The call is still correctly refused — this is a message-quality regression, not a security one — but it is worse for a human debugging why an agent cannot reboot the camera. Restoring the explanatory message means registering the refused tools after all, which is the cost this change exists to avoid; a `list_disabled_tools` helper would be the cheaper middle ground if it proves annoying in practice.

Suite is now **25 tests**. Two of them had to be rewritten during this change: they asserted whole-table invariants against the registered set, which filtering made access-level-dependent. The suite now distinguishes `names` (the whole catalog) from `registeredNames` (what this camera advertises), and a comment says why.

## Status — SDK v2 groundwork (2026-09-07)

**zod 3.25 → 4.5 is done and verified**, and it turned out to be separable from the SDK swap, which is worth knowing: the migration guide presents zod ≥ 4.2 as part of the v2 move, but zod 4 runs correctly under the **v1** SDK. Confirmed rather than assumed — `tsc` clean, 25/25 tests, and over live HTTP: all 269 schemas still generate, `.describe()` text survives on 93 tools, and `take_snapshot {compression: 150}` is still rejected, with a zod 4-shaped error. So the zod major is now proven on its own instead of arriving inside one untestable change with the SDK.

**The v2 packages are real and installed**: `@modelcontextprotocol/server`, `/core`, `/node`, all at 2.0.0. `@modelcontextprotocol/sdk@1` is still the one in use.

**What remains for the swap**, now scoped precisely:

1. **258 `inputSchema: { … }` raw shapes across 34 files → `z.object({ … })`.** These cannot be done ahead of the swap: v1 `registerTool` takes a raw `ZodRawShape` and v2 takes a `z.object`, so the wrap and the SDK change must land together. This is the mechanical-but-risky part — it needs brace matching, not a regex.
2. **Imports** — `@modelcontextprotocol/sdk/server/mcp.js` → the v2 subpaths, in `mcpServer.ts` and all 34 tool modules.
3. **`bootstrap.ts`** — `StreamableHTTPServerTransport` → `createMcpHandler(factory)` with `legacy: 'stateless'` (the default), which serves 2025-era and 2026-07-28 clients from the one endpoint. `handleMcpPost` maps onto `factory` almost directly, and **P2.2's `toolCatalog()` is already the shape the factory wants**.
4. **P0.7 cache hints** — `ServerOptions.cacheHints` defaults to `ttlMs: 0`. Given the measured 176 KB / 44 000-token list, this is the highest-value line in the whole migration.
5. **`extra` → `ctx`** in tool callbacks, and the three new error classes.

**Rollback point exists**: commit `8d2e6b8` on `master` holds everything through the manifest v2 work. The zod 4 change is in the working tree but **uncommitted** — see the git note below.

### Git in this folder — read before relying on it

`git init` succeeded and the baseline commit is real, but the Cowork mount this session works through **cannot delete files**. Git needs to unlink its own lock and temp files, so every write operation leaves an `index.lock`/`HEAD.lock` behind and the next command refuses to run. Reads (`log`, `diff`, `status`) are fine.

Consequence: **run git from your own terminal**, where deletes work normally. The repo is valid; only this session's access to it is degraded. First things to do there:

```
cd "/Volumes/External SSD/Claude/Projects/EdgeMCP-for-Axis"
rm -f .git/*.lock && rm -rf .gitjunk     # .gitjunk holds locks I could not delete
git status                                # the zod 4 bump is waiting to be committed
git remote add origin git@github.com:kotyzap/EdgeMCP-for-Axis.git
```

`.gitignore` gained `app/html/vendor/` and `app/bin/` — 200 MB of model weights and binaries that `fetch-*.sh` downloads and the Dockerfile explicitly says are not in git. Without those lines the first commit would have carried all of it. The tracked tree is 483 files / 16 MB.

## Status — SDK v2 migration COMPLETE (2026-09-07)

Running on `@modelcontextprotocol/server` / `/core` / `/node` / `/client` 2.0.0 with zod 4.5. `@modelcontextprotocol/sdk@1` is uninstalled.

**The migration was a fraction of the size this document predicted, and the reason matters.** The plan called for rewriting 258 `inputSchema: { … }` raw shapes across 34 files, because the migration guide states raw shapes must be wrapped in `z.object()`. Reading the *installed* type definitions instead of the guide shows a second `registerTool` overload:

> `/** @deprecated Wrap with z.object({...}) instead. Raw-shape form: inputSchema/outputSchema may be a plain { field: z.string() } record; it is auto-wrapped with z.object(). */`

Deprecated, but functional and auto-wrapping. So the 258-site rewrite is **deprecation cleanup that can happen incrementally at any time**, not a migration prerequisite. What actually changed: import paths in 37 files (mechanical), and the transport wiring in `bootstrap.ts`. Two real files.

**What changed**

- `bootstrap.ts` — `StreamableHTTPServerTransport` → `createMcpHandler(() => createMcpServer(), { legacy: 'stateless' })`, bridged to Express by `toNodeHandler` from `@modelcontextprotocol/node`. The handler is built once per process; the factory is what runs per request, so it holds no cross-request state — which is what 2026-07-28 requires, having removed protocol sessions. The parsed body is handed to the adapter explicitly, since `express.json()` has already consumed the stream.
- `mcpServer.ts` — `cacheHints` on the `McpServer` constructor (P0.7).
- 37 modules — `@modelcontextprotocol/sdk/server/mcp.js` → `@modelcontextprotocol/server`; `inMemory.js` → same package; the Needle bridge's `Client` → `@modelcontextprotocol/client`.

**Verified over live HTTP, both eras, against the real `bootstrap.js`**

| | 2025-06-18 client | 2026-07-28 client |
|---|---|---|
| handshake | `initialize` negotiates | none needed — `server/discover` advertises the revision |
| `tools/list` | 232 tools | 232 tools, `resultType: "complete"` |
| cache fields | absent (correct — a 2026 construct) | `ttlMs: 3600000`, `cacheScope: "private"` |
| `tools/call` | executes | executes, enveloped with `serverInfo` |
| bad envelope | n/a | rejected with `-32602` naming the missing key |

`test/protocol.test.js` spawns the real app and asserts every row of that table, including that a 2025 client never receives cache fields and that `ttlMs` never silently returns to the 0 default. Suite is now **33 tests**.

**Still open on the deprecation front:** the 258 raw-shape call sites. They work today and will keep working until the overload is removed; wrapping them is a mechanical pass to schedule, not a blocker.

**Not done here:** P1.4 origin/host validation, even though `@modelcontextprotocol/node` now exports `originValidation`, `hostHeaderValidation` and `localhostOriginValidation` — which makes it nearly free. It needs one behavioural check first: whether those guards reject requests with **no** `Origin` header. Non-browser MCP clients do not send one, so wiring it in blind could lock out every real client. That check belongs in its own step.

## Status — hardening pass (2026-09-07)

**P1.3, P1.4, P1.7 applied; P1.9 documented.** Suite is now **43 tests**.

**P1.4** was the one I had deferred pending a behavioural question — whether the guard rejects requests with no `Origin`. The installed docs answer it directly: *"Requests without an `Origin` header pass (non-browser MCP clients do not send one); a present value that is not allowed... is rejected with 403."* That is exactly the shape of the threat, so it was safe to wire. Verified live, all five cases:

| request | result |
|---|---|
| no `Origin` (a real MCP client) | 200 — passes |
| `Origin: http://evil.example.com` | **403** |
| `Origin: http://localhost:3000` | 200 |
| wrong token, no Origin | 401 + `WWW-Authenticate` |
| evil Origin **and** wrong token | **403** — the guard runs before the token comparison |

That last row matters: a rebound request must never reach the token check, or the response timing distinguishes a valid token from an invalid one on a request that was going to be refused anyway.

**P1.7** turned out to be cleaner under SDK v2. The serving entry hands the factory an `McpRequestContext`, so `bootstrap.ts` now builds one handler per listener and keys rate-limit buckets by channel (`proxy` / `direct`) plus a hash of the presenting credential. Two LAN clients with different tokens no longer share a budget, and an agent looping on the direct port can no longer starve the operator arriving through the camera's authenticated proxy. Buckets are reaped when their windows empty, so the map cannot grow without bound. Keying per source IP would be finer, but the entry passes a web-standard `Request`, which carries no peer address.

The new tests were checked against a deliberate regression — pointing every bucket back at one global key fails both of them by name.

**P1.9** is documentation, not a code change, and deliberately so: an ACAP has no device keystore to hold a secret an unattended service must read back at boot, so the honest move is to state the property and its bounds rather than pretend to solve it. `SECURITY.md` gained two sections covering credentials at rest and the direct port's plaintext exposure.

## Pre-build verification done off-camera (2026-09-07)

Docker is not reachable from the review environment (no daemon in either the local VM or the cloud container), so the `.eap` build has to happen on the workstation. Everything short of it has been checked:

- **Production install path**, mirroring the Dockerfile exactly — `npm install && npm run build && npm prune --omit=dev` in a clean tree, then boot. The four `@modelcontextprotocol` packages survive the prune and `typescript` is correctly gone. The pruned tree serves 232 tools to a 2025 client and 232 with `resultType: complete, ttlMs: 3600000` to a 2026 client. **This is the check that matters most before a camera install**: a runtime package accidentally listed as a devDependency compiles and tests fine and then crash-loops on the camera with `MODULE_NOT_FOUND`.
- Manifest is valid schema 2.2.0, versions agree with `package.json`, no unmet deps, no trace of the v1 SDK, `bin/needle-arm64` present.
- All three build scripts corrected from the stale hardcoded `VERSION=12.6.0`.

### Post-install checks on the Q1656

Once the `.eap` installs, in this order — each one isolates a different layer:

1. `https://<cam>/local/needle_mcp/status.cgi` → `{"app":"edgemcp-for-axis","version":"1.17.0",...}`. Proves the app started, found a writable data dir, and the reverse proxy routes. If this 404s, the manifest's `reverseProxy` block did not survive the schema-v2 migration.
2. Enter VAPIX credentials on the settings page, reload `status.cgi` → expect `"vapix":{"ok":true,...}` with the device properties. Proves the digest client still reaches the camera **from inside the ACAP**, which is the P0.3 question (whether AXIS OS still serves plain HTTP on loopback).
3. `tools/list` from Claude Desktop/Code → expect 232 tools at the default `operate` level, and `reboot_camera` absent from that list.
4. Call something harmless and read-only — `get_device_info` — to prove the whole path: proxy → handler → guardrail → catalog → VAPIX → compact JSON back.
5. Watch the Live Log while doing it. Every request, tool call and refusal should appear, prefixed `[edgemcp]`.

If step 1 works and step 2 fails, the schema/SDK migration is fine and the problem is the OS 13 HTTPS-on-loopback question — a different fix (`vapixScheme`) and not a reason to revert anything.

## BUILD VERIFIED (2026-09-07)

`sh build.sh arm64` produced **`EdgeMCP_for_Axis_1_17_0_aarch64.eap`** (147 MB) against `axisecp/acap-native-sdk:12.11.0-aarch64-ubuntu24.04`. Every open question from the migration is now answered by `acap-build` itself rather than by inference:

- **Schema 2.2.0 accepted.** The manifest validated. P0.1 is real, not assumed.
- **`vendor` survives schema v2.** The field descriptions never said either way and I kept it on that uncertainty; the build confirms it is still legal alongside `vendorId`.
- **SDK 12.11.0 pairs with `ubuntu24.04`.** The tag existed; no `OS_VERSION` change needed.
- **The filename derives from `friendlyName`**, so the rename flows through to releases with no script change — as predicted.

Verified by unpacking the artifact:

| check | result |
|---|---|
| shipped manifest | `schemaVersion 2.2.0`, `vendorId 19f191bb41`, `compatibleOsVersions 12.10–13`, `architecture aarch64` |
| `reverseProxy` | all 13 entries intact; `mcp` → `localhost:32554/mcp`, `access: admin` |
| MCP packages | `client`, `core`, `node`, `server` — **no `@modelcontextprotocol/sdk` v1** |
| dev deps | `typescript` absent (0 files) — the prune worked |
| zod | 4.5.4 |
| entrypoint | `dist/bootstrap.js`, `needle_mcp` launcher, and `package.json` (which `version.ts` requires at runtime) |

**Still unverified — and only a camera can answer it:** whether the app *runs* there. The build proves the package is well-formed and complete; it says nothing about the ARTPEC-8 runtime. The post-install sequence below is what closes that gap, and step 2 in particular is the P0.3 question.

**Note on signing:** this `.eap` is unsigned, which AXIS OS 12 accepts. AXIS OS 13 removes unsigned installs, so P0.4 (folding the signing step into `release.sh`) becomes blocking before any OS 13 deployment — not before this test.

## ON-CAMERA VERIFICATION — PASSED (2026-09-07)

Installed on the bench **Q1656, ARTPEC-8, AXIS OS 12.11.77**, from the 34 MB `--minimal` package. Every change made today confirmed on real hardware, not just in tests:

| what | evidence |
|---|---|
| Schema v2 install | app installs, starts, settings page served — the `reverseProxy` block survived |
| Rename | header reads "EdgeMCP for Axis v1.17.0" |
| VAPIX over loopback | `VAPIX: connected · Q1656 · 12.11.77` |
| SDK v2 transport | `tools/list` answers over the direct port |
| P2.1 filtering | **232** tools at Operate; `reboot_camera` correctly **absent** |
| P1.5 fix | `ptzws_continuous_move` **present** (was silently refused before) |
| P2.3 annotations | on the wire: `readOnlyHint: true` on `get_device_info` |
| P2.4 compact JSON | result is `{"status":200,"data":{...}}` — no pretty-print padding |
| Full chain | `get_device_info` returns real properties: ProdNbr Q1656, Soc Axis Artpec-8, Version 12.11.77 |
| P1.4 / bearer | direct port refused the stale token with 401, accepted the new one |

The 401 that appeared first was the security default working as designed: a reinstall wipes `localdata/settings.json`, so enabling the direct port minted a **fresh** token and the old client credential no longer matched.

**Important scope limit:** this validates the stack on **AXIS OS 12.11.77**. It does **not** close P0.3 — the loopback-HTTPS question is specifically about AXIS OS 13's HTTPS-only default, and that still needs the alpha. Nor does it exercise armv7hf, Needle (absent from the minimal build by design), or the speech/voice bundle.

### Also fixed during the deploy

`release.sh` published to `RELEASE_DIR="../Needle LLM on AXIS/dist"` — a **different project folder**, left over from before this split off from Needle. Tagged releases were landing outside the repo, beside unrelated Needle packages, while `.gitignore` here whitelists `releases/*.eap`. Now defaults to `releases/`, still overridable by env. `RELEASE-1.17.0.md` and the 1.17.0 minimal package from this run are in the old location.

### Observed behavioural change

Tool schemas now advertise `"$schema": "https://json-schema.org/draft/2020-12/schema"` (was draft-07). That comes from zod 4 + SDK v2 and matches the 2026-07-28 spec, which loosened `inputSchema` to allow 2020-12 keywords. Harmless for clients that ignore `$schema` — which is all of the ones tested — but it is the thing to look at if some older tool ever rejects a schema.

## P0.4 signing — the manifest was not actually signable (2026-09-07)

The `vendor` field said **`Pavel Kotyza`**. The ACAP signing portal matches that field *exactly* against the My Axis account email and rejects anything else:

```
Validation error: Vendor name: Pavel Kotyza does not match your
email address: kotyza@gmail.com (ACAP000045)
```

So the `.eap` built and verified today could be installed but **not signed** — and since the manifest is baked in at build time, a rejected upload is a full rebuild, not an edit. Fixed to `kotyza@gmail.com` (confirmed by Pavel), which is also what the vendor record has always said.

This is a good argument for having done the signing work now rather than "before OS 13": the failure would have surfaced at the portal, after a build, at the moment of trying to ship.

**Guarded two ways so it cannot come back:**

- `test/manifest.test.js` asserts `vendor` matches an email shape, with the ACAP000045 error in the failure message. Verified by reverting to the display name — it fails by name. Suite is now **44 tests**.
- `release.sh` refuses to build at all if `vendor` is not an email, printing what the portal would say. Cheaper to fail in a second locally than after a build and a round trip.

**What cannot be automated:** signing is a manual portal step — sign in, upload the unsigned `.eap`, download the signed one, deploy *that*. There is no CLI. So `release.sh` publishes an unsigned package by design, and the signed artifact is what goes to a camera on AXIS OS 13.

**To verify a package is signed:** the camera's Apps page shows "This app doesn't have a valid signature" for an unsigned build. That message on the Q1656 right now is expected, not a fault.

**Note:** the existing `build-arm64/EdgeMCP_for_Axis_1_17_0_aarch64.eap` still carries the old `vendor`. It is fine for bench testing on OS 12 and unusable for signing — rebuild before the first portal upload.

## The 2026-07-28 revision is in real use (2026-09-07, same day)

Claude Code v2.1.263 connected to the Q1656 and the Live Log recorded:

```
MCP server/discover
MCP subscriptions/listen
MCP tools/list
MCP tools/call -> ptz_preset_list
MCP tools/call -> list_apps
```

`server/discover` and `subscriptions/listen` exist **only** in the 2026-07-28 revision — the first replaces the removed `initialize` handshake, the second replaces the removed HTTP GET stream. So this client is not using the legacy path at all.

That settles the question the migration was hedging against. On `@modelcontextprotocol/sdk@1` this client would not have connected: it does not send `initialize`, and a v1 server has no `server/discover` to answer. The P0.6 window was not twelve months away — it had already closed for at least one major client, on the same day the work landed.

It also confirms the pieces only a real modern client exercises: the `subscriptions/listen` long-lived POST stream, and `tools/call` under the modern envelope against live VAPIX (`ptz_preset_list` returned three presets with pan/tilt/zoom; `list_apps` enumerated 14 ACAPs).

### Unrelated observation to chase separately

The settings page reports: *"the camera did not forward needle_voice.cgi — this build predates it, or the entry is missing from manifest.json (reverseProxy)"*. The entry **is** present — the shipped manifest carries all 13 `reverseProxy` paths including `needle_voice.cgi`, verified by unpacking the `.eap`. Since `mcp`, `status.cgi`, `settings.cgi`, `log.cgi` and `/speech/` all forward correctly, this is not a wholesale reverse-proxy failure from the schema-v2 migration. Most likely AXIS OS registers proxy paths at install time and this one needs a reinstall or reboot to appear. Worth confirming, but it is a Needle voice feature and not part of this migration.

## Reproducible builds + cleanup (2026-09-07)

**P3.2 was worse than "loose version ranges".** Every dependency was a `^` range *and* the Dockerfile ran `npm install`, which re-resolves. Two builds of the same commit could therefore put different dependency versions onto a camera — and a camera is not a thing you roll back casually. It had already drifted: `express` was specified `^4.19.2` and installed **4.22.2**.

Fixed both halves, because either alone is insufficient:

- All 11 dependencies pinned to the exact versions that were verified on the Q1656 — not to the newest available, to what actually ran.
- `Dockerfile`: `npm install` → **`npm ci`**, which installs exactly the lockfile and *fails* if lock and `package.json` disagree, rather than quietly resolving something else.

Verified by re-running the whole production path with the new setup — `npm ci && npm run build && npm prune --omit=dev`, then booting the pruned tree: 232 tools served. Suite still 44/44.

**P3.3** — `app/github-upload/` (57 files, 612 KB) moved to `_to_delete/`. It was a divergent copy of `src/` that nothing referenced. Its original purpose is now definitively gone: the GitHub repo turned out to have been populated by hand through the web UI (every commit is "Add files via upload", at v1.4.0 / schema 1.7.4 / appName `axis_mcp`), and the project now has real git history instead. `device_bash` cannot delete, so `rm -rf _to_delete` yourself.

### Reconsidered: P2.4's `outputSchema` half is not obviously worth doing

The review recommended `outputSchema` on the high-traffic read tools. Looking at what it costs: a tool declaring `outputSchema` must return `structuredContent`, and the spec says it **SHOULD also** return the same JSON as a text block for backwards compatibility. So every result carries the payload twice.

That directly opposes the other half of P2.4, which just removed 24 % of result size by dropping pretty-printing. Doubling results for ten tools to save clients a `JSON.parse` is a poor trade on a device where the tool list already costs ~44 000 tokens. Worth doing only if a client materially benefits from typed binding — which no client in use here currently does. Left undone deliberately rather than by omission.

### Not done: Node 20 → 24 (P3.1)

Still worth doing — Node 20 reached end of life in April 2026, so the bundled runtime carries unpatched CVEs. Node 24 needs glibc ≥ 2.28 and kernel ≥ 4.18 on arm64, and the Dockerfile already notes AXIS OS 11/12 satisfies the glibc requirement. Blocked only on pinning an exact patch version: `nodejs.org` is blocked by the egress proxy from the review environment, and guessing a version string would fail the build at `wget`. Pick the current 24.x LTS, set `ARG NODE_VERSION`, and build — on its own, not alongside anything else.

## P2.6 withdrawn — the review was wrong about it (2026-09-07)

The review claimed `needle/toolBridge.ts` and `mcpServer.ts` were "two registries of the same tools" and should be merged. Reading the file properly, they are not.

`toolBridge.ts` **already calls `createMcpServer()`** and talks to it over an `InMemoryTransport` linked pair. Needle's calls go through the exact same code path a remote client uses — so guardrails, access levels, rate limits and the audit log already apply to the on-camera model, for free. There is no duplicate tool table.

What looked like a second registry is 14 `CompactTool` aliases, and they exist for a stated reason: Needle 2 runs a **256-token sliding window** and renders at most 5 tools into context. The MCP schemas are written for a frontier model — long descriptions, many optional arguments — and three of them would fill that window on their own. Each alias is deliberately a slim projection: short name, one-line description, the two or three arguments an operator would actually say out loud.

Merging them would defeat the purpose. The two layers are different on purpose, not by accident.

And the concern underneath P2.6 — that Needle rebuilds the tool table separately — was **already fixed by P2.2**: because the bridge goes through `createMcpServer()`, its in-process server now replays the cached `toolCatalog()` like any other request, instead of reconstructing 269 zod schemas.

Withdrawn rather than left on the list, because acting on it later would have made the code worse.

## Suggested order

1. ~~P0.1 + P0.2 (manifest v2, SDK 12.10)~~ — applied 2026-09-07; **next action is the rebuild + install on the Q1656 (12.11)**, which is what verifies them.
2. P0.3 on the OS 13 alpha — this decides whether P1.2/P1.3 are urgent.
3. ~~P1.5 + P1.6 + P1.1~~ — done 2026-09-07, plus P2.3 and half of P2.4.
4. ~~P2.2/P2.3~~ done 2026-09-07. **P0.6/P0.7 (SDK v2) is the remaining half** — one refactor pass touching `mcpServer.ts`, `bootstrap.ts`; the tool files only need `z.object()` wrapping. The catalog from P2.2 is already the shape `createMcpHandler`'s factory wants, so that migration got easier.
5. Rename with the SDK-v2 release — that's the natural "2.0.0".

Sources consulted: MCP spec 2026-07-28 changelog and blog post; TS SDK v2 migration guides (`support-2026-07-28`, `upgrade-to-v2`); Axis "AXIS OS 13 breaking changes"; ACAP 13.0 preview (May 21) and alpha (Jul 30) release notes and FAQ; ACAP manifest schema general info; Node.js EOL schedule.
