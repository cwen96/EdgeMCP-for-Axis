// Persisted configuration for the EdgeMCP for Axis ACAP.
// Stored as JSON under the app's writable PERSISTENT_DATA_PATH (localdata dir).
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';

export interface Settings {
  /** VAPIX admin username used for on-camera API calls. */
  vapixUser: string;
  /** VAPIX admin password. */
  vapixPass: string;
  /** Camera host for VAPIX calls. From inside the camera this is 127.0.0.1. */
  vapixHost: string;
  /** Enable the unauthenticated direct MCP listener on a fixed port (LAN-only fallback). */
  directPortEnabled: boolean;
  /** Fixed secondary port for direct MCP access (e.g. 8000). */
  directPort: number;
  /** Optional bearer token required on the direct MCP listener. Empty = no auth. */
  bearerToken: string;
  /**
   * MCP tool access level: 'readonly' (inspect only), 'operate' (PTZ, overlays,
   * streams, I/O — default), 'full' (adds reboot/factory default/set_param/control_app).
   */
  accessLevel: 'readonly' | 'operate' | 'full';
  /** UI theme preference: 'light' (default) or 'dark'. */
  theme: 'light' | 'dark';
  /** Force a specific Live Log logo ('' = auto-detect from client name/UA). */
  logoOverride: '' | 'claude' | 'gemini' | 'openai' | 'antigravity' | 'generic';

  // ---- Needle (on-camera 45M tool-calling model) --------------------------
  /** Master switch for the local Needle agent. Off = the ACAP behaves exactly as before. */
  needleEnabled: boolean;
  /** React to analytics events automatically (needs needleEnabled). */
  needleEventsEnabled: boolean;
  /** Decide but never execute. Safe default while rules are being tuned. */
  needleDryRun: boolean;
  /** Comma-separated ONVIF topic substrings to react to, e.g. "ObjectAnalytics,VMD". */
  needleTopics: string;
  /**
   * Site facts the model resolves events against, e.g.
   * "site: loading dock; hours 07:00-19:00; alarm relay 1; preset dock".
   * FACTS, not instructions — Needle's system turn ignores instructions by design.
   */
  needleContext: string;
  /**
   * Event poll cadence in ms (1000-60000).
   *
   * Keep this at or above how long a decision takes (~6-10 s on an ARTPEC-8).
   * The watcher never overlaps ticks, so a shorter interval does not produce
   * more decisions — it just wakes Node on cores the model is using, and makes
   * the configured cadence a fiction.
   */
  needlePollMs: number;
  /** Refuse to execute a call below this confidence (0 = gate off). */
  needleMinConfidence: number;
  /**
   * Where parsed ALPR queries are POSTed. The camera parses natural language
   * into a validated query object; something else does the searching.
   * Empty = keep the JSON in the HTTP response only.
   */
  needleQueryWebhook: string;
  /**
   * Which CamOverlay widgets the model may show and hide, by name, comma
   * separated. Empty = pick automatically (weather and info ticker first, then
   * whatever the operator named), capped at MAX_WIDGETS because every name is
   * rendered into a 256-token window.
   */
  needleWidgets: string;
  /** CamOverlay Custom Graphics service id used to show answers on the video. */
  needleOverlayService: number;
  /** Text field name inside that Custom Graphic. */
  needleOverlayField: string;
  /** How long an answer stays on screen before the widget is hidden again. */
  needleOverlayHoldSec: number;
  /**
   * Put answers on the video by default.
   *
   * A setting rather than a per-request flag because the request is not always
   * a person: an event-driven decision has no console and no checkbox, and the
   * overlay is the ONLY place it can report what it did.
   */
  needleOverlayEcho: boolean;
}

const DEFAULTS: Settings = {
  vapixUser: '',
  vapixPass: '',
  vapixHost: '127.0.0.1',
  directPortEnabled: false, // secure default — opt in via the settings page
  directPort: 8000,
  bearerToken: '',
  accessLevel: 'operate',
  theme: 'light',
  logoOverride: '',
  // Needle is opt-in. Dry run is NOT on by default.
  //
  // It used to be, defended as "the same posture as directPortEnabled", but it
  // is not the same kind of switch: directPortEnabled opens a network port,
  // dry run only decides whether a tool the user explicitly asked for runs.
  // Three problems with the old default:
  //
  //  1. A reinstall wipes localdata/settings.json, so the app came back on
  //     defaults and every build silently re-armed dry run. Untick it, iterate
  //     once, and it is back on with nothing saying so — indistinguishable from
  //     a broken checkbox. The persistence was never broken; the default was
  //     overwriting a deliberate choice.
  //  2. Needle is already gated twice — needleEnabled is off by default and the
  //     access level / profile decides which tools exist at all.
  //  3. It trains distrust of the reply. "Moving to Home (dry run)" beside a
  //     camera that did not move reads as a broken feature, and the habit that
  //     forms is ignoring the suffix — the wrong habit for the one case dry run
  //     exists for.
  //
  // Still available as a deliberate choice: the settings checkbox, the "Dry run"
  // button next to Ask, and an explicit "dryRun": true in a needle_ask.cgi body,
  // which still overrides this. Nobody has to remember to turn it off.
  needleEnabled: false,
  needleEventsEnabled: false,
  needleDryRun: false,
  needleTopics: 'ObjectAnalytics,VMD',
  needleContext: '',
  // 10 s, not 3 s: one decision measured 6-10 s on the Q1656, so a 3 s poll
  // could never be honoured and only added wakeups.
  needlePollMs: 10000,
  needleMinConfidence: 0,
  needleQueryWebhook: '',
  needleWidgets: '',
  needleOverlayService: 5,
  needleOverlayField: 'field1',
  needleOverlayHoldSec: 3,
  needleOverlayEcho: false,
};

let resolvedDataDir: string | null = null;

/** Return true if we can create `dir` and write a probe file inside it. */
function isWritable(dir: string): boolean {
  try {
    fs.mkdirSync(dir, { recursive: true });
    const probe = path.join(dir, '.wtest');
    fs.writeFileSync(probe, 'ok');
    fs.unlinkSync(probe);
    return true;
  } catch {
    return false;
  }
}

/**
 * Pick a writable data directory. On a real ACAP the package install dir can be
 * read-only, so we test candidates in order and fall back to the OS temp dir.
 * The chosen dir is logged once so the app log shows where settings live.
 */
function dataDir(): string {
  if (resolvedDataDir) return resolvedDataDir;
  // NOTE: under CamScripter, PERSISTENT_DATA_PATH has been observed to be a
  // RELATIVE path (e.g. "./localdata/"), unlike the Native SDK's absolute path.
  // A relative path is only as reliable as the process's ambient CWD at that
  // moment, which CamScripter doesn't document or guarantee across restarts --
  // so resolve it against this app's own install dir (a fixed reference point)
  // instead of trusting process.cwd().
  const rawCandidates = [
    process.env.PERSISTENT_DATA_PATH,
    path.join(__dirname, '..', 'localdata'),
    '/usr/local/packages/needle_mcp/localdata',
    path.join(os.tmpdir(), 'needle_mcp'),
  ].filter((c): c is string => !!c);
  const candidates = rawCandidates.map((c) =>
    path.isAbsolute(c) ? c : path.resolve(__dirname, '..', c)
  );

  for (const c of candidates) {
    if (isWritable(c)) {
      resolvedDataDir = c;
      console.log(`[edgemcp] settings data dir: ${c}`);
      return c;
    } else {
      console.error(`[edgemcp] data dir not writable, skipping: ${c}`);
    }
  }
  // Last resort — return tmp even if the probe failed, so writes throw a clear error.
  resolvedDataDir = path.join(os.tmpdir(), 'needle_mcp');
  console.error(`[edgemcp] no writable data dir found; using ${resolvedDataDir}`);
  return resolvedDataDir;
}

function settingsFile(): string {
  return path.join(dataDir(), 'settings.json');
}

let cache: Settings | null = null;

export function loadSettings(): Settings {
  if (cache) return cache;
  try {
    const raw = fs.readFileSync(settingsFile(), 'utf8');
    const parsed = JSON.parse(raw);
    cache = { ...DEFAULTS, ...parsed };
  } catch {
    cache = { ...DEFAULTS };
  }
  return cache!;
}

export function saveSettings(patch: Partial<Settings>): Settings {
  const current = loadSettings();
  // Work on a copy — never mutate the caller's object.
  const p = { ...patch };
  // Never wipe an existing password with an empty string coming from the UI.
  if (p.vapixPass === '' || p.vapixPass === undefined) {
    delete p.vapixPass;
  }
  const next: Settings = { ...current, ...p };
  const file = settingsFile();
  try {
    fs.writeFileSync(file, JSON.stringify(next, null, 2), 'utf8');
  } catch (e) {
    throw new Error(`Failed to write settings to ${file}: ${(e as Error).message}`);
  }
  cache = next;
  return next;
}

/** Settings safe to expose to the UI (password masked). */
export function redactedSettings(): Omit<Settings, 'vapixPass' | 'bearerToken'> & {
  hasPassword: boolean;
  hasBearerToken: boolean;
} {
  const s = loadSettings();
  const { vapixPass, bearerToken, ...rest } = s;
  return {
    ...rest,
    hasPassword: vapixPass.length > 0,
    hasBearerToken: bearerToken.length > 0,
  };
}

export function isConfigured(): boolean {
  const s = loadSettings();
  return s.vapixUser.length > 0 && s.vapixPass.length > 0;
}
