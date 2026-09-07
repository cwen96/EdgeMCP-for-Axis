# EdgeMCP for Axis

### The first on-camera Model Context Protocol server — turning every Axis camera into an AI-native device.

> **Any AI. Any camera. Zero cloud.**
> Install one `.eap`, and Claude, Gemini, ChatGPT, Perplexity, or your own agent can see, understand, and operate the camera — directly, at the edge.

---

## The breakthrough

For twenty years, integrating an IP camera meant learning VAPIX, wiring up SOAP events, wrangling digest auth, and building a bespoke backend for every project. AI agents made it worse: each one needed a custom bridge, a cloud relay, and a security review.

**EdgeMCP for Axis collapses all of that into a single install.** It runs a standards-compliant [Model Context Protocol](https://modelcontextprotocol.io) server *inside the camera* as a native ACAP — no gateway, no middleware, no cloud round-trip. Point any MCP-capable AI client at `http://<camera-ip>/mcp` and it instantly gains a rich, structured toolset for the device.

This is edge AI in the truest sense: the intelligence talks to the camera on the camera's own loopback interface. Nothing leaves the LAN unless you choose to expose it.

---

## Why it's a category-defining, award-worthy solution

**It's genuinely first.** MCP servers run on laptops and in the cloud. This one runs *on the camera* — a Node.js runtime bundled into a native AXIS OS 12 ACAP, speaking Streamable HTTP the way modern agents expect. That combination did not exist before.

**It unlocks a massive installed base.** Axis has shipped millions of cameras; the ARTPEC-7/8/9 generation running AXIS OS 11–12 numbers in the tens of thousands per large deployment alone. A single `.eap` makes every one of them addressable by AI — no hardware change, no forklift upgrade.

**It's model-agnostic by design.** Because it speaks open MCP over HTTP, it works with Claude, Google Antigravity / Gemini, ChatGPT Developer Mode, Perplexity, Claude Code, and any custom agent — today, and whatever ships next.

**It respects the enterprise.** Reverse-proxied behind the camera's own admin authentication, with a direct LAN port that is off by default and auto-generates a bearer token when enabled. The operator sets the AI's access level — *Read-only* (pure inspection: status, params, snapshots, lists), *Operate* (default: PTZ, focus, overlays, streams, I/O, recordings, guard tours), or *Full* (maintenance: reboot, factory default, raw parameters, app control, and network-adjacent wiring like NTP, mDNS-SD, MQTT, and device pairing) — each level inherits everything below it, and a call above the configured level is refused outright with a message naming exactly what's required. Every call is rate-limited (60 calls/minute total, 20/minute for anything state-changing), and a hard cap on PTZ presets stops an agent loop from flooding the camera. Even at Full, the MCP never exposes user-account creation or changes to the camera's core IP/DNS/802.1X identity — so it can't lock the operator out or hand the camera a new network identity on its own. Destructive actions demand an explicit confirmation flag on top of Full access. Nothing is exposed to the internet unless the operator deliberately tunnels it. (Full details: SECURITY.md.)

---

## What the AI can actually do

It speaks both MCP protocol revisions from the one endpoint — 2025-era clients, and the **2026-07-28** revision that removed the `initialize` handshake and protocol sessions — so a camera installed today keeps answering as clients migrate.

Out of the box, the server exposes **269 tools across 34 modules** over MCP:

- **Device & health** — model, serial, firmware, uptime, temperature, network info, and time.
- **Imaging & optics** — capture live JPEG snapshots the model can *see*, read and adjust image settings, drive zoom/focus, run **autofocus** through a resilient four-method cascade, and tune day/night mode, IR/white light, image stabilization, rotation, rate control, and dewarping.
- **PTZ & guided movement** — discrete, relative, absolute, and continuous moves; position/status/limits queries; full preset management; plus guard tours, autotracking, and orientation-aid control on cameras that support them.
- **View areas** — read and adjust view-area geometry on multi-sensor and fisheye cameras.
- **Events & analytics** — enumerate event topics; drive AXIS Object Analytics, VMD4, queue monitoring, people counting, demographics, and license-plate verification; and control the Fence Guard / Loitering Guard / Motion Guard family plus legacy analytics ACAPs (Cross Line Detection, Digital Autotracking, VMD 2.1/3) on older devices.
- **Application & configuration** — list, start, and stop ACAPs; read and (safely) update parameters; manage feature flags, regional settings, mDNS-SD, geolocation, NTP, and device mode.
- **System & maintenance** — API discovery, firmware properties, network configuration, and guarded reboot / factory-default (both demand an explicit `confirm: true`).
- **I/O, storage & recordings** — switch and pulse relay outputs, read digital inputs, and list/start/stop/manage recordings across SD card, recording groups, and remote object storage.
- **Streaming, overlays & audio** — build ready-to-use RTSP/MJPEG/audio URLs, tune audio devices/mixers/analytics, manage Zipstream profiles, and drive the CamStreamer suite — CamStreamer stream control, CamSwitcher view/playlist switching, CamOverlay custom graphics and info-tickers, and native on-camera overlays. Ask an agent *"switch to the gate view and start the YouTube stream,"* and it happens.
- **Pairing & data pipeline** — network and camera-to-camera pairing, and wiring analytics data out over MQTT and data transformations.

Every tool returns clean, structured data an LLM can reason over — not raw CGI dumps.

---

## An operator console that's actually a joy to use

The built-in settings page is a live control room, not a form:

- **One-glance status** — app health, VAPIX connectivity, and device identity, with a one-click self-test.
- **A real-time Live Log** — every request and every MCP tool call streams in as it happens, mirrored to the AXIS system log.
- **A signature touch: the animated AI presence.** The console recognizes *which* model is connected and renders its logo in living ASCII — the Claude spark, the Gemini star, the OpenAI knot, the Antigravity mark — with an animated link pulsing between the AI and the camera and an "LLM Connected" indicator. It turns an invisible protocol into something you can watch, demo, and love.

It's the kind of detail that wins awards and wins rooms.

---

## Built right

- **Native ACAP for AXIS OS 11/12** (ARTPEC-8, `aarch64`), packaged with the official ACAP Native SDK.
- **Streamable HTTP MCP**, stateless — survives the camera's respawn lifecycle cleanly.
- **From-scratch VAPIX digest client** that honors modern MD5 *and* SHA-256 challenges.
- **Bundled Node.js 20** — no runtime assumptions about the camera.
- **Robust by construction** — writable-path auto-discovery, prefix-agnostic routing, graceful degradation when a feature isn't present on a given model.

---

## Who it's for

- **Systems integrators** shipping AI-assisted surveillance without building a backend.
- **Broadcast & live-production teams** letting an agent orchestrate CamStreamer and CamSwitcher.
- **Security operations** giving analysts a natural-language line straight to the device.
- **Developers & researchers** prototyping agentic camera control in minutes, not weeks.

---

## The one-line pitch

> **EdgeMCP for Axis puts a Model Context Protocol server inside the camera — opening tens of thousands of Axis devices to any AI, with no cloud, no middleware, and no compromise.**

*Install the `.eap`. Point your agent at the camera. Watch it come alive.*

---

**Project page:** https://kotyzap.github.io/EdgeMCP-for-Axis/
**GitHub:** https://github.com/kotyzap/EdgeMCP-for-Axis
**Download:** https://github.com/kotyzap/EdgeMCP-for-Axis/releases

---

AXIS is a trademark of Axis AB. EdgeMCP for Axis is an independent project, not affiliated with or endorsed by Axis Communications.
