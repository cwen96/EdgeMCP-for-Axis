// Shared ONVIF pull-point event helper.
//
// Several analytics ACAPs (AOA, LPV, VMD4, ...) only expose their live
// trigger/alarm state through the VAPIX/ONVIF event stream — there is no
// polling CGI. A stateful event topic reports its current value immediately
// when a client subscribes (no need to wait for a state change), so a
// short-lived pull-point subscription doubles as a one-shot "read current
// state" call: CreatePullPointSubscription -> PullMessages -> Unsubscribe
// (best-effort), all over the same /vapix/services SOAP endpoint already used
// by list_event_declarations.
import { vapix } from '../vapix';

const EVENTS_NS = 'http://www.onvif.org/ver10/events/wsdl';

function createPullPointBody(terminationSeconds = 30): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Body>
    <CreatePullPointSubscription xmlns="${EVENTS_NS}">
      <InitialTerminationTime>PT${terminationSeconds}S</InitialTerminationTime>
    </CreatePullPointSubscription>
  </soap:Body>
</soap:Envelope>`;
}

function pullMessagesBody(timeoutSeconds: number, messageLimit: number, soapHeader = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Header>${soapHeader}</soap:Header>
  <soap:Body>
    <PullMessages xmlns="${EVENTS_NS}">
      <Timeout>PT${timeoutSeconds}S</Timeout>
      <MessageLimit>${messageLimit}</MessageLimit>
    </PullMessages>
  </soap:Body>
</soap:Envelope>`;
}

function unsubscribeBody(soapHeader = ''): string {
  return `<?xml version="1.0" encoding="UTF-8"?>
<soap:Envelope xmlns:soap="http://www.w3.org/2003/05/soap-envelope">
  <soap:Header>${soapHeader}</soap:Header>
  <soap:Body>
    <Unsubscribe xmlns="http://docs.oasis-open.org/wsn/b-2"/>
  </soap:Body>
</soap:Envelope>`;
}

function extractTagText(xml: string, tag: string): string | undefined {
  const m = xml.match(new RegExp(`<(?:[\\w-]+:)?${tag}[^>]*>([\\s\\S]*?)<\\/(?:[\\w-]+:)?${tag}>`));
  return m ? m[1].trim() : undefined;
}

interface SubscriptionRef {
  path: string;
  /** ReferenceParameters (e.g. Axis's SubscriptionId), echoed as SOAP header blocks per WS-Addressing. */
  soapHeader: string;
}

/**
 * AXIS OS 12 answers with /onvif/services, which only accepts ONVIF users, and
 * identifies the subscription only by a SubscriptionId reference parameter.
 * /vapix/services serves the same subscription to VAPIX users, so pull there.
 */
function extractSubscriptionRef(xml: string): SubscriptionRef {
  const soapHeader = extractTagText(xml, 'ReferenceParameters') ?? '';
  const address = extractTagText(xml, 'Address');
  let path = '/vapix/services';
  if (address) {
    try {
      const u = new URL(address);
      if (u.pathname !== '/onvif/services') path = u.pathname + u.search;
    } catch {
      // keep /vapix/services
    }
  }
  return { path, soapHeader };
}

export interface NotificationBlock {
  topic: string;
  items: Record<string, string>;
  /** Message UtcTime, when the camera sends one. */
  time?: string;
  /** "Initialized" for a stateful topic's current value on subscribe, "Changed" for a live change. */
  operation?: string;
}

function parseNotifications(xml: string): NotificationBlock[] {
  const blocks = xml.match(/<(?:[\w-]+:)?NotificationMessage[\s\S]*?<\/(?:[\w-]+:)?NotificationMessage>/g) || [];
  return blocks.map((block) => {
    const topic = (extractTagText(block, 'Topic') || '').replace(/^tns\d*:/, '');
    const items: Record<string, string> = {};
    const itemRe = /<(?:[\w-]+:)?SimpleItem\b([^>]*)\/?>/g;
    let m: RegExpExecArray | null;
    while ((m = itemRe.exec(block)) !== null) {
      const attrs = m[1];
      const name = attrs.match(/Name="([^"]*)"/)?.[1];
      const value = attrs.match(/Value="([^"]*)"/)?.[1];
      if (name !== undefined) items[name] = value ?? '';
    }
    const out: NotificationBlock = { topic, items };
    const time = block.match(/UtcTime="([^"]*)"/)?.[1];
    const operation = block.match(/PropertyOperation="([^"]*)"/)?.[1];
    if (time) out.time = time;
    if (operation) out.operation = operation;
    return out;
  });
}

export class EventPullError extends Error {
  constructor(public stage: 'subscribe' | 'pull', public status: number, public bodyExcerpt: string) {
    super(`Event pull-point ${stage} failed (HTTP ${status}): ${bodyExcerpt.slice(0, 300)}`);
    this.name = 'EventPullError';
  }
}

/**
 * Open a short-lived pull-point subscription, read whatever is queued, and
 * tear it back down. Returns every notification seen — callers filter by
 * topic for the ACAP they care about (e.g. /ObjectAnalytics/i).
 */
export async function pullCurrentEvents(
  opts: { timeoutSeconds?: number; messageLimit?: number } = {},
): Promise<NotificationBlock[]> {
  const { timeoutSeconds = 3, messageLimit = 1024 } = opts;

  const subRes = await vapix({
    method: 'POST',
    path: '/vapix/services',
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body: createPullPointBody(),
  });
  if (subRes.status < 200 || subRes.status >= 300) {
    throw new EventPullError('subscribe', subRes.status, subRes.text());
  }
  const sub = extractSubscriptionRef(subRes.text());

  const pullRes = await vapix({
    method: 'POST',
    path: sub.path,
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body: pullMessagesBody(timeoutSeconds, messageLimit, sub.soapHeader),
  });

  // Best-effort teardown — a failed Unsubscribe shouldn't affect the result
  // (the subscription simply expires after its InitialTerminationTime).
  vapix({
    method: 'POST',
    path: sub.path,
    headers: { 'Content-Type': 'application/soap+xml; charset=utf-8' },
    body: unsubscribeBody(sub.soapHeader),
  }).catch(() => {});

  if (pullRes.status < 200 || pullRes.status >= 300) {
    throw new EventPullError('pull', pullRes.status, pullRes.text());
  }

  return parseNotifications(pullRes.text());
}

/**
 * Keep one subscription open for `listenSeconds` and pull repeatedly.
 * A single PullMessages returns as soon as anything is queued (usually the
 * stateful topics' initial values), so one pull would miss later changes.
 */
export async function listenForEvents(opts: {
  listenSeconds: number;
  messageLimit?: number;
}): Promise<NotificationBlock[]> {
  const { listenSeconds, messageLimit = 1024 } = opts;
  const soapHeaders = { 'Content-Type': 'application/soap+xml; charset=utf-8' };

  const subRes = await vapix({
    method: 'POST',
    path: '/vapix/services',
    headers: soapHeaders,
    body: createPullPointBody(listenSeconds + 30),
  });
  if (subRes.status < 200 || subRes.status >= 300) {
    throw new EventPullError('subscribe', subRes.status, subRes.text());
  }
  const sub = extractSubscriptionRef(subRes.text());

  const seen: NotificationBlock[] = [];
  const deadline = Date.now() + listenSeconds * 1000;
  try {
    while (seen.length < messageLimit) {
      const remaining = Math.ceil((deadline - Date.now()) / 1000);
      if (remaining <= 0) break;
      const pullRes = await vapix({
        method: 'POST',
        path: sub.path,
        headers: soapHeaders,
        body: pullMessagesBody(remaining, messageLimit - seen.length, sub.soapHeader),
        timeoutMs: (remaining + 10) * 1000,
      });
      if (pullRes.status < 200 || pullRes.status >= 300) {
        throw new EventPullError('pull', pullRes.status, pullRes.text());
      }
      seen.push(...parseNotifications(pullRes.text()));
    }
  } finally {
    vapix({ method: 'POST', path: sub.path, headers: soapHeaders, body: unsubscribeBody(sub.soapHeader) }).catch(() => {});
  }
  return seen;
}
