// Central guardrails for MCP tool calls: operator-controlled access levels,
// rate limiting, and per-resource caps.
//
// Access levels (settings.accessLevel, default "operate"):
//   readonly — inspection only: status, params, snapshots, URLs, lists.
//   operate  — day-to-day control: PTZ, focus, overlays, streams, I/O, recordings.
//   full     — maintenance: reboot, factory default, set_param, control_app.
// Each level includes everything below it. Tools above the configured level
// return a clear "disabled by operator" error instead of executing.
//
// Rate limits (sliding 60s window):
//   RATE_LIMIT_TOTAL  — all tool calls combined.
//   RATE_LIMIT_WRITE  — calls to any non-readonly tool.
// PTZ preset cap: ptz_preset_save refuses when the camera already has
// MAX_PTZ_PRESETS presets (counted live via param.cgi), so an agent loop
// can't flood the camera with hundreds of presets.
import { loadSettings } from './settings';
import { vapix } from './vapix';
import { pushLog } from './logbuf';

export type AccessLevel = 'readonly' | 'operate' | 'full';

const LEVEL_RANK: Record<AccessLevel, number> = { readonly: 0, operate: 1, full: 2 };

// Classification strategy:
//   readonly — pure inspection: get/list/status/query/history/live counts.
//   operate  — live operation & runtime content: PTZ, focus, overlays, media
//              clips, tours, recordings, stream/profile control, zipstream,
//              view-area geometry, image tuning.
//   full     — persistent device/system configuration & maintenance: reboot,
//              factory default, raw params, app control, network/NTP/mDNS/
//              geolocation/regional settings, MQTT wiring, pairing, storage
//              topology, feature flags, config import, log administration.
//
// OPERATE_TOOLS / FULL_TOOLS are explicit; everything else that matches the
// read-only naming heuristic below is readonly; anything unrecognized is
// 'full' (fail-closed for future tools).

const OPERATE_TOOLS = new Set<string>([
  // imaging & optics
  'set_image_settings', 'autofocus', 'set_zoom_focus',
  // image tuning
  'daynight_set_configuration', 'light_set_active', 'light_set_intensity',
  'imagestab_set_configuration', 'imagerotation_set', 'ratecontrol_set',
  'dewarp_set_camera_orientation',
  // view areas (geometry is runtime-adjustable, not system config)
  'viewarea_set_geometry', 'viewarea_reset_geometry',
  // PTZ + tours + autotracking + orientation aid
  'ptz_move', 'ptz_relative_move', 'ptz_absolute_move', 'ptz_continuous_move',
  // Same operation as ptz_continuous_move, over the PTZ Control WS API. Without
  // this line it fell through to the fail-closed default and was refused at the
  // 'operate' level while its HTTP twin was allowed.
  'ptzws_continuous_move',
  'ptz_preset_goto', 'ptz_preset_save', 'ptz_preset_remove',
  'guardtour_create', 'guardtour_remove', 'guardtour_add_preset',
  'guardtour_remove_preset', 'guardtour_set_running',
  'recordedtour_record', 'recordedtour_stop_recording', 'recordedtour_play',
  'recordedtour_stop_playback',
  'autotracker_set_target', 'autotracker_set_state',
  'orientationaid_set_north', 'orientationaid_set_compass_state', 'orientationaid_set_tag_state',
  // I/O & recordings
  'io_set_output', 'storage_start_recording', 'storage_stop_recording',
  // audio operation & media clips
  'audio_set_enabled', 'audio_set_global_settings', 'audio_configure_source', 'audio_configure_stream',
  'audiodevice_set_settings', 'audioanalytics_set_plugins_settings',
  'audiomixer_set_plugins_settings',
  'mediaclip_play', 'mediaclip_stop', 'mediaclip_remove', 'mediaclip_rename',
  // overlays (native + CamOverlay)
  'overlay_add_text', 'overlay_add_image', 'overlay_set_text', 'overlay_set_image',
  'overlay_remove',
  'camoverlay_set_service_enabled', 'camoverlay_update_graphic_text', 'camoverlay_infoticker',
  // streams & profiles & zipstream
  'camstreamer_control_stream',
  'camswitcher_switch_playlist', 'camswitcher_queue_playlist', 'camswitcher_play_next',
  'camswitcher_clear_queue',
  'streamprofile_create', 'streamprofile_update', 'streamprofile_remove',
  'metadataproducer_set_enabled',
  'zipstream_set_strength', 'zipstream_set_gop', 'zipstream_set_fps_mode',
  'zipstream_set_min_fps', 'zipstream_set_profile',
  // misc runtime
  'objectsnapshot_set', 'log_write_message',
  'find_my_device', 'stop_find_my_device',
  'eventschedule_create', 'eventschedule_update', 'eventschedule_remove',
  'netpairing_set_nice_name',
  // GET on another ACAP's endpoint: some apps change state on GET
  'acap_http_get',
]);

const FULL_TOOLS = new Set<string>([
  // maintenance & raw config
  'reboot_camera', 'factory_default', 'set_param', 'control_app',
  'dcparam_import', 'devicemode_set_mode', 'capturemode_set_mode',
  // network / system configuration
  'featureflag_set', 'regionalsettings_set', 'mdnssd_set_configuration',
  'geolocation_set_position', 'ntp_set_client_configuration',
  // MQTT & signed video wiring
  'mqtt_configure_client', 'mqtt_activate_client', 'mqtt_deactivate_client',
  'mqtt_configure_event_publication', 'mqtt_configure_subscription',
  'signedvideo_set',
  // analytics data plumbing
  'analyticsmqtt_add_publisher', 'analyticsmqtt_remove_publisher',
  'datatransform_create', 'datatransform_update', 'datatransform_remove',
  // pairing & storage topology
  'netpairing_add', 'netpairing_remove', 'netpairing_set_capability_enabled',
  'camerapairing_add', 'camerapairing_update', 'camerapairing_remove',
  'recordinggroup_create', 'recordinggroup_delete',
  'remotestorage_add', 'remotestorage_update', 'remotestorage_remove',
  'remotestorage_set_failover',
  // log administration
  'log_set_persistent_enabled', 'log_clear_persistent',
]);

// Read-only naming heuristic: pure-inspection verbs anywhere in the tool name.
const READONLY_PATTERN =
  /(^|_)(get|list|query|status|history|discover|export|convert|capabilities|info)(_|$)|_(counts?|alerts?|tracks?|stats|profiles|scenarios|plates?|sample|schemas?|report|log|position|modes|strengths|days|occupancy|topics|spaces|url|urls)$/;

const EXTRA_READONLY = new Set<string>([
  'take_snapshot', // fetches an image; changes nothing
  'ptz_capabilities',
  'camswitcher_output_info',
  'lpv_get_plate_image',
  'p8815_get_live_occupancy',
  'queue_get_live_count',
  'peoplecounter_get_live_count',
  'demographics_get_live_and_ended_tracks',
]);

export function toolLevel(name: string): AccessLevel {
  if (FULL_TOOLS.has(name)) return 'full';
  if (OPERATE_TOOLS.has(name)) return 'operate';
  if (EXTRA_READONLY.has(name) || READONLY_PATTERN.test(name)) return 'readonly';
  return 'full'; // unknown → fail closed
}

/**
 * True when `name` was classified deliberately — by being listed in
 * FULL_TOOLS / OPERATE_TOOLS / EXTRA_READONLY, or by matching the read-only
 * naming heuristic.
 *
 * toolLevel() falls back to 'full' for anything unrecognised, which is the
 * right default (fail closed) but is silent: a new tool that nobody classified
 * is simply refused at the 'operate' level with no clue why. The test suite
 * asserts this returns true for every registered tool, so the fallback stays a
 * safety net instead of becoming the way tools get classified.
 */
export function isClassified(name: string): boolean {
  return (
    FULL_TOOLS.has(name) ||
    OPERATE_TOOLS.has(name) ||
    EXTRA_READONLY.has(name) ||
    READONLY_PATTERN.test(name)
  );
}

/**
 * Whether `name` is permitted at the operator's current access level.
 *
 * Used two ways, deliberately:
 *   - by createMcpServer(), to leave refused tools out of tools/list entirely;
 *   - by checkGuardrails(), which still re-checks at call time.
 * The first is an optimisation, the second is the security boundary. Never
 * collapse them into one: a client may hold a stale tool list.
 */
export function isToolAllowed(name: string, level?: AccessLevel): boolean {
  const allowed = level ?? loadSettings().accessLevel;
  return LEVEL_RANK[toolLevel(name)] <= LEVEL_RANK[allowed];
}

// ---- Tool annotations -------------------------------------------------------
//
// MCP clients use annotations to decide how much ceremony a call deserves —
// whether to run it without asking, or to put it in front of the human first.
// Without them every tool looks equally dangerous, so a client either prompts
// for all 269 or for none.
//
// These are derived from the SAME classification the guardrails enforce, so a
// tool can never advertise itself as read-only while being refused as a write.
// Annotations are hints, not security: the access-level check in
// checkGuardrails() is what actually stops a call.

/** Tools that can destroy state a human would miss. Only meaningful when not read-only. */
const DESTRUCTIVE_PATTERN = /(^|_)(remove|delete|clear)(_|$)|_(remove|delete)_[a-z]+$/;
const EXTRA_DESTRUCTIVE = new Set<string>([
  'reboot_camera',       // drops every stream and connection
  'factory_default',     // wipes the device
  'log_clear_persistent',
  'camswitcher_clear_queue',
  'viewarea_reset_geometry',
  'dcparam_import',      // replaces a parameter set wholesale
]);

/**
 * Setting a value twice leaves the same state, so these are safe to retry.
 * Deliberately excludes relative/continuous motion (`ptz_relative_move`,
 * `*_continuous_move`) and anything that appends — repeating those moves the
 * camera again or adds a second copy.
 */
function isIdempotent(name: string): boolean {
  if (/_(relative|continuous)_move$/.test(name)) return false;
  if (/(^|_)(add|create|push|queue|write|import)(_|$)/.test(name)) return false;
  return /(^|_)set(_|$)|_set_[a-z_]+$|_configure(_|$)/.test(name);
}

export interface ToolAnnotations {
  readOnlyHint: boolean;
  destructiveHint: boolean;
  idempotentHint: boolean;
  openWorldHint: boolean;
}

/** Annotations for `name`, derived from its access level. */
export function toolAnnotations(name: string): ToolAnnotations {
  const readOnly = toolLevel(name) === 'readonly';
  return {
    readOnlyHint: readOnly,
    // Per the MCP spec these three are only meaningful when readOnlyHint is
    // false; report them as false for read-only tools rather than omitting.
    destructiveHint:
      !readOnly && (EXTRA_DESTRUCTIVE.has(name) || DESTRUCTIVE_PATTERN.test(name)),
    idempotentHint: !readOnly && isIdempotent(name),
    // Every tool here talks to one known camera over loopback VAPIX — a closed
    // system, not the open internet.
    openWorldHint: false,
  };
}

// ---- Rate limiting ----------------------------------------------------------

const RATE_WINDOW_MS = 60_000;
const RATE_LIMIT_TOTAL = 60; // any tool calls / minute
const RATE_LIMIT_WRITE = 20; // non-readonly tool calls / minute
export const MAX_PTZ_PRESETS = 20;

/**
 * Rate-limit buckets, keyed by caller rather than shared globally.
 *
 * A single global window meant the two listeners competed for one budget: an
 * agent looping on the direct LAN port could exhaust it and the operator's own
 * client, arriving through the camera's authenticated reverse proxy, would be
 * refused for a minute with no indication why. They are different trust
 * domains and get different budgets.
 *
 * The key is the listener, plus the presenting credential where there is one,
 * so two LAN clients holding different tokens also cannot starve each other.
 * Keying per source IP would be finer still, but the serving entry hands the
 * factory a web-standard Request, which carries no peer address.
 *
 * Buckets are dropped once their window empties, so the map cannot grow
 * without bound on a long-running camera.
 */
interface Bucket {
  all: number[];
  write: number[];
}
const buckets = new Map<string, Bucket>();

function bucketFor(key: string): Bucket {
  let b = buckets.get(key);
  if (!b) {
    b = { all: [], write: [] };
    buckets.set(key, b);
  }
  return b;
}

function slide(arr: number[], now: number): void {
  while (arr.length && now - arr[0] > RATE_WINDOW_MS) arr.shift();
}

/** Drop buckets whose windows have gone empty. */
function reapBuckets(now: number): void {
  for (const [key, b] of buckets) {
    slide(b.all, now);
    slide(b.write, now);
    if (b.all.length === 0 && b.write.length === 0) buckets.delete(key);
  }
}

/**
 * Check whether `name` may run now. Returns null if allowed (and records the
 * call), or a human-readable refusal message.
 */
export async function checkGuardrails(name: string, clientKey = 'default'): Promise<string | null> {
  const level = toolLevel(name);
  const allowed = loadSettings().accessLevel;

  if (LEVEL_RANK[level] > LEVEL_RANK[allowed]) {
    pushLog('warn', `guardrail: '${name}' blocked (needs '${level}', operator allows '${allowed}')`);
    return (
      `Tool '${name}' is disabled by the camera operator. ` +
      `It requires access level '${level}' but EdgeMCP for Axis is set to '${allowed}'. ` +
      `An administrator can change this on the app's settings page.`
    );
  }

  const now = Date.now();
  reapBuckets(now);
  const { all: allCalls, write: writeCalls } = bucketFor(clientKey);
  slide(allCalls, now);
  slide(writeCalls, now);
  if (allCalls.length >= RATE_LIMIT_TOTAL) {
    pushLog('warn', `guardrail: '${name}' rate-limited for ${clientKey} (${RATE_LIMIT_TOTAL} calls/min reached)`);
    return `Rate limit reached (${RATE_LIMIT_TOTAL} tool calls per minute). Wait a moment and try again.`;
  }
  if (level !== 'readonly' && writeCalls.length >= RATE_LIMIT_WRITE) {
    pushLog('warn', `guardrail: '${name}' rate-limited for ${clientKey} (${RATE_LIMIT_WRITE} write calls/min reached)`);
    return `Write rate limit reached (${RATE_LIMIT_WRITE} state-changing calls per minute). Wait a moment and try again.`;
  }

  // Resource cap: don't let an agent flood the camera with PTZ presets.
  if (name === 'ptz_preset_save') {
    const count = await countPtzPresets();
    if (count !== null && count >= MAX_PTZ_PRESETS) {
      pushLog('warn', `guardrail: ptz_preset_save blocked (${count} presets >= cap ${MAX_PTZ_PRESETS})`);
      return (
        `PTZ preset cap reached: the camera already has ${count} presets ` +
        `(limit ${MAX_PTZ_PRESETS} via MCP). Remove unused presets first.`
      );
    }
  }

  allCalls.push(now);
  if (level !== 'readonly') writeCalls.push(now);
  return null;
}

/** Test seam: forget every rate-limit bucket. */
export function resetRateLimits(): void {
  buckets.clear();
}

/** Count configured PTZ presets via param.cgi. Fail-open (null) on any error. */
async function countPtzPresets(): Promise<number | null> {
  try {
    const res = await vapix({
      method: 'GET',
      path: '/axis-cgi/param.cgi',
      query: { action: 'list', group: 'PTZ.Preset' },
    });
    if (res.status < 200 || res.status >= 300) return null;
    const names = res.text().match(/\.P\d+\.Name=/g);
    return names ? names.length : 0;
  } catch {
    return null;
  }
}
