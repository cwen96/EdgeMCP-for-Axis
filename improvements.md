# improvements.md — review of `EdgeMCP-for-Axis` (appName needle_mcp, 1.17.0)

Reviewed 2026-09-07 (rename applied same day) against the source in `app/src/` (269 tools across 34 modules — 259 literal `registerTool` calls of which 4 are factory templates expanded to 14, verified at runtime; `@modelcontextprotocol/sdk` resolved to 1.29.0, Node 20.11.0 bundled, ACAP Native SDK 12.6.0, manifest schema 1.7.4).

Verdict up front: the code is in good shape — clean guardrail layer, fail-closed classification, correct SHA-256 digest handling, stateless transport that survives `respawn`. Nothing here is broken today. But two things that happened since it was built change the picture: **AXIS OS 13 ships this month** and **MCP 2026-07-28 removed the initialize/session model**. Both are “act before the next release” items, not polish.

Priority order: P0 = will break or be blocked soon · P1 = real security/robustness gain · P2 = quality/token-cost · P3 = hygiene.

---

## P0 — AXIS OS 13 (September 2026)

Axis's own words: an SDK-12 build "will not automatically work on OS 13", and an incompatible ACAP triggers a whole-device rollback. Your Preflight project is built on this thesis; this ACAP is currently on the wrong side of it.

**P0.1 Manifest schema 1.7.4 → 2.x.** — ✅ DONE (2026-09-07), build-unverified. Now `schemaVersion 2.2.0` with `vendorId: 19f191bb41` and `compatibleOsVersions: [{min: "12.10", max: "13"}]`. `appName`, `friendlyName`, `vendor`, `version`, `architecture`, `runMode` and all 13 `reverseProxy` entries carried over untouched. `embeddedSdkVersion`/`containers` were never present.  Was:  `app/manifest.json`. Schema v2 is mandatory for OS 13 and adds three required fields: `compatibleOsVersions`, `vendorId`, and `architecture` (already present). Your vendorId is `19f191bb41`. The Dockerfile `sed` that rewrites `architecture` still works on v2. Do this first — it is the cheapest change and it blocks everything else.

**P0.2 Rebuild against SDK ≥ 12.10 now, 13.0 when GA.** — ◑ SDK BUMPED (2026-09-07), build-unverified. `Dockerfile` `ARG VERSION` 12.6.0 → **12.11.0** (the floor for schema 2.2.0), `OS_VERSION` left at ubuntu24.04. The 64-bit-time recompile of `bin/needle-arm64` and the move to the 13.0-alpha image are still open.  Was:  `Dockerfile` line `ARG VERSION=12.6.0`. Schema 2.0.0 needs SDK 12.10.0 minimum; the OS 13 alpha image is `axisecp/acap-native-sdk:13.0.0-alpha-aarch64-ubuntu26.04` (min device OS 13.0.33). Recompiling matters for the 64-bit-time requirement: the Node binary you bundle is upstream-built (fine), but `bin/needle-arm64` is your own native engine — confirm it was built with 64-bit `time_t`, or it is the thing that rolls the camera back.

**P0.3 Verify loopback VAPIX under "HTTPS-only by default".**  `app/src/vapix.ts` `rawRequest()` hardcodes `http.request` to `127.0.0.1:80` (`VAPIX_PORT` default `'80'`). If OS 13 disables plain HTTP on the device — including loopback — every one of the 269 tools dies with ECONNREFUSED. Test on the alpha before assuming loopback is exempt. Cheap insurance regardless: add an `https` path (`rejectUnauthorized: false` is acceptable for 127.0.0.1 — the camera's self-signed cert is the camera) selected by a `vapixScheme` setting, and make `vapixHostPort()` in `ptzControlWs.ts` follow it (`ws://` → `wss://`).

**P0.4 Mandatory signing.**  Unsigned installs are removed on OS 13. Your signing flow is manual via the portal today (see the `axis-acap-signing` skill); fold it into `release.sh` so an unsigned `.eap` can never be uploaded to a GitHub release by accident.

**P0.5 PTZ continuous pan auto-stops after 10 minutes on OS 13.**  `ptz_continuous_move` / `ptzws_continuous_move` descriptions should say so, otherwise an agent that "starts a slow pan and forgets it" reads the stop as a fault.

---

## P0 — MCP spec 2026-07-28

The July spec made the protocol stateless the way you already run it — but it did so by *removing* `initialize`/`initialized`, `Mcp-Session-Id`, the GET stream and `ping`, adding `server/discover`, requiring `Mcp-Method`/`Mcp-Name` headers on POST, a `resultType` on every result, and `ttlMs`/`cacheScope` on `tools/list`. Clients on the new revision will not speak to a 1.x SDK server; the 12-month deprecation window means 2025-era clients will keep working, but new ones (Claude Desktop/Code, Gemini, ChatGPT connectors) will move.

**P0.6 Move to the v2 SDK.**  `app/package.json`. v1 (`@modelcontextprotocol/sdk`) does not implement 2026-07-28; v2 is split into `@modelcontextprotocol/server`, `@modelcontextprotocol/core`, and `@modelcontextprotocol/node` (or `@modelcontextprotocol/express`). The HTTP entry is `createMcpHandler(factory)` with `legacy: 'stateless'` (default) — it serves **both** 2025 and 2026 clients on one endpoint with no branching. Your `handleMcpPost` (server-per-request) maps onto `factory` almost 1:1. Costs: **zod ≥ 4.2 is mandatory** (zod 3 fails silently at tool registration — you are on 3.25); raw shapes must be wrapped in `z.object()` (grep `inputSchema: {}` → `inputSchema: z.object({})`); `extra` → `ctx`. Migration guide: ts.sdk.modelcontextprotocol.io/v2/migration.

**P0.7 Set cache hints deliberately.**  With v2, `ServerOptions.cacheHints` defaults to `ttlMs: 0` ("never cache"). Your tool list only changes when the ACAP is upgraded — set `ttlMs` to something like 3 600 000 with `cacheScope: 'private'`. This is the single biggest token saving available to you (see P2.1) because clients stop re-fetching 269 schemas per turn.

**P0.8 `describeMcp()` in `logbuf.ts` keys on `initialize`/`clientInfo`.**  Under 2026-07-28 there is no initialize; the client identifies itself per-request in `_meta['io.modelcontextprotocol/clientInfo']`. The Live Log logo detection will silently degrade to UA-only for new clients. Read both.

---

## P1 — security & robustness

**P1.1 Timing-unsafe bearer compare.** — ✅ DONE (2026-09-07). Replaced with `safeEqual()` (SHA-256 both sides, then `crypto.timingSafeEqual`), which removes the length leak too.  Was:  `bootstrap.ts` `bearerGate()`: `auth === \`Bearer ${token}\``. Use `crypto.timingSafeEqual` on equal-length buffers. Two lines.

**P1.2 Direct port is plaintext HTTP on `0.0.0.0` with a bearer token.**  Same file, `syncDirectServer()`. The token crosses the LAN in clear on every call, and OS 13's HTTPS-default posture makes this stand out in an audit. Options, in order of effort: bind to a specific interface / allow-list CIDRs in settings; serve it over `https.createServer` with the camera's own cert read from disk (or a self-signed one generated on first boot into `PERSISTENT_DATA_PATH`); or drop the direct port for OS 13 and point clients at the reverse-proxy path (the SDK v2 client handles digest → no, it does not; see P1.3).

**P1.3 The reason the direct port exists — clients can't do digest — has an official answer now.**  MCP auth is OAuth 2.1 resource-server style. Full OAuth on a camera is overkill, but the spec-conformant middle ground is: keep `/local/needle_mcp/mcp` behind the camera's admin digest **and** advertise the bearer scheme in a `WWW-Authenticate` on 401 from the direct port so clients that support static bearer (all major ones) prompt for it instead of failing. Today the 401 body is JSON-RPC only; add the header.

**P1.4 No `Origin` / Host validation (DNS-rebinding).**  Neither `buildPrimaryApp` nor `buildDirectApp` checks `Origin`. v1 SDK has `enableDnsRebindingProtection` + `allowedHosts` on `StreamableHTTPServerTransport`; v2 has the equivalent on the handler. The reverse-proxy path is protected by digest, but the direct port is exactly the case rebinding targets (browser on the LAN → `http://<camera>:8000/mcp`). Turn it on; allow the camera's own hostname/IP and `127.0.0.1`.

**P1.5 Two tools fall into the fail-closed bucket by accident.** — ✅ DONE (2026-09-07). Both now `operate`; the split is readonly 154 / operate 78 / full 37.  Was:  `guardrails.ts` `toolLevel()` returns `'full'` for anything unclassified; that catches `ptzws_continuous_move` (`ptzControlWs.ts:187`) and `audio_set_global_settings` (`audio.ts:168`). Both should be `operate` — the WS move is the same operation as `ptz_continuous_move`, which *is* in `OPERATE_TOOLS`. At the default `operate` level an agent that picks the WS variant is refused for no reason. I verified the full classification against the tool list: these two are the only mismatches; the 23 read-only tools whose names contain write-ish substrings (`*_get_settings`, `*_list_*`, `ptz_preset_list`…) are all correctly read-only.

**P1.6 Add a unit test for exactly that.** — ✅ DONE (2026-09-07). `app/test/tools.test.js`, 8 tests, `npm test` (`tsc && node --test`). Confirmed it catches the bug class: deleting the `ptzws_continuous_move` line makes it fail with the tool named. `tsconfig` only includes `src/**`, so the test never reaches `dist/` or the `.eap`.  Was:  There are zero tests. One Node test file that imports every `register*Tools` into a stub `McpServer`, collects names, and asserts (a) no name maps to `'full'` unless it is in `FULL_TOOLS`, (b) no duplicates, (c) deterministic order, would have caught P1.5 and protects every future tool. `node --test`, no framework.

**P1.7 Rate limiter is global, not per-client.**  `guardrails.ts` `allCalls`/`writeCalls`. One runaway agent on the direct port locks out the operator on the reverse proxy. Key the windows by `req.ip` (or by bearer token) — the guardrail check already runs inside the request; pass a client key through `createMcpServer(clientKey)`.

**P1.8 Concurrent digest `nc` ordering.**  `vapix.ts` caches one challenge per host and increments `nc` per call. Parallel tool calls (agents do issue them) can put `nc` on the wire out of order; AXIS OS tolerates it today, but OS 13's stricter auth stack is the kind of place that stops tolerating it. Serialize the increment+send with a tiny promise queue per host, or accept the 401→retry path as the fallback and make sure it is exercised by a test.

**P1.9 `vapixPass` is plaintext JSON in `localdata/settings.json`.**  Readable by any admin with shell/SSH on the camera, so the exposure is bounded — but note it in `SECURITY.md`, and wipe the file in the ACAP pre-uninstall script (OS 13 changes those script rules anyway, P0.2).

---

## P2 — quality and token cost

**P2.1 269 tools is too many to hand every client on every turn.** — ◑ (a) DONE, (c) DONE, (b) open (2026-09-07). Access-level filtering shipped; profiles still to do.  Was:  A `tools/list` response is **176 KB / ~44 000 tokens** (measured, not estimated — a fifth of a 200k context window just to introduce the toolset); without cache hints (P0.7) that is paid per conversation turn by many clients, and it degrades tool selection accuracy. Three compounding fixes: (a) **filter `tools/list` by the configured access level** — at `readonly` there is no reason to advertise the 115 tools the server will refuse; today the refusal happens at call time, costing a round trip and confusing the model; (b) **profiles** — an operator setting like `toolProfile: core | ptz | analytics | camstreamer | all` that gates registration (Needle already has `profiles.ts` for the same reason; reuse it); (c) **deterministic ordering** — the spec now asks for it explicitly for prompt-cache hits; your registration order is already deterministic, so just don't break it.

**P2.2 Register once, not per request.** — ✅ DONE (2026-09-07). `toolCatalog()` builds the table once per process through a collector stand-in; `createMcpServer()` replays it. 3.66 ms → 1.76 ms per POST on a dev machine (the ARTPEC-8 saving is proportionally larger).  Was:  `bootstrap.ts` `handleMcpPost()` builds a fresh `McpServer` and re-runs all 62 `register*Tools` calls (each converting zod → JSON Schema) on **every POST**, on an ARTPEC-8. Stateless does not require rebuilding the tool table — only the transport must be per-request. Build the tool registry once at boot into a plain array of `{name, config, cb}` and replay it into each per-request server (or, with v2, let `createMcpHandler`'s factory return a server whose registrations come from that cached table). Measure `tools/list` latency before/after; I'd expect 5–10× on this CPU.

**P2.3 Tool annotations are missing entirely.** — ✅ DONE (2026-09-07). `toolAnnotations()` in `guardrails.ts` derives all four hints from `toolLevel()`, injected in the `mcpServer.ts` registration interceptor so all 269 tools get them from one place — a tool cannot claim `readOnlyHint` while the guardrail treats it as a write, and the test asserts it. 154 read-only, 19 destructive, 50 idempotent.  Was:  No `readOnlyHint`, `destructiveHint`, `idempotentHint`, `openWorldHint` anywhere in `app/src/tools/`. You already *have* the classification in `guardrails.ts` — emit it: `readonly` → `readOnlyHint: true`; `reboot_camera`, `factory_default`, `*_remove`, `*_delete`, `log_clear_persistent` → `destructiveHint: true`; URL builders (`get_rtsp_url` etc.) → `openWorldHint: false`. Clients use these to decide when to ask the human before calling; today every tool looks equally dangerous.

**P2.4 No `outputSchema` / `structuredContent`.** — ◑ PARTIAL (2026-09-07): pretty-printing dropped from `jsonResult()`, measured at **24 % of payload** across seven real `status.cgi` captures in `phase0/results/`. `outputSchema` still to do.  Was:  Every result is `JSON.stringify(obj, null, 2)` in a text block (`util.ts` `jsonResult`). Pretty-printing alone inflates token cost ~30 %; drop the `null, 2`. Beyond that, the high-frequency read tools (`get_device_info`, `ptz_query`, `aoa_get_object_counts`, `get_system_status`) deserve an `outputSchema` so clients can bind results without re-parsing; do it for the top ten, not all 269.

**P2.5 Snapshot default size.**  `take_snapshot` (`imaging.ts:125`) already accepts `resolution`/`compression`, but omitting them means "camera default" — on a Q1656 that is a 4 MP JPEG, ~1.5–2 MB of base64 per look, and agents omit optional params almost always. Default to `640x360` when unspecified and say so in the description; the agent can ask for full-res when it needs to read a plate.

**P2.6 Needle should consume the same tool table.**  `needle/toolBridge.ts` and `mcpServer.ts` are two registries of the same tools. Once P2.2 exists, both can read it; drift between what Needle can call and what MCP exposes goes away.

---

## P3 — hygiene

**P3.1 Node 20 is EOL (30 Apr 2026).**  `Dockerfile` `ARG NODE_VERSION=20.11.0` — also 20.11 is far behind 20.x security patches. Move to **Node 24 LTS** (glibc ≥ 2.28 — fine on AXIS OS 12/13). Node 24 also makes `closeAllConnections()` a typed method (`bootstrap.ts` casts around it).

**P3.2 `package.json` says `^1.12.0`, lock says 1.29.0.**  Pin exact versions in a camera package — you cannot roll a camera fleet back with `npm ci`. Same for `express` (4.22.2; Express 5 is current, not urgent) and `ws`.

**P3.3 `app/github-upload/` is a stale full copy of `src/`.**  Anything you fix in `src/` is not fixed there. Delete it and let `release.sh` produce the publishable tree.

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

## Suggested order

1. ~~P0.1 + P0.2 (manifest v2, SDK 12.10)~~ — applied 2026-09-07; **next action is the rebuild + install on the Q1656 (12.11)**, which is what verifies them.
2. P0.3 on the OS 13 alpha — this decides whether P1.2/P1.3 are urgent.
3. ~~P1.5 + P1.6 + P1.1~~ — done 2026-09-07, plus P2.3 and half of P2.4.
4. ~~P2.2/P2.3~~ done 2026-09-07. **P0.6/P0.7 (SDK v2) is the remaining half** — one refactor pass touching `mcpServer.ts`, `bootstrap.ts`; the tool files only need `z.object()` wrapping. The catalog from P2.2 is already the shape `createMcpHandler`'s factory wants, so that migration got easier.
5. Rename with the SDK-v2 release — that's the natural "2.0.0".

Sources consulted: MCP spec 2026-07-28 changelog and blog post; TS SDK v2 migration guides (`support-2026-07-28`, `upgrade-to-v2`); Axis "AXIS OS 13 breaking changes"; ACAP 13.0 preview (May 21) and alpha (Jul 30) release notes and FAQ; ACAP manifest schema general info; Node.js EOL schedule.
