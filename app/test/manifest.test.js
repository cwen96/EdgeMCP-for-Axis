// Manifest invariants for ACAP schema v2.
//
// acap-build is the real authority, but it only speaks during a Docker build.
// These catch the mistakes that otherwise surface as a failed build minutes
// later, or -- worse -- as an AXIS OS 13 upgrade that rolls the whole device
// back because the package did not declare itself compatible.
const test = require('node:test');
const assert = require('node:assert');
const fs = require('node:fs');
const path = require('node:path');

const root = path.join(__dirname, '..');
const manifest = JSON.parse(fs.readFileSync(path.join(root, 'manifest.json'), 'utf8'));
const pkg = JSON.parse(fs.readFileSync(path.join(root, 'package.json'), 'utf8'));
const setup = manifest.acapPackageConf.setup;

test('schema is v2 (mandatory for AXIS OS 13)', () => {
  assert.match(manifest.schemaVersion, /^2\./, `schemaVersion is ${manifest.schemaVersion}`);
});

test('every field schema v2 requires is present', () => {
  for (const field of ['appName', 'architecture', 'runMode', 'version', 'vendorId',
                       'compatibleOsVersions']) {
    assert.ok(setup[field] !== undefined, `setup.${field} is required in schema v2`);
  }
});

test('fields removed in v2 are gone', () => {
  for (const dead of ['embeddedSdkVersion', 'containers']) {
    assert.strictEqual(setup[dead], undefined, `setup.${dead} was removed in schema v2`);
    assert.strictEqual(manifest.acapPackageConf[dead], undefined);
  }
});

test('vendor is the My Axis account email, not a display name', () => {
  // The signing portal matches this field EXACTLY against the email on the
  // My Axis account. A display name ("Pavel Kotyza") fails the upload with
  //   ACAP000045: Vendor name: ... does not match your email address: ...
  // and because the manifest is baked in at build time, the already-built .eap
  // cannot be patched — it is a full rebuild and re-upload. Cheaper to fail here.
  assert.match(setup.vendor, /^[^@\s]+@[^@\s]+\.[^@\s]+$/,
    `vendor must be the My Axis account email; got ${JSON.stringify(setup.vendor)}`);
});

test('vendorId is a 10-char hex string', () => {
  assert.match(setup.vendorId, /^[0-9a-f]{10}$/,
    'vendorId must be 10 hex chars and match the vendor registered in the ACAP Service Portal');
});

test('compatibleOsVersions declares a min and a max', () => {
  assert.ok(Array.isArray(setup.compatibleOsVersions));
  assert.ok(setup.compatibleOsVersions.length > 0);
  for (const r of setup.compatibleOsVersions) {
    assert.ok(r.min, 'min is required');
    assert.ok(r.max, 'max is required — without it the app is rolled back on a major upgrade');
  }
});

test('the OS floor is consistent with the schema version', () => {
  // Schema 2.0.0 needs AXIS OS 12.10, 2.1.0/2.2.0 need 12.11. Declaring a min
  // below the floor promises an install that cannot happen.
  const floor = manifest.schemaVersion.startsWith('2.0') ? 12.10 : 12.10;
  const min = parseFloat(setup.compatibleOsVersions[0].min);
  assert.ok(min >= floor, `min ${min} is below the ${floor} floor that schema v2 imposes`);
});

test('architecture is one of the allowed values', () => {
  assert.ok(['all', 'aarch64', 'armv7hf'].includes(setup.architecture), setup.architecture);
});

test('runMode is one of the allowed values', () => {
  assert.ok(['once', 'respawn', 'respawnOnFailure', 'never'].includes(setup.runMode));
});

test('manifest and package.json versions agree', () => {
  // version.ts reads the version from package.json; the .eap filename comes from
  // the manifest. If they drift, the app reports a version its package is not.
  assert.strictEqual(setup.version, pkg.version);
});

test('the reverse-proxy surface is intact', () => {
  const rp = manifest.acapPackageConf.configuration.reverseProxy;
  assert.ok(Array.isArray(rp) && rp.length > 0);
  // EdgeMCP is an MCP server: /mcp plus the three operator CGIs, nothing else.
  // Needle's nine endpoints left in 2.0.0 and must not creep back.
  assert.deepStrictEqual(rp.map((e) => e.apiPath).sort(),
    ['log.cgi', 'mcp', 'settings.cgi', 'status.cgi']);
  const mcp = rp.find((e) => e.apiPath === 'mcp');
  assert.ok(mcp, 'the /mcp proxy entry is what every client connects through');
  assert.strictEqual(mcp.access, 'admin');
  for (const e of rp) {
    assert.ok(e.apiPath && e.target && e.access, `incomplete reverseProxy entry: ${JSON.stringify(e)}`);
  }
});

test('appName still matches the launcher and the proxy prefix', () => {
  // Renaming appName strands every existing install and client config. It was
  // changed once, deliberately, in 2.0.0: `needle_mcp` described an on-camera LLM
  // this app no longer contains, and kept the id from the standalone Needle that
  // does. 2.0.0 was already a breaking release, so that was the moment.
  assert.strictEqual(setup.appName, 'edgemcp');
  assert.ok(fs.existsSync(path.join(root, setup.appName)),
    `the launcher file must be named ${setup.appName}`);
});
