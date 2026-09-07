# Roadmap: full VAPIX coverage

Survey of developer.axis.com/vapix/ (July 2026), cross-referenced against the 66 tools / 16 modules
already implemented, tiered by relevance to a fixed AXIS IP camera (Q1656 / ARTPEC-8) and by risk.
Every VAPIX page is accounted for below — nothing was skipped, but a lot of it doesn't apply to this
hardware and is marked out of scope rather than silently dropped.

Legend: ✅ done · ~ partial coverage · — not started

## Already covered

- **Applications**: AXIS Object Analytics API ✅, License plate verifier API ✅, Queue monitor API ✅,
  Video motion detection 4 API ✅, Application API ✅ (list_apps/control_app), Fence guard ✅,
  Loitering guard ✅, Motion guard ✅, Cross line detection 1.1 API ✅ (legacy XML), Digital autotracking
  API ✅ (legacy XML), Video motion detection 2.1 API ✅ (legacy XML, deprecated), Video motion detection 3
  API ✅ (legacy XML, deprecated), Demographic identifier API ✅, People counter API ✅,
  P8815-2 3D people counter API ✅. Application configuration API is implicitly covered by the legacy
  vaconfig.cgi tools (crosslinedetection/digitalautotracking/vmd21/vmd3), so **all 16 Applications pages
  are now done.**
- **Network video**: Basic device information ✅, Time API ✅, Imaging API ~ (snapshot/settings, not
  every knob), Optics Control ~ (zoom/autofocus), Pan/tilt/zoom API ✅, Parameter management ✅
  (legacy param.cgi), Input and outputs ~, Firmware management API ✅, Temperature control ✅,
  Recording group ~ (list/start/stop, not full group config), Video streaming ~ (URL builders only),
  Event and action services ~ (GetEventInstances + our pull-point helper), API Discovery service ✅
  (get_api_list), Overlay API ✅, Zipstream technology ✅, View Area API ✅, DayNight API ✅,
  Light control ✅, Image stabilization API ✅, Image source rotation ✅, Orientation API ✅,
  Rate control ✅, Capture mode ✅, Dewarped views ✅, Guard tour API ✅ (preset + recorded tours),
  PTZ Autotracker API ~ (settings/target/state; profile CRUD not yet covered), PTZ Orientation Aid API ✅,
  Audit log ✅, Systemready API ✅, Find my device ✅, Feature Flag Service ✅, Geolocation API ~
  (Position API done; geoorientation sub-API skipped, see below), Regional settings ✅, System settings ~
  (server report/system log/access log only — user management and factory-default/restart/upgrade are
  Tier 2 / already covered elsewhere), mDNS-SD API ✅, Network settings API ~ (getNetworkInfo only,
  deliberately read-only). Log API ✅ and Network diagnostics API ✅ live under the site's "Device
  configuration" category rather than "Network video", but were built as part of this same
  ops/diagnostics theme — both use the newer `/config/rest/<api>/v1/...` "Device Configuration API"
  framework (see `tools/deviceConfigApi.ts`), which the next "Device configuration" phase will reuse.
  Stream profiles ✅, Stream status API ✅, Media stream over HTTP ✅ (URL builder), MQTT client API ✅,
  MQTT Event Bridge ✅, Signed Video ✅ (Enabled flag; per-stream `videosigned` URL option noted), Analytics
  Metadata Producer Configuration ✅.
- **Audio systems**: Audio API ✅ (config beyond streaming.ts's existing read-only knobs), Audio Device
  Control ✅, Audio Analytics ✅, Audio mixer API ✅, Media clip API ~ (list/play/stop/remove/rename;
  upload/download binary transfer not covered). Audio control service API, Audio relay service API, Audio
  Multicast Controller, Auto speaker test service API, AXIS Audio Manager Edge API and AXIS Audio Manager
  Pro API were surveyed but excluded — see the Tier 0 addendum below.
- Not in the official VAPIX catalog but already covered: CamStreamer, CamSwitcher, CamOverlay
  (third-party ACAP APIs, 12 tools)
- **Device configuration** (all use the newer `/config/rest/<api>/<version>/...` REST framework, see
  `tools/deviceConfigApi.ts`): Param API ✅ (BETA — generic get/export/import over param.cgi), Recording
  group API ~ (list/create/delete; no update method exists in the API itself), Remote Object Storage API
  ✅ (S3/Azure destinations + local failover config, needed for Recording group's cloud destinations),
  Coordinate conversion API ✅, Object Snapshot Configuration API ✅, Network Pairing API ✅ (BETA — pair
  with e.g. an AXIS D4100-E siren/light as an event-action target), Edge-to-edge camera pairing API ✅
  (BETA — pull video from one paired external camera/intercom), Event schedules API ✅ (iCalendar/RFC 5545
  pulse + interval schedules), Data transformation API ✅ (BETA — JQ transforms between Device Data Hub
  topics), Device mode configuration API ✅ (BETA — fisheye/panorama/etc. mode switching; likely reports
  only one mode on a fixed single-sensor camera, still harmless to expose), Analytics MQTT API ✅
  (publish specific analytics data sources straight to MQTT topics, complementing the Event-Service-
  oriented `mqtt_*` tools). Network time synchronization configuration API was surveyed but **not**
  implemented — it's a newer REST duplicate of the already-covered `ntp_get_info`/
  `ntp_set_client_configuration` (legacy `/axis-cgi/ntp.cgi`), and adding both would just be two tools
  for the same setting.

## Tier 0 — out of scope (wrong hardware for this ACAP)

These require hardware the Q1656 (or ARTPEC-8 box cameras generally) doesn't have, or belong to an
entirely different Axis product line. Recommend excluding unless you have a specific device in mind:

- **Body worn systems** (body cameras), **Intercom** (Call service API, Intercom service),
  **Physical access control** (Access control/Door control/Entry manager/Keystore/Peripherals/etc. —
  door controllers and readers), **Radar** (Network Radar Pairing, autotracking, image, properties)
- Within Network video: NVR PoE switch configuration, RAID Management, Integrating AXIS Q6000-E,
  Z-Wave API, Decoder API, Decoder 2, Video output API, Onvif Replay Extension, OAK API (all
  decoder/NVR/specific-product), Thermal imaging, Thermometry, Thermal visual fusion configuration
  (thermal sensor only), Siren and light, PIR sensor configuration, Shock detection API, Supervised
  I/O, M12 Lens Selection API, Power settings, Open Casing and Faulty Front Window, Stitching,
  Group View, Clear View, QuadView configuration (multi-sensor/panoramic only), Serial port API
  (only if the specific unit has one)
- Within Audio systems — same rationale, wrong hardware/product category for a single fixed box camera:
  **Audio control service API** and **Audio relay service API** (both explicitly deprecated since AXIS OS
  10.12, no longer updated — Audio Device Control/Audio API supersede them), **Audio Multicast Controller**
  (BETA; built for multi-speaker paging/zone installations like malls or grocery stores, not a single
  camera's own audio), **Auto speaker test service API** (calibration workflow for dedicated
  speaker/horn products with a reference built-in mic, narrow diagnostic value here), **AXIS Audio Manager
  Edge API** and **AXIS Audio Manager Pro API** (both are REST interfaces to separate site-management
  software products — AAM Edge/Pro — not a camera-resident CGI; same category as the NVR/decoder
  exclusions above)
- Within Device configuration — again wrong hardware/product category for a Q1656-class fixed box camera:
  **Autopilot API** (BETA; PTZ tracking driven by AOA, requires a *separate paired remote PTZ* — this is
  for multisensor/radar-plus-PTZ combo installations, not a single fixed camera), **Directional audio
  detection API** (requires an array microphone plus fisheye/PTZ-paired hardware for sound-direction
  sensing and fisheye overlay drawing), **Cellular routing API** (BETA; for Axis's cellular back-box
  product line — requires a cellular WWAN modem the Q1656 doesn't have), **Speaker display settings** and
  **Speaker display notification** (configure a physical clock/notification display screen built into
  certain speaker/intercom products)

## Tier 1 — high value, broadly applicable, read-mostly (recommended next)

Grouped by theme. Most of these follow the same `control.cgi` JSON-RPC or `param.cgi` GET pattern
already proven in this codebase, so implementation risk is low.

**~~Applications (siblings of AOA/VMD4)~~ — done.** All 10 (Cross line detection 1.1, Demographic
identifier, Digital autotracking, Fence guard, Loitering guard, Motion guard, P8815-2 3D people counter,
People counter, VMD 2.1, VMD 3) are implemented — see README for the full tool list. Two new shared
factories came out of this: `controlCgiAcapFactory.ts` (Fence/Loitering/Motion Guard — same control.cgi
JSON-RPC shape as AOA/VMD4) and `legacyAcapFactory.ts` (the four vaconfig.cgi XML legacy apps — config
tools return raw XML rather than a guessed generic nested-XML mapping, since each app nests differently).

**~~Camera/image tuning~~ — done.** All 11 (Overlay API, DayNight API, Light control, Image stabilization
API, Image source rotation, Orientation API, Rate control, Zipstream technology, Capture mode, Dewarped
views, View Area API) are implemented across `overlay.ts`, `zipstream.ts`, `viewareas.ts` and
`imagetuning.ts` — see README for the full tool list.

**~~PTZ/patrol~~ — mostly done.** Guard tour API (preset tours + recorded tours) and PTZ Orientation Aid
API are fully implemented; PTZ Autotracker API covers settings/target/state (profile and radar-profile
CRUD — addProfile/updateProfile/deleteProfile/radar variants — were left out as a follow-up if wanted,
lower value for a single fixed-camera setup). See `ptzAdvanced.ts`.

**~~Streaming~~ — done.** All 7 (Stream profiles, Stream status API, Media stream over HTTP, MQTT client
API, MQTT Event Bridge, Signed Video, Analytics Metadata Producer Configuration) are implemented in
`streamingApis.ts` — see README for the full tool list.

**~~Ops/diagnostics~~ — done.** All 12 (Audit log, Log API, Network diagnostics API, Find my device,
Feature Flag Service, Systemready API, Geolocation API, Regional settings, System settings, NTP API,
mDNS-SD API, Network settings API) are implemented across `diagnostics.ts` and `netops.ts` — see README
for the full tool list. User account management (`pwdgrp.cgi`, part of the System settings page) stays
out per the Tier 2 decision below; Network settings API is read-only by design since a bad static-IP/DNS/
802.1X write could disconnect the agent from the camera entirely.

**~~Audio~~ — done (5 of 11 surveyed; 6 excluded, see Tier 0 addendum above).** Audio API, Audio Device
Control, Audio Analytics, Audio mixer API and Media clip API are implemented in `audio.ts` — see README
for the full tool list. Audio control service API, Audio relay service API, Audio Multicast Controller,
Auto speaker test service API, AXIS Audio Manager Edge API and AXIS Audio Manager Pro API were surveyed
and deliberately excluded (deprecated, BETA multi-speaker paging, or wrong product category — external
site-management software rather than a camera-resident CGI).

**~~Device configuration~~ — done (9 of 12 surveyed; 3 excluded as Tier 0, see addendum above; Network
time sync skipped as a redundant duplicate of already-covered NTP tools).** Param API, Recording group
API, Remote Object Storage API, Coordinate conversion API, Object Snapshot Configuration API, Network
Pairing API, Edge-to-edge camera pairing API, Event schedules API, Data transformation API, Device mode
configuration API, and Analytics MQTT API are implemented across `deviceConfig.ts`, `recordingPipeline.ts`,
`pairing.ts`, and `dataHub.ts` — see README for the full tool list. Param API deliberately did **not**
replace the existing legacy `param.cgi`-based tools (imagetuning.ts, audio.ts, etc.) since it's still BETA
and its dynamic-group mapping (`FooCollection` instead of `Foo.F0`) is a different shape than what those
tools already expect — kept as an additional generic escape hatch instead.

## Tier 2 — security/identity-sensitive (read-only first; writes need explicit sign-off)

These carry real blast radius if an agent can write to them — same category as `reboot_camera` /
`factory_default` today (which already require `confirm: true`). Recommend: implement **read/list
only** initially, and only add write tools if you specifically want the agent able to perform them.

- Certificate Management, Cryptographic policy, Signed Video (config, not just status)
- SSH Management, User management API — agent-created camera accounts / enabled shell access is high
  blast radius
- Firewall configuration service/API, Virtual Host, Proxy Configuration API
- OpenID Connect Setup, Client credential grants configuration
- SNMP Configuration API, LLDP Configuration API (lower risk, network discovery protocols)

## Proposed build order

1. ~~Tier 1 "Applications" siblings (10 APIs)~~ — **done** (26 new tools, 92 total).
2. ~~Tier 1 "Camera/image tuning" + "PTZ/patrol" (~14 APIs)~~ — **done** (60 new tools, 152 total).
3. ~~Tier 1 "Ops/diagnostics" (~12 APIs)~~ — **done** (27 new tools, 179 total).
4. ~~Tier 1 "Streaming" + "Audio" (12 APIs implemented, 6 excluded)~~ — **done** (39 new tools, 218 total).
5. ~~Tier 1 "Device configuration" (9 APIs implemented, 3 excluded, 1 skipped as redundant)~~ — **done**
   (46 new tools, 264 total).
6. Tier 2, read-only, only if wanted. **Recommended next, if wanted** — otherwise this completes the
   full Tier 0/1 sweep of the VAPIX catalog.
7. Tier 2 writes, only if explicitly requested, each gated like `reboot_camera`.
8. ~~Live-test pass on a real Q1656~~ — **in progress**, bugs fixed as discovered (265 total):
   - packaging bug (`package.json` missing from the `.eap` → `MODULE_NOT_FOUND` crash-loop) — fixed.
   - `get_system_status` used an invalid `temperaturecontrol.cgi` action (`getTemperature` isn't a
     real action) — fixed, now uses `action=statusall`.
   - no way to enumerate saved PTZ presets per view area (only goto/save/remove by name) — added
     `ptz_preset_list` (`ptz.cgi?query=presetposcamdata`, falls back to `presetposcam`), grouped by
     camera/view area with pan/tilt/zoom in degrees where reported.
9. **New in AXIS OS/ACAP 12.11 (July 20, 2026 LTS release)** — added `tools/ptzControlWs.ts`
   (`ptzws_get_supported_versions` / `ptzws_get_capabilities` / `ptzws_continuous_move`, 3 new tools, 268
   total) for the new **PTZ Control WS API**, a websocket-based continuous-move API Axis specifically
   recommends over `ptz.cgi` for that use case (persistent connection vs. a fresh HTTP round trip per
   move). **Caveat: only supported on mechanical PTZ products on ARTPEC-7 (excl. V5925/V5938) or
   ARTPEC-9 — not on ARTPEC-8/Q1656**, this project's primary target, so these tools will report a clear
   "not available" error on that hardware; keep using `ptz_continuous_move` there. `getSupportedVersions`/
   `getCapabilities` method names are inferred from JSON-RPC convention (only `continuousMove`'s exact
   wire shape is confirmed, from the official C example) — worth a live-test pass on real ARTPEC-7/9 PTZ
   hardware if/when available. 12.11 also added Recording Notify/Search/Playback APIs and promoted Device
   Data Hub out of Beta — not yet covered here, candidates for a future session.

Decisions locked in from the first planning round (still apply): exclude Tier 0 (wrong hardware)
entirely; Tier 2 security-sensitive APIs stay read-only for now; one theme per session.

Each phase is its own session-sized chunk (research via Chrome since these docs are JS-rendered and
`web_fetch` truncates their tables, then implement + `tsc --noEmit` + README/docs update), matching
how AOA/LPV/VMD4/Queue Monitor were done.
