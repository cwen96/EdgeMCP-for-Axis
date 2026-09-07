// Entry point (package.json main -> dist/bootstrap.js).
//
// Starts the on-camera HTTP surface:
//   - Primary server on HTTP_PORT (AXIS OS assigns it; 32554 for local dev).
//     Serves /mcp, /status.cgi, /settings.cgi behind the camera reverse proxy
//     (declared in manifest.json; the camera enforces admin digest auth).
//   - Optional direct server on a fixed port (default 8000) for MCP clients that
//     can't do digest auth against the reverse proxy. LAN-only; can require a
//     bearer token from settings.
//
// MCP transport: the SDK v2 serving entry (createMcpHandler). It answers BOTH
// protocol eras from this one endpoint — 2025-era clients via the stateless
// legacy path (`legacy: 'stateless'`, the default), and 2026-07-28 clients,
// which removed initialize/sessions entirely, natively. Still a fresh server
// per request from the factory, so nothing has to survive the camera's respawn
// lifecycle; what is no longer rebuilt per request is the tool table itself
// (see toolCatalog() in mcpServer.ts).
import express, { Request, Response } from 'express';
import * as path from 'path';
import * as fs from 'fs';
import * as crypto from 'crypto';
import { createMcpHandler } from '@modelcontextprotocol/server';
import { toNodeHandler, originValidation } from '@modelcontextprotocol/node';
import { createMcpServer } from './mcpServer';
import { vapix } from './vapix';
import { loadSettings, saveSettings, redactedSettings, isConfigured, Settings } from './settings';
import { pushLog, getLogs, describeMcp, markMcpActivity, setClient, setClientTag } from './logbuf';
import { APP_VERSION } from './version';
import { needleRouter, initNeedle, shutdownNeedle } from './needle';

const PRIMARY_PORT = parseInt(process.env.HTTP_PORT ?? '32554', 10);
const HTML_DIR = path.join(__dirname, '..', 'html');

// ---- MCP (stateless Streamable HTTP) ---------------------------------------

/**
 * One serving entry per listener, so the two get separate rate-limit budgets.
 *
 * 'proxy'  — the camera's reverse proxy, which has already enforced admin
 *            digest auth before anything reaches us.
 * 'direct' — the LAN listener, behind the origin guard and a bearer token.
 *
 * Within the direct channel the presenting credential is folded into the key,
 * so two clients holding different tokens do not share a budget either.
 */
function buildMcpHandler(channel: 'proxy' | 'direct') {
  const handler = createMcpHandler(
    (ctx) => {
      let key: string = channel;
      const auth = ctx.requestInfo?.headers.get('authorization');
      if (auth) {
        key += ':' + crypto.createHash('sha256').update(auth).digest('hex').slice(0, 12);
      }
      return createMcpServer(key);
    },
    {
      legacy: 'stateless',
      onerror: (err) => pushLog('error', `mcp handler (${channel}): ${err.message}`),
    },
  );
  // Bridges the handler's web-standard fetch() to Express's (req, res). The
  // third argument is the already-parsed body — express.json() has consumed the
  // stream by the time we get here, so the adapter must be handed the parsed
  // value rather than being left to re-read a spent request.
  return toNodeHandler(handler, {
    onerror: (err) => pushLog('error', `mcp adapter (${channel}): ${err.message}`),
  });
}

const mcpNodeHandlers = {
  proxy: buildMcpHandler('proxy'),
  direct: buildMcpHandler('direct'),
};

function makeMcpPostHandler(channel: 'proxy' | 'direct') {
  return async function handleMcpPost(req: Request, res: Response): Promise<void> {
    markMcpActivity();
    const ua = String(req.headers['user-agent'] || '');
    if (ua) setClient('', ua); // record UA even for clients that skip initialize
    // Explicit, 100%-reliable tag from the URL: ...\/mcp?client=antigravity
    const tag = String((req.query.client ?? req.query.llm ?? '') as string).toLowerCase();
    if (tag) setClientTag(tag);
    for (const line of describeMcp(req.body, ua)) pushLog('info', line);
    await mcpNodeHandlers[channel](req, res, req.body);
  };
}

function methodNotAllowed(_req: Request, res: Response): void {
  res.status(405).json({
    jsonrpc: '2.0',
    error: { code: -32000, message: 'Method not allowed. Use POST for MCP.' },
    id: null,
  });
}

// ---- CGI endpoints ---------------------------------------------------------

async function statusCgi(_req: Request, res: Response): Promise<void> {
  const configured = isConfigured();
  const s = loadSettings();
  const result: Record<string, unknown> = {
    app: 'edgemcp-for-axis',
    version: APP_VERSION,
    configured,
    endpoints: {
      reverseProxy: '/local/needle_mcp/mcp',
      direct: s.directPortEnabled ? `:${s.directPort}/mcp` : null,
    },
  };
  if (configured) {
    // Self-test: exercise the VAPIX digest client end to end.
    try {
      const dev = await vapix({
        method: 'POST',
        path: '/axis-cgi/basicdeviceinfo.cgi',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ apiVersion: '1.0', method: 'getAllProperties' }),
      });
      let props: unknown = undefined;
      try {
        props = JSON.parse(dev.text())?.data?.propertyList;
      } catch {
        /* ignore */
      }
      result.vapix = { ok: dev.status === 200, httpStatus: dev.status, device: props };
    } catch (e) {
      result.vapix = { ok: false, error: (e as Error).message };
    }
  }
  res.json(result);
}

function settingsCgi(req: Request, res: Response): void {
  if (req.method === 'POST') {
    try {
      const body = (req.body ?? {}) as Partial<Settings>;
      const patch: Partial<Settings> = {};
      if (typeof body.vapixUser === 'string') patch.vapixUser = body.vapixUser;
      if (typeof body.vapixPass === 'string') patch.vapixPass = body.vapixPass;
      if (typeof body.vapixHost === 'string') patch.vapixHost = body.vapixHost;
      if (typeof body.directPortEnabled === 'boolean') patch.directPortEnabled = body.directPortEnabled;
      if (typeof body.directPort === 'number') {
        if (!Number.isInteger(body.directPort) || body.directPort < 1 || body.directPort > 65535) {
          res.status(400).json({ ok: false, error: 'directPort must be an integer 1-65535.' });
          return;
        }
        if (body.directPort === PRIMARY_PORT) {
          res.status(400).json({ ok: false, error: `directPort ${body.directPort} collides with the primary server port.` });
          return;
        }
        patch.directPort = body.directPort;
      }
      if (typeof body.bearerToken === 'string') patch.bearerToken = body.bearerToken;
      if (body.theme === 'light' || body.theme === 'dark') patch.theme = body.theme;
      if (typeof body.logoOverride === 'string') patch.logoOverride = body.logoOverride as Settings['logoOverride'];
      if (body.accessLevel === 'readonly' || body.accessLevel === 'operate' || body.accessLevel === 'full') {
        patch.accessLevel = body.accessLevel;
      }
      // Security: never allow the direct port to be enabled without a bearer
      // token. If none is set (and none supplied), generate one and return it
      // once so the operator can copy it.
      let generatedToken: string | undefined;
      const current = loadSettings();
      const enablingDirect = patch.directPortEnabled ?? current.directPortEnabled;
      const tokenAfter = patch.bearerToken !== undefined ? patch.bearerToken : current.bearerToken;
      if (enablingDirect && !tokenAfter) {
        generatedToken = crypto.randomBytes(24).toString('base64url');
        patch.bearerToken = generatedToken;
        pushLog('warn', 'direct port enabled without a bearer token — generated one automatically');
      }
      saveSettings(patch);
      // Apply the direct-listener config immediately — saving settings does NOT
      // restart the app (runMode=respawn only governs crash recovery), so the
      // listener must be started/stopped/rebound live.
      syncDirectServer();
      res.json({ ok: true, settings: redactedSettings(), ...(generatedToken ? { generatedToken } : {}) });
    } catch (e) {
      const msg = (e as Error).message;
      console.error('[edgemcp] settings save failed:', msg);
      res.status(500).json({ ok: false, error: msg });
    }
  } else {
    res.json(redactedSettings());
  }
}

function logCgi(req: Request, res: Response): void {
  const since = parseInt(String(req.query.since ?? '0'), 10) || 0;
  res.json(getLogs(since));
}

// ---- App wiring ------------------------------------------------------------

// The camera's reverse proxy may forward the bare path (/status.cgi), the full
// prefixed path (/local/needle_mcp/status.cgi), or some variant, depending on
// firmware. Match on the path SUFFIX so routing works regardless of prefix.
const RE_MCP = /\/mcp\/?$/;
const RE_STATUS = /\/status\.cgi$/;
const RE_SETTINGS = /\/settings\.cgi$/;
const RE_LOG = /\/log\.cgi$/;

/**
 * Constant-time string compare. A plain `===` on a secret leaks its length and
 * its matching prefix through timing: an attacker on the LAN can recover the
 * token byte by byte from response latency. timingSafeEqual needs equal-length
 * buffers, so hash both sides first — that also removes the length leak.
 */
function safeEqual(a: string, b: string): boolean {
  const ha = crypto.createHash('sha256').update(a).digest();
  const hb = crypto.createHash('sha256').update(b).digest();
  return crypto.timingSafeEqual(ha, hb);
}

function bearerGate(req: Request, res: Response, next: express.NextFunction): void {
  if (!RE_MCP.test(req.path)) return next();
  const token = loadSettings().bearerToken;
  if (!token) return next();
  const auth = String(req.headers['authorization'] || '');
  if (safeEqual(auth, `Bearer ${token}`)) return next();
  // Name the scheme. Without this header a client sees an opaque 401 and gives
  // up; with it, clients that support a static bearer credential know what to
  // ask the operator for.
  res.setHeader('WWW-Authenticate', 'Bearer realm="EdgeMCP for Axis"');
  res.status(401).json({
    jsonrpc: '2.0',
    error: { code: -32001, message: 'Unauthorized: bearer token required.' },
    id: null,
  });
}

function registerRoutes(app: express.Express, includeCgi: boolean, channel: 'proxy' | 'direct'): void {
  app.post(RE_MCP, makeMcpPostHandler(channel));
  app.get(RE_MCP, methodNotAllowed);
  app.delete(RE_MCP, methodNotAllowed);
  if (includeCgi) {
    app.get(RE_STATUS, statusCgi);
    app.get(RE_SETTINGS, settingsCgi);
    app.post(RE_SETTINGS, settingsCgi);
    app.get(RE_LOG, logCgi);
  }
}

// Catches anything unhandled anywhere in the chain -- including JSON body-parse
// failures, which by default produce Express's generic (non-JSON) error page.
// That's exactly what was happening under CamScripter's proxy: the client's
// r.json() on the error response threw, falling back to a bare "HTTP 500"
// with no detail, and the request never showed up in the Live Log because the
// logging middleware used to run AFTER express.json() -- an error there skipped
// straight past it. Now every request is logged first (see below), and any
// error, wherever it originates, is logged and returned as real JSON.
function errorHandler(
  err: unknown,
  req: Request,
  res: Response,
  // eslint-disable-next-line @typescript-eslint/no-unused-vars
  _next: express.NextFunction
): void {
  const msg = err instanceof Error ? err.message : String(err);
  pushLog('error', `unhandled error on ${req.method} ${req.path}: ${msg}`);
  console.error('[edgemcp] unhandled error:', err);
  if (!res.headersSent) {
    res.status(500).json({ ok: false, error: msg });
  }
}

function buildPrimaryApp(): express.Express {
  const app = express();
  // Log every incoming request into the ring buffer (shown in the UI Live Log
  // and mirrored to the AXIS app log) BEFORE body parsing, so it's always
  // visible even if JSON parsing itself throws.
  app.use((req, _res, next) => {
    if (!RE_LOG.test(req.path)) pushLog('info', `${req.method} ${req.path}`);
    next();
  });
  app.use(express.json({ limit: '4mb' }));
  registerRoutes(app, true, 'proxy');
  // Needle endpoints (/needle.cgi, /needle_ask.cgi, /needle_selftest.cgi). Primary app
  // only, so they sit behind the camera's admin digest auth like the other CGIs
  // and are never exposed on the direct LAN port.
  app.use(needleRouter());
  // Convenience for local dev / direct access (AXIS OS serves the real one).
  if (fs.existsSync(HTML_DIR)) {
    app.use('/', express.static(HTML_DIR));
  }
  app.use(errorHandler);
  return app;
}

/**
 * DNS-rebinding guard for the direct listener.
 *
 * The attack: a page on the LAN user's browser resolves an attacker-controlled
 * name to the camera's address and POSTs to :8000/mcp with the browser's
 * network position. The bearer token does not help — the browser is simply
 * asked to send it, or the port is running without one.
 *
 * Browsers always attach `Origin` on a cross-origin POST; the MCP clients this
 * port exists for (Claude Desktop and friends) are not browsers and send none.
 * The guard passes a missing Origin and rejects a present-but-not-allowed one
 * with 403, which is exactly the shape of the threat. Allowing only loopback
 * therefore blocks browser-originated calls without touching a real client.
 */
const validateOrigin = originValidation(['localhost', '127.0.0.1', '[::1]']);

function buildDirectApp(): express.Express {
  const app = express();
  // Runs before the bearer gate: a rebound request should never reach the
  // token comparison at all.
  app.use((req, res, next) => {
    if (!validateOrigin(req, res)) return; // guard already answered 403
    next();
  });
  app.use(bearerGate);
  app.use(express.json({ limit: '4mb' }));
  registerRoutes(app, false, 'direct');
  app.use(errorHandler);
  return app;
}

// ---- Direct listener lifecycle ----------------------------------------------
// The direct MCP listener is managed here so it can be started, stopped, or
// moved to another port live when the operator saves settings — no app restart
// needed. Bearer-token and access-level changes need no rebind at all: the
// gate reads settings on every request.

let directServer: ReturnType<express.Express['listen']> | undefined;
let directPortActive = 0;

function syncDirectServer(): void {
  const s = loadSettings();
  const wantPort =
    s.directPortEnabled && s.directPort && s.directPort !== PRIMARY_PORT ? s.directPort : 0;

  if (wantPort === directPortActive) {
    if (wantPort && !s.bearerToken) {
      pushLog('warn', 'SECURITY: direct MCP port is enabled WITHOUT a bearer token — anyone on the LAN can call tools. Set a token on the settings page.');
    }
    return; // nothing to rebind
  }

  if (directServer) {
    const old = directServer;
    directServer = undefined;
    old.close();
    // Node >= 18.2: drop keep-alive connections so the port frees immediately.
    (old as unknown as { closeAllConnections?: () => void }).closeAllConnections?.();
    pushLog('info', `direct MCP server on ${directPortActive} stopped`);
    directPortActive = 0;
  }

  if (!wantPort) return;

  if (!s.bearerToken) {
    // Legacy installs may have the port enabled with no token. Keep working
    // (don't silently lock existing clients out) but warn loudly.
    pushLog('warn', 'SECURITY: direct MCP port is enabled WITHOUT a bearer token — anyone on the LAN can call tools. Set a token on the settings page.');
  }
  const direct = buildDirectApp();
  const srv = direct.listen(wantPort, '0.0.0.0', () => {
    const cur = loadSettings();
    pushLog('info', `direct MCP server listening on ${wantPort} (bearer=${cur.bearerToken ? 'on' : 'off'}, access=${cur.accessLevel})`);
  });
  srv.on('error', (e) => {
    pushLog('error', `direct server failed on ${wantPort}: ${(e as Error).message}`);
    if (directServer === srv) {
      directServer = undefined;
      directPortActive = 0;
    }
  });
  directServer = srv;
  directPortActive = wantPort;
}

function main(): void {
  const primary = buildPrimaryApp();
  const primaryServer = primary.listen(PRIMARY_PORT, '0.0.0.0', () => {
    pushLog('info', `primary HTTP server listening on ${PRIMARY_PORT}`);
    pushLog('info', 'MCP endpoint (via reverse proxy): /local/needle_mcp/mcp');
  });

  syncDirectServer();

  // Non-blocking: a missing engine binary or a failed start is logged and the
  // MCP server keeps working. Needle never gets to break the ACAP.
  void initNeedle();

  const shutdown = () => {
    pushLog('info', 'shutting down...');
    shutdownNeedle();
    primaryServer.close();
    directServer?.close();
    process.exit(0);
  };
  process.on('SIGINT', shutdown);
  process.on('SIGTERM', shutdown);
}

main();
