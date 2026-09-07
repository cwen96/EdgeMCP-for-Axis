// The direct LAN listener's two gates, over real HTTP.
//
// This listener is the one exposed on the network without the camera's digest
// auth in front of it, so it is the piece worth testing adversarially. The test
// runs with its own PERSISTENT_DATA_PATH so it configures the direct port
// without touching whatever settings the machine already has.
const test = require('node:test');
const assert = require('node:assert');
const { spawn } = require('node:child_process');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');

const PORT = 39700 + Math.floor(Math.random() * 90);
const DIRECT = PORT + 1;
const TOKEN = 'test-bearer-token-do-not-ship';

let child;
let dataDir;

async function post(headers = {}) {
  return fetch(`http://127.0.0.1:${DIRECT}/mcp`, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/json',
      Accept: 'application/json, text/event-stream',
      ...headers,
    },
    body: JSON.stringify({ jsonrpc: '2.0', id: 1, method: 'tools/list', params: {} }),
  });
}

const auth = { Authorization: `Bearer ${TOKEN}` };

test.before(async () => {
  dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'edgemcp-sec-'));
  fs.writeFileSync(
    path.join(dataDir, 'settings.json'),
    JSON.stringify({
      directPortEnabled: true,
      directPort: DIRECT,
      bearerToken: TOKEN,
      accessLevel: 'operate',
      vapixUser: 'x',
      vapixPass: 'y',
    }),
  );
  child = spawn(process.execPath, [path.join(__dirname, '..', 'dist', 'bootstrap.js')], {
    env: { ...process.env, HTTP_PORT: String(PORT), PERSISTENT_DATA_PATH: dataDir },
    stdio: 'ignore',
  });
  for (let i = 0; i < 60; i++) {
    try {
      await post(auth);
      return;
    } catch {
      await new Promise((r) => setTimeout(r, 100));
    }
  }
  throw new Error('direct listener did not come up');
});

test.after(() => child?.kill());

// ---- P1.4 DNS-rebinding guard ----------------------------------------------

test('a real MCP client (no Origin header) is allowed through', async () => {
  // The single most important case: Claude Desktop and friends are not
  // browsers and send no Origin. A guard that rejected these would lock out
  // every legitimate client while stopping nothing.
  const res = await post(auth);
  assert.strictEqual(res.status, 200);
});

test('a browser-originated cross-site POST is rejected with 403', async () => {
  const res = await post({ ...auth, Origin: 'http://evil.example.com' });
  assert.strictEqual(res.status, 403);
});

test('a loopback Origin is allowed', async () => {
  const res = await post({ ...auth, Origin: 'http://localhost:3000' });
  assert.strictEqual(res.status, 200);
});

test('the origin guard runs before the bearer comparison', async () => {
  // A rebound request must never reach the token check -- otherwise the
  // response timing distinguishes a valid token from an invalid one even
  // though the request was going to be refused anyway.
  const res = await post({ Authorization: 'Bearer wrong', Origin: 'http://evil.example.com' });
  assert.strictEqual(res.status, 403, 'expected 403 from the origin guard, not 401 from the token gate');
});

// ---- P1.3 / bearer gate -----------------------------------------------------

test('a wrong token is 401 and names the scheme', async () => {
  const res = await post({ Authorization: 'Bearer wrong' });
  assert.strictEqual(res.status, 401);
  assert.match(res.headers.get('www-authenticate') || '', /^Bearer /,
    'without WWW-Authenticate a client sees an opaque 401 and cannot know what to ask for');
});

test('a missing Authorization header is 401', async () => {
  const res = await post();
  assert.strictEqual(res.status, 401);
});

test('the correct token is accepted', async () => {
  const res = await post(auth);
  assert.strictEqual(res.status, 200);
});
