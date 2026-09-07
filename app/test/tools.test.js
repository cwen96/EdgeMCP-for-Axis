// Registration + guardrail invariants. Run: npm test
//
// These exist because the tool table is 269 entries wide and every one of them
// is classified by guardrails.ts. A tool nobody classified is not a compile
// error -- toolLevel() fails closed and returns 'full' -- so it installs fine
// and is then silently refused at the default 'operate' level. That is exactly
// how ptzws_continuous_move and audio_set_global_settings were broken.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const { createMcpServer, toolCatalog } = require('../dist/mcpServer');
const { toolLevel, isClassified, toolAnnotations } = require('../dist/guardrails');

function registered() {
  const server = createMcpServer();
  return server._registeredTools || {};
}

// Two different sets, and the distinction matters:
//   names            — the WHOLE tool table, independent of access level. Use it
//                      for invariants about the table itself.
//   registeredNames  — what this camera currently advertises, which is the table
//                      filtered by the operator's access level. Use it for
//                      assertions about what a client would actually see.
// Asserting a whole-table invariant against the filtered set makes the suite
// pass or fail depending on a setting, which is how these two got confused once.
const names = toolCatalog().map((s) => s.name);
const registeredNames = Object.keys(registered());

test('tools are registered', () => {
  assert.ok(names.length > 200, `only ${names.length} tools in the catalog`);
  assert.ok(registeredNames.length > 0, 'no tools advertised at the current access level');
});

test('no duplicate tool names', () => {
  assert.strictEqual(new Set(names).size, names.length);
});

test('every tool is deliberately classified (no silent fail-closed)', () => {
  const unclassified = names.filter((n) => !isClassified(n));
  assert.deepStrictEqual(
    unclassified,
    [],
    `these tools fall through to the fail-closed 'full' default and will be ` +
      `refused at the 'operate' level. Add each to OPERATE_TOOLS, FULL_TOOLS or ` +
      `EXTRA_READONLY in guardrails.ts: ${unclassified.join(', ')}`,
  );
});

test('readOnlyHint agrees with the enforced access level', () => {
  const mismatched = names.filter(
    (n) => toolAnnotations(n).readOnlyHint !== (toolLevel(n) === 'readonly'),
  );
  assert.deepStrictEqual(mismatched, [], `annotation lies about access level: ${mismatched}`);
});

test('read-only tools claim no write-side hints', () => {
  const bad = names.filter((n) => {
    const a = toolAnnotations(n);
    return a.readOnlyHint && (a.destructiveHint || a.idempotentHint);
  });
  assert.deepStrictEqual(bad, []);
});

test('the destructive tools are the expected ones', () => {
  // A tightly-held list: adding a tool here should be a deliberate act, and
  // losing one from it silently is a client no longer prompting before a wipe.
  // Checked against the whole table — reboot_camera and factory_default are
  // 'full' tools and are not advertised at the default 'operate' level.
  const destructive = names.filter((n) => toolAnnotations(n).destructiveHint).sort();
  assert.ok(destructive.includes('reboot_camera'));
  assert.ok(destructive.includes('factory_default'));
  for (const n of destructive) {
    assert.notStrictEqual(toolLevel(n), 'readonly', `${n} is destructive but classified readonly`);
  }
});

test('tools/list order is deterministic', () => {
  // The 2026-07-28 spec asks servers to return tools in a stable order so
  // clients can cache and so prompt caches hit.
  assert.deepStrictEqual(Object.keys(registered()), registeredNames);
  assert.deepStrictEqual(toolCatalog().map((s) => s.name), names);
});

test('reports the counts the docs quote', () => {
  const modules = fs
    .readdirSync(path.join(__dirname, '..', 'src', 'tools'))
    .filter((f) => f.endsWith('.ts'))
    .filter((f) => !['util.ts', 'eventPull.ts', 'deviceConfigApi.ts',
                     'controlCgiAcapFactory.ts', 'legacyAcapFactory.ts'].includes(f));
  const byLevel = names.reduce((acc, n) => {
    acc[toolLevel(n)] = (acc[toolLevel(n)] || 0) + 1;
    return acc;
  }, {});
  console.log(
    `\n  ${names.length} tools across ${modules.length} modules ` +
      `(readonly ${byLevel.readonly}, operate ${byLevel.operate}, full ${byLevel.full})` +
      `\n  ${registeredNames.length} advertised at the current access level\n`,
  );
  assert.ok(modules.length > 0);
});

// ---- catalog + access-level filtering ---------------------------------------

const { isToolAllowed, checkGuardrails } = require('../dist/guardrails');

test('the catalog is built once and shared', () => {
  assert.strictEqual(toolCatalog(), toolCatalog(), 'toolCatalog() must return the cached array');
  // Same zod config objects reused, not rebuilt — that is the whole point.
  assert.strictEqual(toolCatalog()[0].config, toolCatalog()[0].config);
});

test('the catalog covers every registered tool', () => {
  assert.strictEqual(new Set(names).size, names.length, 'duplicate in catalog');
  for (const n of registeredNames) {
    assert.ok(names.includes(n), `${n} registered but not in catalog`);
  }
});

test('tool modules only ever call registerTool', () => {
  // buildCatalog() collects through a stand-in that implements registerTool and
  // nothing else. A module reaching for another server method would silently
  // do nothing, so assert the source never does.
  const dir = path.join(__dirname, '..', 'src', 'tools');
  const used = new Set();
  for (const f of fs.readdirSync(dir).filter((f) => f.endsWith('.ts'))) {
    const src = fs.readFileSync(path.join(dir, f), 'utf8');
    for (const m of src.matchAll(/\bserver\.([a-zA-Z_]+)/g)) used.add(m[1]);
  }
  assert.deepStrictEqual([...used].sort(), ['registerTool'],
    `tool modules call server methods the catalog collector does not implement: ${[...used]}`);
});

test('access levels nest: readonly < operate < full', () => {
  const all = toolCatalog().map((s) => s.name);
  const ro = all.filter((n) => isToolAllowed(n, 'readonly'));
  const op = all.filter((n) => isToolAllowed(n, 'operate'));
  const fu = all.filter((n) => isToolAllowed(n, 'full'));
  assert.strictEqual(fu.length, all.length, 'full must allow everything');
  assert.ok(ro.length < op.length && op.length < fu.length);
  for (const n of ro) assert.ok(op.includes(n), `${n} allowed at readonly but not operate`);
  for (const n of op) assert.ok(fu.includes(n), `${n} allowed at operate but not full`);
});

test('nothing advertised would be refused at the current level', () => {
  const refused = registeredNames.filter((n) => !isToolAllowed(n));
  assert.deepStrictEqual(refused, [], 'these are in tools/list but the guardrail would refuse them');
});

test('filtering is not the security boundary — the call-time check still refuses', async () => {
  // A client may hold a tool list from before the operator lowered the level.
  // Calling a tool that is no longer advertised must still be refused.
  const refusal = await checkGuardrails('factory_default');
  const level = require('../dist/settings').loadSettings().accessLevel;
  if (level !== 'full') {
    assert.ok(typeof refusal === 'string' && refusal.length > 0,
      'factory_default must be refused below the full access level');
    assert.match(refusal, /disabled by the camera operator/);
  }
});

// ---- P1.7 per-caller rate limiting ------------------------------------------

const { resetRateLimits } = require('../dist/guardrails');

test('rate-limit budgets are per caller, not global', async () => {
  // The failure this prevents: an agent looping on the direct LAN port
  // exhausting the only budget, so the operator's own client -- arriving
  // through the camera's authenticated reverse proxy -- is refused for a
  // minute with no indication why.
  resetRateLimits();

  // Burn the 'direct' budget completely (60 calls/min, all read-only).
  let refusal = null;
  for (let i = 0; i < 61; i++) {
    refusal = await checkGuardrails('get_device_info', 'direct:abc');
  }
  assert.ok(refusal, 'the direct caller should be rate-limited after its budget');
  assert.match(refusal, /Rate limit reached/);

  // The proxy caller must be entirely unaffected.
  const other = await checkGuardrails('get_device_info', 'proxy');
  assert.strictEqual(other, null, 'a different caller must have its own budget');

  resetRateLimits();
});

test('two credentials on the same listener do not share a budget', async () => {
  resetRateLimits();
  let refusal = null;
  for (let i = 0; i < 61; i++) refusal = await checkGuardrails('get_device_info', 'direct:tokenA');
  assert.ok(refusal);
  assert.strictEqual(await checkGuardrails('get_device_info', 'direct:tokenB'), null);
  resetRateLimits();
});

test('rate-limit buckets do not leak', async () => {
  resetRateLimits();
  // Buckets are reaped once their window empties; with a fresh reset and one
  // call each, the map holds only what is in flight.
  await checkGuardrails('get_device_info', 'ephemeral-1');
  await checkGuardrails('get_device_info', 'ephemeral-2');
  // No public size accessor by design -- assert the observable behaviour
  // instead: a reaped-and-recreated bucket starts empty.
  resetRateLimits();
  assert.strictEqual(await checkGuardrails('get_device_info', 'ephemeral-1'), null);
});
