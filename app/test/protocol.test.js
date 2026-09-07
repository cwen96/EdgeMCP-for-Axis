// Both protocol eras, over real HTTP against the real bootstrap.
//
// The SDK v2 serving entry answers 2025-era and 2026-07-28 clients from the
// same endpoint. That dual behaviour is the whole reason for the migration and
// it is invisible to a unit test -- it lives in the transport, the envelope
// validation and the response shaping. So this boots the actual app.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const path = require('node:path');

const PORT = 39000 + Math.floor(Math.random() * 900);
const MODERN = '2026-07-28';

const META = {
  'io.modelcontextprotocol/protocolVersion': MODERN,
  'io.modelcontextprotocol/clientCapabilities': {},
  'io.modelcontextprotocol/clientInfo': { name: 'protocol-test', version: '1' },
};

let child;

async function rpc(body, headers = {}) {
  const res = await fetch(`http://127.0.0.1:${PORT}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify(body),
  });
  const text = await res.text();
  // The entry may answer as a single JSON body or upgrade to SSE.
  const m = text.match(/^data: (.*)$/m);
  return JSON.parse(m ? m[1] : text);
}

test.before(async () => {
  child = spawn(process.execPath, [path.join(__dirname, '..', 'dist', 'bootstrap.js')], {
    env: { ...process.env, HTTP_PORT: String(PORT) },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      await fetch(`http://127.0.0.1:${PORT}/status.cgi`);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error('server did not start');
});

test.after(() => child?.kill());

// ---- 2025 era ---------------------------------------------------------------

test('2025: initialize still negotiates', async () => {
  const r = await rpc({
    jsonrpc: '2.0', id: 1, method: 'initialize',
    params: { protocolVersion: '2025-06-18', capabilities: {}, clientInfo: { name: 'legacy', version: '1' } },
  });
  assert.strictEqual(r.result.protocolVersion, '2025-06-18');
  assert.strictEqual(r.result.serverInfo.name, 'edgemcp-for-axis');
});

test('2025: tools/list works and carries NO cache fields', async () => {
  const r = await rpc({ jsonrpc: '2.0', id: 2, method: 'tools/list', params: {} });
  assert.ok(r.result.tools.length > 100);
  // Cacheable-result fields are a 2026-07-28 construct; emitting them to a
  // 2025 client would be a protocol violation.
  assert.strictEqual(r.result.ttlMs, undefined);
  assert.strictEqual(r.result.resultType, undefined);
});

test('2025: tools/call executes', async () => {
  const r = await rpc({
    jsonrpc: '2.0', id: 3, method: 'tools/call',
    params: { name: 'get_rtsp_url', arguments: {} },
  });
  assert.ok(r.result.content[0].text.includes('rtsp://'));
});

// ---- 2026-07-28 era ---------------------------------------------------------

const modernHeaders = (method, name) => ({
  'MCP-Protocol-Version': MODERN,
  'Mcp-Method': method,
  ...(name ? { 'Mcp-Name': name } : {}),
});

test('2026: server/discover advertises the revision', async () => {
  const r = await rpc(
    { jsonrpc: '2.0', id: 10, method: 'server/discover', params: { _meta: META } },
    modernHeaders('server/discover'),
  );
  assert.ok(r.result.supportedVersions.includes(MODERN));
  assert.strictEqual(r.result._meta['io.modelcontextprotocol/serverInfo'].name, 'edgemcp-for-axis');
});

test('2026: tools/list works with no initialize handshake at all', async () => {
  const r = await rpc(
    { jsonrpc: '2.0', id: 11, method: 'tools/list', params: { _meta: META } },
    modernHeaders('tools/list'),
  );
  assert.ok(r.result.tools.length > 100);
  assert.strictEqual(r.result.resultType, 'complete', 'resultType is required in 2026-07-28');
});

test('2026: tools/list carries the cache hint (P0.7)', async () => {
  const r = await rpc(
    { jsonrpc: '2.0', id: 12, method: 'tools/list', params: { _meta: META } },
    modernHeaders('tools/list'),
  );
  // Default is ttlMs 0 -- "never cache" -- which would re-send a 176 KB /
  // ~44 000-token list every turn. If this ever reads 0 again, that regressed.
  assert.strictEqual(r.result.ttlMs, 3_600_000);
  assert.strictEqual(r.result.cacheScope, 'private');
});

test('2026: tools/call executes and is enveloped', async () => {
  const r = await rpc(
    { jsonrpc: '2.0', id: 13, method: 'tools/call',
      params: { name: 'get_rtsp_url', arguments: {}, _meta: META } },
    modernHeaders('tools/call', 'get_rtsp_url'),
  );
  assert.ok(r.result.content[0].text.includes('rtsp://'));
  assert.strictEqual(r.result.resultType, 'complete');
});

test('2026: a malformed envelope is rejected, not silently served', async () => {
  const bad = { ...META };
  delete bad['io.modelcontextprotocol/clientCapabilities'];
  const r = await rpc(
    { jsonrpc: '2.0', id: 14, method: 'tools/list', params: { _meta: bad } },
    modernHeaders('tools/list'),
  );
  assert.ok(r.error, 'a missing required _meta key must be an error');
  assert.match(r.error.message, /clientCapabilities/);
});
