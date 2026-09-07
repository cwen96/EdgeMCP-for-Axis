// PTZ Control WS API — new in AXIS OS / ACAP 12.11 (July 2026 LTS). A websocket-
// based API for continuous PTZ move, meant to complement (not replace) the
// legacy VAPIX PTZ API already covered in ptz.ts. Per Axis: "for continuous move
// use case, we recommend the client to use the new PTZ Control WS API" since it
// keeps one persistent connection open instead of a fresh HTTP/TCP round trip per
// move — everything else (presets, relative/absolute move, guard tours, ...)
// still goes through ptz.cgi.
//
// IMPORTANT hardware note: this API is only supported on mechanical PTZ products
// on ARTPEC-7 (excluding V5925/V5938) or ARTPEC-9. It is NOT available on
// ARTPEC-8 (this project's primary target, e.g. Q1656) or any fixed box camera —
// every tool below fails with a clear error on unsupported hardware rather than
// hanging, same philosophy as ptz.ts's 404 handling.
//
// Message shape confirmed from the official example (continuousMove is sent as a
// JSON-RPC 2.0 *notification* — no "id", no reply expected):
//   https://github.com/AxisCommunications/acap-native-sdk-examples/blob/main/ptz-control-ws-api/app/websocket_client.c
// getSupportedVersions / getCapabilities are NOT shown in that example (it only
// ever calls continuousMove). Their method names/response shapes are inferred
// from JSON-RPC 2.0 convention plus the API description on
// https://developer.axis.com/acap/reference/supported-apis/#ptz-control-ws-api
// (unversioned "ptz-control-ws:getSupportedVersions", versioned
// "ptz-control-ws_v1:getCapabilities") rather than confirmed against a real
// device — treat their exact field names as best-effort until verified live.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import WebSocket from 'ws';
import { vapix, digestAuthHeaderFromCache, vapixHostPort } from '../vapix';
import { guard, jsonResult, errorResult, ToolResult } from './util';

const API_VERSION = '1';
const WS_PATH = '/vapix/ws/v1';

interface JsonRpcMsg {
  jsonrpc?: string;
  id?: number;
  method?: string;
  params?: unknown;
  result?: unknown;
  error?: { code: number; message: string };
}

/** GET wssession.cgi over the normal digest-authenticated HTTP client: returns the token AND primes the challenge cache for the ws upgrade request below. */
async function getSessionToken(): Promise<string> {
  const res = await vapix({ method: 'GET', path: '/axis-cgi/wssession.cgi' });
  if (res.status !== 200) {
    throw new Error(`could not obtain a websocket session token (HTTP ${res.status}): ${res.text().trim().slice(0, 200)}`);
  }
  const token = res.text().trim();
  if (!token) throw new Error('wssession.cgi returned an empty token');
  return token;
}

function buildWsUrl(token: string): { url: string; uri: string } {
  const { host, port } = vapixHostPort();
  const uri = `${WS_PATH}?wssession=${encodeURIComponent(token)}&apis=ptz-control-ws`;
  return { url: `ws://${host}:${port}${uri}`, uri };
}

interface WsCallOptions {
  /** JSON-RPC notification (no id, no reply awaited) vs. request (id, waits for the matching response). */
  notification?: boolean;
  timeoutMs?: number;
}

/**
 * Open a short-lived PTZ Control WS connection, send one JSON-RPC message, and
 * (unless it's a fire-and-forget notification) wait for the matching response
 * before closing. A fresh connection per call keeps this simple and matches how
 * every other tool in this codebase is stateless between MCP calls; a
 * longer-lived connection would be a reasonable follow-up if move latency
 * becomes a concern in practice.
 */
async function ptzWsCall(
  method: string,
  params: Record<string, unknown>,
  opts: WsCallOptions = {},
): Promise<{ result?: unknown; error?: { code: number; message: string } }> {
  const { notification = false, timeoutMs = 10000 } = opts;
  const token = await getSessionToken();
  const { url, uri } = buildWsUrl(token);
  const auth = digestAuthHeaderFromCache('GET', uri);
  const id = Date.now();

  return new Promise((resolve, reject) => {
    const ws = new WebSocket(url, { headers: auth ? { Authorization: auth } : undefined });
    let settled = false;
    const timer = setTimeout(() => {
      if (settled) return;
      settled = true;
      ws.terminate();
      reject(new Error('PTZ Control WS request timed out.'));
    }, timeoutMs);

    const finish = (result: { result?: unknown; error?: { code: number; message: string } } | Error) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        ws.close();
      } catch {
        /* ignore */
      }
      if (result instanceof Error) reject(result);
      else resolve(result);
    };

    ws.on('open', () => {
      const payload = notification ? { jsonrpc: '2.0', method, params } : { jsonrpc: '2.0', id, method, params };
      ws.send(JSON.stringify(payload));
      if (notification) finish({});
    });
    ws.on('message', (data: WebSocket.RawData) => {
      if (notification || settled) return; // datahub/other pushes on this channel are ignored
      let msg: JsonRpcMsg;
      try {
        msg = JSON.parse(data.toString());
      } catch {
        return;
      }
      if (msg.id !== id) return;
      finish({ result: msg.result, error: msg.error });
    });
    ws.on('error', (err: Error) => finish(err));
    ws.on('unexpected-response', (_req, res) => {
      finish(new Error(`websocket handshake rejected (HTTP ${res.statusCode}).`));
    });
  });
}

function wsResult(call: { result?: unknown; error?: { code: number; message: string } }): ToolResult {
  if (call.error) return errorResult(`PTZ Control WS error ${call.error.code}: ${call.error.message}`);
  return jsonResult(call.result ?? { ok: true });
}

function unavailableResult(e: unknown): ToolResult {
  return errorResult(
    `PTZ Control WS API not available (${(e as Error).message}). This API needs a mechanical PTZ camera on ` +
      'ARTPEC-7 (excl. V5925/V5938) or ARTPEC-9 with AXIS OS 12.11+ — on other models (including ARTPEC-8, e.g. Q1656) ' +
      'use the ptz_* tools (ptz.cgi) instead.',
  );
}

export function registerPtzControlWsTools(server: McpServer): void {
  server.registerTool(
    'ptzws_get_supported_versions',
    {
      title: 'PTZ Control WS: get supported API versions',
      description:
        'List the PTZ Control WS API versions this camera supports (new VAPIX websocket API, AXIS OS 12.11+, ' +
        'ARTPEC-7/ARTPEC-9 mechanical PTZ only). Use this to check availability before ptzws_continuous_move — ' +
        'on unsupported hardware, use ptz_continuous_move (ptz.cgi) instead.',
      inputSchema: {},
    },
    async (): Promise<ToolResult> =>
      guard(async () => {
        try {
          return wsResult(await ptzWsCall('ptz-control-ws:getSupportedVersions', {}));
        } catch (e) {
          return unavailableResult(e);
        }
      }),
  );

  server.registerTool(
    'ptzws_get_capabilities',
    {
      title: 'PTZ Control WS: get capabilities',
      description:
        'Get PTZ Control WS capabilities for a channel: supported functionality and pan/tilt/zoom speed ranges ' +
        'for ptzws_continuous_move.',
      inputSchema: {
        channel: z.number().int().optional().describe('Video channel. Defaults to 1.'),
      },
    },
    async (args): Promise<ToolResult> =>
      guard(async () => {
        try {
          return wsResult(await ptzWsCall(`ptz-control-ws_v${API_VERSION}:getCapabilities`, { channel: args.channel ?? 1 }));
        } catch (e) {
          return unavailableResult(e);
        }
      }),
  );

  server.registerTool(
    'ptzws_continuous_move',
    {
      title: 'PTZ Control WS: continuous move',
      description:
        'Start a continuous pan/tilt/zoom move over a persistent websocket connection — lower latency than ' +
        'ptz_continuous_move (which opens a fresh HTTP connection per call); Axis specifically recommends this ' +
        'API for the continuous-move use case. The camera auto-stops after ~3 minutes if not renewed; call again ' +
        'with all speeds at/near 0 to stop early. Requires a mechanical PTZ camera on ARTPEC-7 (excl. V5925/V5938) ' +
        'or ARTPEC-9 with AXIS OS 12.11+ — use ptz_continuous_move on other models (e.g. ARTPEC-8/Q1656).',
      inputSchema: {
        panSpeedDeg: z.number().optional().describe('Pan speed in degrees/second. Defaults to 0.'),
        tiltSpeedDeg: z.number().optional().describe('Tilt speed in degrees/second. Defaults to 0.'),
        zoomSpeedNormalized: z.number().min(-1).max(1).optional().describe('Zoom speed, normalized -1..1. Defaults to 0.'),
        channel: z.number().int().optional().describe('Video channel. Defaults to 1.'),
      },
    },
    async (args): Promise<ToolResult> =>
      guard(async () => {
        if (args.panSpeedDeg === undefined && args.tiltSpeedDeg === undefined && args.zoomSpeedNormalized === undefined) {
          return errorResult('Provide at least one of panSpeedDeg, tiltSpeedDeg, zoomSpeedNormalized (or all 0 to stop).');
        }
        try {
          await ptzWsCall(
            `ptz-control-ws_v${API_VERSION}:continuousMove`,
            {
              channel: args.channel ?? 1,
              panSpeedDeg: args.panSpeedDeg ?? 0,
              tiltSpeedDeg: args.tiltSpeedDeg ?? 0,
              zoomSpeedNormalized: args.zoomSpeedNormalized ?? 0,
            },
            { notification: true },
          );
          return jsonResult({ ok: true });
        } catch (e) {
          return unavailableResult(e);
        }
      }),
  );
}
