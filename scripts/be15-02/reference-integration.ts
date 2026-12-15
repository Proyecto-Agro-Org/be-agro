// REFERENCE_IMPLEMENTATION_ONLY. No connections, timers or side effects on import; nothing is mounted in app.ts.
import { createLoRaWanIngress, type LoRaWanIngressOptions } from '../../src/services/lorawan-ingress.service.js';
import { LORAWAN_METRICS, type CanonicalLoRaWanUplink, type LoRaWanDeviceResolver, type LoRaWanMetrics } from '../../src/iot/lorawan-ingress.contracts.js';
import { createGateway, createGatewayPublishers, type NodePublisher } from '../be15-01/gateway.js';
import { createGatewayEventNormalizer } from '../be15-01/normalizer.js';
import { createStaticRegistry } from '../be15-01/registry.js';
import { parseLoraMessage } from '../be15-01/lora-contract.js';
import type { ReconciliationClient } from '../be14-01/reference-publisher.js';

export interface TestOnlyLoRaWanBinding {
  readonly realm: string; readonly principalReference: string; readonly deviceIdentity: CanonicalLoRaWanUplink['deviceIdentity'];
  readonly nodeKey: string; readonly allowedFields: readonly string[];
}
export function createLoRaWanCounters() {
  const counters = Object.fromEntries(LORAWAN_METRICS.map(k => [k, 0])) as Record<typeof LORAWAN_METRICS[number], number>;
  return { increment(name: typeof LORAWAN_METRICS[number]) { counters[name] += 1; }, snapshot: () => ({ ...counters }) };
}
// Observes answers from the EXISTING authenticated reconciliation client. Never synthesizes confirmation.
export function instrumentLoRaWanReconciliation(client: ReconciliationClient, metrics: LoRaWanMetrics): ReconciliationClient {
  return { async query(id, hash) {
    const r = await client.query(id, hash);
    const mark = (name: typeof LORAWAN_METRICS[number]) => { try { metrics.increment(name); } catch { /* telemetry only */ } };
    if (r.kind === 'no-answer' && r.reason === 'timeout') mark('reconciliationTimeout');
    if (r.kind === 'status') {
      if (['received-durable', 'processed', 'duplicate-confirmed'].includes(r.status)) { mark('durableAccepted'); mark('reconciliationSuccess'); }
      if (r.status === 'processed') mark('processed');
      if (r.status === 'quarantined') mark('quarantined');
      if (r.status === 'conflict') mark('conflicts');
    }
    return r;
  } };
}
export function createReferenceLoRaWanIntegration(o: Omit<LoRaWanIngressOptions, 'devices' | 'applicationDecoder' | 'sink'> & {
  readonly bindings: readonly TestOnlyLoRaWanBinding[]; readonly topic: string; makePublisher(nodeKey: string): NodePublisher;
}) {
  const bindings = structuredClone(o.bindings), indexes = new Map<string, TestOnlyLoRaWanBinding>();
  const nodes = new Map<string, { senderId: string; nodeKey: string; allowedFields: readonly string[] }>();
  const identityByNode = new Map<string, string>();
  for (const b of bindings) {
    const index = JSON.stringify([b.realm, b.principalReference, b.deviceIdentity.kind, b.deviceIdentity.value]);
    if (indexes.has(index) || b.realm !== o.realm) throw new TypeError('LORAWAN_BINDING_INVALID');
    indexes.set(index, b);
    const deviceIdentity = JSON.stringify(b.deviceIdentity);
    if (identityByNode.has(b.nodeKey) && identityByNode.get(b.nodeKey) !== deviceIdentity) throw new TypeError('LORAWAN_BINDING_AMBIGUOUS');
    identityByNode.set(b.nodeKey, deviceIdentity);
    const previous = nodes.get(b.nodeKey);
    if (previous && JSON.stringify(previous.allowedFields) !== JSON.stringify(b.allowedFields)) throw new TypeError('LORAWAN_BINDING_INVALID');
    nodes.set(b.nodeKey, { senderId: b.nodeKey, nodeKey: b.nodeKey, allowedFields: b.allowedFields });
  }
  const registry = createStaticRegistry({ nodes: [...nodes.values()] });
  const devices: LoRaWanDeviceResolver = { async resolve(q) {
    const b = indexes.get(JSON.stringify([q.realm, q.principalReference, q.deviceIdentity.kind, q.deviceIdentity.value]));
    return b ? { status: 'mapped', realm: b.realm, principalReference: b.principalReference, deviceIdentity: b.deviceIdentity, nodeKey: b.nodeKey } : { status: 'unknown' };
  } };
  const publishers = createGatewayPublishers({ registry, make: o.makePublisher });
  const gateway = createGateway({ normalizer: createGatewayEventNormalizer({ registry, topic: o.topic, maxLoraBytes: o.maxPayloadBytes }), publishers });
  const ingress = createLoRaWanIngress({ ...o, devices,
    applicationDecoder: { decode(bytes) { const p = parseLoraMessage(bytes, o.maxPayloadBytes); return p.ok ? p.message.kind : 'invalid'; } },
    sink: { async submit(input) {
      // Internal routing alias after authorized identity resolution. This is NOT an unverified RF sender id.
      const r = gateway.ingest({ senderId: input.nodeKey, receivedAt: input.receivedAt, raw: input.payloadBytes });
      if (r.status === 'ignored') return { status: 'ignored' };
      if (r.status === 'rejected') return { status: 'rejected', code: r.code === 'SEQUENCE_REUSED_WITH_OTHER_CONTENT' ? 'EVENT_CONFLICT' : r.code === 'OUTBOX_FULL' ? 'OUTBOX_FULL' : 'APPLICATION_REJECTED' };
      return { status: r.status, eventId: r.eventId };
    } },
  });
  return { ingress, gateway, publishers, productionReady: false as const, scope: 'REFERENCE_IMPLEMENTATION_ONLY' as const, tick: () => gateway.tick() };
}
