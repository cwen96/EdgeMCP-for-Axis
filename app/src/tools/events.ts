// Events & analytics tools.
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/server';
import { vapix } from '../vapix';
import { guard, jsonResult, errorResult } from './util';
import { parseAppList } from './apps';
import { listenForEvents, EventPullError } from './eventPull';

const GET_EVENT_INSTANCES = `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Body>
    <GetEventInstances xmlns="http://www.axis.com/vapix/ws/event1"/>
  </soap:Body>
</soap:Envelope>`;

export function registerEventTools(server: McpServer): void {
  server.registerTool(
    'list_event_declarations',
    {
      title: 'List event declarations',
      description:
        'Return the camera event topic tree (GetEventInstances SOAP call). Includes a flattened list of topic paths for readability.',
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const res = await vapix({
          method: 'POST',
          path: '/vapix/services',
          headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
          body: GET_EVENT_INSTANCES,
        });
        const xml = res.text();
        // Flatten topic-ish element names for a quick overview without a full XML parse.
        const topics = Array.from(new Set((xml.match(/<tns\d*:[A-Za-z0-9_]+/g) || []).map((t) => t.replace(/^<tns\d*:/, ''))));
        return jsonResult({
          status: res.status,
          topicHints: topics,
          xml: xml.length > 20000 ? xml.slice(0, 20000) + '\n...[truncated]' : xml,
        });
      }),
  );

  server.registerTool(
    'get_analytics_status',
    {
      title: 'Get analytics status',
      description:
        'Report the state of analytics ACAPs (VMD, AXIS Object Analytics, etc.) from the applications list.',
      inputSchema: {},
    },
    async () =>
      guard(async () => {
        const res = await vapix({ method: 'GET', path: '/axis-cgi/applications/list.cgi' });
        const apps = parseAppList(res.text());
        const analyticsNames = /(objectanalytics|vmd|motion|fenceguard|loitering|analytics|aoa)/i;
        const analytics = apps.filter(
          (a) => analyticsNames.test(a.name) || analyticsNames.test(a.niceName || ''),
        );
        return jsonResult({ analytics, allApps: apps.map((a) => ({ name: a.name, status: a.status })) });
      }),
  );

  server.registerTool(
    'events_get_by_topic',
    {
      title: 'Listen for events by topic',
      description:
        'Listen to the camera event stream for a few seconds and return the events whose topic contains ' +
        'the given text (case-insensitive), for any app, including third-party ACAPs. Stateful topics report ' +
        'their current value first (operation "Initialized"); later changes arrive as "Changed". ' +
        'Use list_event_declarations to find topic names.',
      inputSchema: {
        topic_contains: z
          .string()
          .optional()
          .describe('Case-insensitive text the topic must contain, e.g. "aidant_actions" or "VMD". Omit for all events.'),
        listen_seconds: z.number().int().min(1).max(60).optional().describe('How long to listen. Default 5.'),
        max_events: z.number().int().min(1).max(1000).optional().describe('Stop after this many matching events. Default 200.'),
      },
    },
    async (args) =>
      guard(async () => {
        const listenSeconds = args.listen_seconds ?? 5;
        const maxEvents = args.max_events ?? 200;
        const needle = (args.topic_contains ?? '').toLowerCase();
        let all;
        try {
          all = await listenForEvents({ listenSeconds });
        } catch (e) {
          if (e instanceof EventPullError) return errorResult(e.message);
          throw e;
        }
        const matching = all.filter((n) => n.topic.toLowerCase().includes(needle));
        return jsonResult({
          listenedSeconds: listenSeconds,
          totalEventsSeen: all.length,
          matchingCount: matching.length,
          truncated: matching.length > maxEvents,
          events: matching.slice(0, maxEvents),
          // Helps when the filter matched nothing because the topic is spelled differently.
          topicsSeen: needle && matching.length === 0 ? Array.from(new Set(all.map((n) => n.topic))) : undefined,
        });
      }),
  );
}
