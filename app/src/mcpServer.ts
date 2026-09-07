// Builds the MCP server and registers all v1 tools.
//
// Every tool callback is wrapped with checkGuardrails() (guardrails.ts):
// operator access levels, rate limits, and resource caps are enforced in one
// place, before any tool body runs.
import { McpServer } from '@modelcontextprotocol/server';
import { APP_VERSION } from './version';
import { checkGuardrails, toolAnnotations, isToolAllowed } from './guardrails';
import { loadSettings } from './settings';
import { errorResult } from './tools/util';
import { registerDeviceTools } from './tools/device';
import { registerImagingTools } from './tools/imaging';
import { registerEventTools } from './tools/events';
import { registerAppTools } from './tools/apps';
import { registerSystemTools } from './tools/system';
import { registerPtzTools } from './tools/ptz';
import { registerIoTools } from './tools/io';
import { registerStorageTools } from './tools/storage';
import { registerStreamingTools } from './tools/streaming';
import { registerCamStreamerTools } from './tools/camstreamer';
import { registerCamSwitcherTools } from './tools/camswitcher';
import { registerCamOverlayTools } from './tools/camoverlay';
import { registerAoaTools } from './tools/aoa';
import { registerLpvTools } from './tools/lpv';
import { registerVmd4Tools } from './tools/vmd4';
import { registerQueueMonitorTools } from './tools/queuemonitor';
import { registerGuardAppTools } from './tools/guardApps';
import { registerLegacyAnalyticsTools } from './tools/legacyAnalytics';
import { registerDemographicsTools } from './tools/demographics';
import { registerPeopleCounterTools, registerP8815PeopleCounterTools } from './tools/peoplecounter';
import { registerOverlayTools } from './tools/overlay';
import { registerZipstreamTools } from './tools/zipstream';
import { registerViewAreaTools } from './tools/viewareas';
import { registerImageTuningTools } from './tools/imagetuning';
import { registerGuardTourTools, registerPtzAutotrackerTools, registerPtzOrientationAidTools } from './tools/ptzAdvanced';
import { registerPtzControlWsTools } from './tools/ptzControlWs';
import { registerDiagnosticsTools } from './tools/diagnostics';
import {
  registerFindMyDeviceTools,
  registerFeatureFlagTools,
  registerRegionalSettingsTools,
  registerMdnsSdTools,
  registerGeolocationTools,
  registerNtpTools,
  registerNetworkSettingsTools,
} from './tools/netops';
import { registerStreamingApiTools } from './tools/streamingApis';
import { registerAudioTools } from './tools/audio';
import {
  registerParamApiTools,
  registerDeviceModeTools,
  registerObjectSnapshotTools,
  registerCoordinateConversionTools,
  registerEventScheduleTools,
} from './tools/deviceConfig';
import { registerRecordingGroupTools, registerRemoteObjectStorageTools } from './tools/recordingPipeline';
import { registerNetworkPairingTools, registerCameraPairingTools } from './tools/pairing';
import { registerAnalyticsMqttTools, registerDataTransformationTools } from './tools/dataHub';

/**
 * One tool spec as the modules declare it. The zod schemas inside `config` are
 * built once, at first use, and then shared by every per-request server.
 */
interface ToolSpec {
  name: string;
  config: Record<string, unknown>;
  cb: (...args: unknown[]) => unknown;
}

/**
 * The tool table, built once per process.
 *
 * Streamable HTTP is stateless here — a fresh McpServer per POST /mcp, so that
 * nothing has to survive the camera's respawn lifecycle. That is about the
 * TRANSPORT, though; it never required rebuilding the tool table. Re-running all
 * 50 register*Tools calls on every request meant reconstructing 269 zod schemas
 * per POST on an ARTPEC-8, for a table that cannot change between requests.
 *
 * Collected through a stand-in that implements only registerTool — the sole
 * method the tool modules call (asserted by the test suite, so a module that
 * starts using another one fails loudly instead of silently no-op'ing).
 */
let CATALOG: ToolSpec[] | null = null;

function buildCatalog(): ToolSpec[] {
  const specs: ToolSpec[] = [];
  const collector = {
    registerTool(name: string, config: Record<string, unknown>, cb: (...a: unknown[]) => unknown) {
      specs.push({ name, config: config ?? {}, cb });
    },
  } as unknown as McpServer;

    registerDeviceTools(collector);
    registerImagingTools(collector);
    registerEventTools(collector);
    registerAppTools(collector);
    registerSystemTools(collector);
    registerPtzTools(collector);
    registerIoTools(collector);
    registerStorageTools(collector);
    registerStreamingTools(collector);
    registerCamStreamerTools(collector);
    registerCamSwitcherTools(collector);
    registerCamOverlayTools(collector);
    registerAoaTools(collector);
    registerLpvTools(collector);
    registerVmd4Tools(collector);
    registerQueueMonitorTools(collector);
    registerGuardAppTools(collector);
    registerLegacyAnalyticsTools(collector);
    registerDemographicsTools(collector);
    registerPeopleCounterTools(collector);
    registerP8815PeopleCounterTools(collector);
    registerOverlayTools(collector);
    registerZipstreamTools(collector);
    registerViewAreaTools(collector);
    registerImageTuningTools(collector);
    registerGuardTourTools(collector);
    registerPtzAutotrackerTools(collector);
    registerPtzOrientationAidTools(collector);
    registerPtzControlWsTools(collector);
    registerDiagnosticsTools(collector);
    registerFindMyDeviceTools(collector);
    registerFeatureFlagTools(collector);
    registerRegionalSettingsTools(collector);
    registerMdnsSdTools(collector);
    registerGeolocationTools(collector);
    registerNtpTools(collector);
    registerNetworkSettingsTools(collector);
    registerStreamingApiTools(collector);
    registerAudioTools(collector);
    registerParamApiTools(collector);
    registerDeviceModeTools(collector);
    registerObjectSnapshotTools(collector);
    registerCoordinateConversionTools(collector);
    registerEventScheduleTools(collector);
    registerRecordingGroupTools(collector);
    registerRemoteObjectStorageTools(collector);
    registerNetworkPairingTools(collector);
    registerCameraPairingTools(collector);
    registerAnalyticsMqttTools(collector);
    registerDataTransformationTools(collector);

  return specs;
}

/** Exposed for the test suite: the catalog without building a server. */
export function toolCatalog(): ToolSpec[] {
  if (!CATALOG) CATALOG = buildCatalog();
  return CATALOG;
}

/**
 * Build a server instance for one request.
 *
 * `clientKey` identifies the caller for rate-limiting purposes — see the bucket
 * comment in guardrails.ts. It is NOT an authorisation input: what a caller may
 * do is decided by the operator's access level, not by who is asking.
 */
export function createMcpServer(clientKey = 'default'): McpServer {
  const server = new McpServer(
    {
      name: 'edgemcp-for-axis',
      version: APP_VERSION,
    },
    {
      // P0.7. On the 2026-07-28 revision every cacheable result carries a
      // freshness hint, and the SDK's default is ttlMs: 0 — "never cache".
      // This tool list is 176 KB / ~44 000 tokens and only changes when the
      // ACAP itself is upgraded, so re-sending it every turn is the single
      // largest avoidable cost in the protocol. One hour, and 'private'
      // because the list depends on this camera's access level and must not
      // be cached by a shared intermediary and handed to another camera's
      // client. 2025-era clients are unaffected — they never see these fields.
      cacheHints: {
        'tools/list': { ttlMs: 3_600_000, cacheScope: 'private' },
      },
    },
  );

  const level = loadSettings().accessLevel;

  for (const spec of toolCatalog()) {
    // Do not advertise what this camera will refuse. At 'readonly' that is 115
    // of 269 tools; offering them costs a round trip and a confused model for
    // every one the agent tries. checkGuardrails() still re-checks below, so a
    // client holding a stale list is refused rather than obeyed.
    if (!isToolAllowed(spec.name, level)) continue;

    server.registerTool(
      spec.name,
      {
        ...spec.config,
        // Derived from the same classification the guardrails enforce, so a tool
        // cannot advertise readOnlyHint while being treated as a write. A module
        // that sets its own annotations wins.
        annotations: {
          ...toolAnnotations(spec.name),
          ...((spec.config.annotations as Record<string, unknown>) ?? {}),
        },
      } as Parameters<McpServer['registerTool']>[1],
      (async (...args: unknown[]) => {
        const refusal = await checkGuardrails(spec.name, clientKey);
        if (refusal) return errorResult(refusal);
        return spec.cb(...args);
      }) as unknown as Parameters<McpServer['registerTool']>[2],
    );
  }

  return server;
}
