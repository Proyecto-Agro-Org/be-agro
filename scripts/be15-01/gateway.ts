// BE15-01 — gateway core (radio-library independent, hardware independent): inbound LoRa message -> normalizer -> per-node BE14 outbox publisher.
// It REUSES the BE14 reference publisher (outbox, state machine, retry lanes, reconciliation, conflict/quarantine/unconfirmed): nothing of that logic is duplicated here.
// Multiplexing policy (ADR_BE15_GATEWAY_IDENTITY_MULTIPLEXING): ONE publisher = ONE MQTT connection = ONE node technical key (clientId) per authorised node; the gateway never publishes as a key it is not authorised for.
import { createReferencePublisher } from '../be14-01/reference-publisher.js';
import type { GatewayInboundMessage } from './lora-contract.js';
import type { GatewayEventNormalizer, NormalizeFailure } from './normalizer.js';
import { RESERVED_PREFIX } from './normalizer.js';
import type { NodeRegistry } from './registry.js';

export type NodePublisher = ReturnType<typeof createReferencePublisher>;
export type GatewayCode = NormalizeFailure | 'SEQUENCE_REUSED_WITH_OTHER_CONTENT' | 'OUTBOX_FULL' | 'SUBMIT_REJECTED';
export interface IngestResult { status: 'accepted' | 'duplicate' | 'ignored' | 'rejected'; /** true = the gateway now owns the event (durable in the outbox) — the future application ACK to the LILYGO */ ack: boolean; code?: GatewayCode; eventId?: string; nodeKey?: string }

/** One publisher per AUTHORISED node. A node the registry does not list can never get a publisher (hence never a connection / clientId). */
export function createGatewayPublishers(o: { registry: NodeRegistry; make(nodeKey: string): NodePublisher }) {
  const cache = new Map<string, NodePublisher>();
  return {
    forNode(nodeKey: string): NodePublisher {
      if (!o.registry.isAuthorized(nodeKey)) throw new Error('NODE_NOT_AUTHORIZED');
      let p = cache.get(nodeKey); if (!p) { p = o.make(nodeKey); cache.set(nodeKey, p); } return p;
    },
    all: () => [...cache.entries()],
  };
}
export type GatewayPublishers = ReturnType<typeof createGatewayPublishers>;

const readingsOf = (bytes: Buffer): Record<string, unknown> | null => {
  try { const p = (JSON.parse(bytes.toString('utf8')) as { payload?: Record<string, unknown> }).payload ?? {}; return Object.fromEntries(Object.entries(p).filter(([k]) => !k.startsWith(RESERVED_PREFIX))); } catch { return null; }
};
const sameReadings = (a: Record<string, unknown> | null, b: Record<string, unknown>) => a !== null && JSON.stringify(Object.entries(a).sort()) === JSON.stringify(Object.entries(b).sort());
const sameDeclaredClock = (bytes: Buffer, source: 'node' | 'gateway', deviceTimestamp: number): boolean => {
  try {
    const e = JSON.parse(bytes.toString('utf8')) as { payload?: { gw_ts_source?: string }; deviceTimestamp?: number };
    return e.payload?.gw_ts_source === source && (source === 'gateway' || e.deviceTimestamp === deviceTimestamp);
  } catch { return false; }
};

export function createGateway(o: { normalizer: GatewayEventNormalizer; publishers: GatewayPublishers; log?: (line: Record<string, unknown>) => void }) {
  const stats = { received: 0, accepted: 0, duplicate: 0, ignored: 0, rejected: 0, byCode: {} as Record<string, number> };
  const reject = (code: GatewayCode, extra: Partial<IngestResult> = {}): IngestResult => { stats.rejected += 1; stats.byCode[code] = (stats.byCode[code] ?? 0) + 1; o.log?.({ event: 'gateway.rejected', code, ...(extra.nodeKey ? { nodeKey: extra.nodeKey } : {}) }); return { status: 'rejected', ack: false, code, ...extra }; };
  return {
    stats: () => structuredClone(stats),
    ingest(msg: GatewayInboundMessage): IngestResult {
      stats.received += 1;
      const n = o.normalizer.normalize(msg);
      if (n.status === 'rejected') return reject(n.code, n.nodeKey ? { nodeKey: n.nodeKey } : {});          // malformed / unknown never reach MQTT
      if (n.status === 'non-telemetry') { stats.ignored += 1; return { status: 'ignored', ack: true, nodeKey: n.nodeKey }; }
      const pub = o.publishers.forNode(n.nodeKey);
      // LoRa duplicate / replay: the SAME eventId already lives in the outbox (any state, terminal ones are retained)
      const existing = pub.get(n.eventId);
      if (existing) {
        const bytes = Buffer.from(existing.payloadB64, 'base64');
        if (sameReadings(readingsOf(bytes), Object.fromEntries(Object.entries(n.submit.payload).filter(([k]) => !k.startsWith(RESERVED_PREFIX)))) &&
          sameDeclaredClock(bytes, n.tsSource, n.submit.deviceTimestamp)) { stats.duplicate += 1; return { status: 'duplicate', ack: true, eventId: n.eventId, nodeKey: n.nodeKey }; }
        return reject('SEQUENCE_REUSED_WITH_OTHER_CONTENT', { eventId: n.eventId, nodeKey: n.nodeKey });             // never published, never replaces the stored bytes
      }
      const r = pub.submitReading(n.submit);
      if (r.result === 'ACCEPTED') { stats.accepted += 1; return { status: 'accepted', ack: true, eventId: n.eventId, nodeKey: n.nodeKey }; }
      if (r.result === 'ALREADY_PRESENT') { stats.duplicate += 1; return { status: 'duplicate', ack: true, eventId: n.eventId, nodeKey: n.nodeKey }; }
      return reject(r.result === 'REJECTED_OUTBOX_FULL' ? 'OUTBOX_FULL' : 'SUBMIT_REJECTED', { eventId: n.eventId, nodeKey: n.nodeKey });
    },
    /** drives every node outbox (publish / reconcile / retry) */
    async tick(): Promise<void> { for (const [, p] of o.publishers.all()) await p.tick(8); },
  };
}
export type Gateway = ReturnType<typeof createGateway>;
