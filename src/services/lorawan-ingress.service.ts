import { createHash } from 'node:crypto';
import { z } from 'zod';
import { isValidEventId } from '../iot/event-id.js';
import { catalogueRealmSchema } from '../auth/identity-catalogue.schemas.js';
import type { CanonicalLoRaWanUplink, LilygoApplicationDecoder, LoRaWanApplicationSink, LoRaWanDeviceResolver,
  LoRaWanIngressCode, LoRaWanIngressPort, LoRaWanIngressResult, LoRaWanMetrics, NetworkServerDelivery,
  NetworkServerEnvelopeDecoder, NetworkServerVerifier } from '../iot/lorawan-ingress.contracts.js';

const key = z.string().min(1).max(128).regex(/^[A-Za-z0-9][A-Za-z0-9:_-]*$/);
const instant = z.number().int().min(0).max(8.64e15);
const identity = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('dev-eui'), value: z.string().regex(/^[0-9a-f]{16}$/) }).strict(),
  z.object({ kind: z.literal('node-id'), value: key }).strict(),
]);
const verified = z.object({ status: z.literal('verified'), realm: catalogueRealmSchema, principalReference: key,
  fingerprint: z.string().regex(/^[a-f0-9]{64}$/) }).strict();
const resolved = z.object({ status: z.literal('mapped'), realm: catalogueRealmSchema, principalReference: key,
  deviceIdentity: identity, nodeKey: key }).strict();
const sinkResult = z.discriminatedUnion('status', [
  z.object({ status: z.enum(['accepted', 'duplicate']), eventId: z.string().refine(isValidEventId) }).strict(),
  z.object({ status: z.literal('ignored') }).strict(),
  z.object({ status: z.literal('rejected'), code: z.enum(['EVENT_CONFLICT', 'OUTBOX_FULL', 'APPLICATION_REJECTED']) }).strict(),
]);
export interface LoRaWanIngressOptions {
  readonly realm: string; readonly maxEnvelopeBytes: number; readonly maxPayloadBytes: number;
  readonly dependencyTimeoutMs: number; readonly maxInFlight: number;
  readonly verifier: NetworkServerVerifier; readonly envelopeDecoder: NetworkServerEnvelopeDecoder;
  readonly applicationDecoder: LilygoApplicationDecoder; readonly devices: LoRaWanDeviceResolver;
  readonly sink: LoRaWanApplicationSink; readonly metrics: LoRaWanMetrics;
}
// Exact bytes and transport context are bound to authentication; an NS principal is never a device principal.
export function networkServerDeliveryFingerprint(d: NetworkServerDelivery): string {
  return createHash('sha256').update(JSON.stringify([d.transport, d.channel, d.receivedAt]))
    .update('\0').update(d.bytes).digest('hex');
}
export function createLoRaWanIngress(o: LoRaWanIngressOptions): LoRaWanIngressPort {
  const config = z.object({ realm: catalogueRealmSchema, maxEnvelopeBytes: z.number().int().min(1).max(1048576),
    maxPayloadBytes: z.number().int().min(1).max(65536), dependencyTimeoutMs: z.number().int().min(1).max(60000),
    maxInFlight: z.number().int().min(1).max(1024) }).strict().parse({ realm: o.realm, maxEnvelopeBytes: o.maxEnvelopeBytes,
    maxPayloadBytes: o.maxPayloadBytes, dependencyTimeoutMs: o.dependencyTimeoutMs, maxInFlight: o.maxInFlight });
  for (const port of [o.verifier?.verify, o.envelopeDecoder?.decode, o.applicationDecoder?.decode, o.devices?.resolve, o.sink?.submit, o.metrics?.increment]) {
    if (typeof port !== 'function') throw new TypeError('LORAWAN_PORT_REQUIRED');
  }
  const canonical = z.object({ deviceIdentity: identity, receivedAt: instant,
    payloadBytes: z.instanceof(Uint8Array).refine(b => b.byteLength > 0 && b.byteLength <= config.maxPayloadBytes),
    frameCounter: z.number().int().min(0).max(4294967295).optional(), metadata: z.object({
      gatewayIds: z.array(key).max(32).optional(), rssi: z.number().finite().optional(), snr: z.number().finite().optional(),
      frequencyHz: z.number().int().positive().optional(), dataRate: z.string().min(1).max(64).optional(),
    }).strict().optional() }).strict();
  let inFlight = 0, pendingDependencies = 0;
  const metric = (name: Parameters<LoRaWanMetrics['increment']>[0]) => { try { o.metrics.increment(name); } catch { /* Metrics never acknowledge or discard an event. */ } };
  const reject = (code: LoRaWanIngressCode): LoRaWanIngressResult => { metric('rejected'); return { status: 'rejected', code }; };
  async function bounded<T>(run: () => Promise<T>): Promise<T> {
    let timer: ReturnType<typeof setTimeout> | undefined;
    pendingDependencies += 1;
    const work = Promise.resolve().then(run);
    // A timeout cannot cancel a dependency's side effects. Keep its capacity reserved until settlement.
    void work.then(() => { pendingDependencies -= 1; }, () => { pendingDependencies -= 1; });
    try { return await Promise.race([work, new Promise<never>((_r, fail) => { timer = setTimeout(() => fail(new Error('DEPENDENCY_TIMEOUT')), config.dependencyTimeoutMs); })]); }
    finally { if (timer) clearTimeout(timer); }
  }
  return Object.freeze({ async handleUplink(delivery: NetworkServerDelivery, evidence: unknown): Promise<LoRaWanIngressResult> {
    metric('uplinksReceived');
    if (inFlight >= config.maxInFlight || pendingDependencies >= config.maxInFlight) return reject('INGRESS_BUSY');
    inFlight += 1;
    try {
      const d = z.object({ transport: z.enum(['http', 'mqtt']), channel: z.string().min(1).max(1024), receivedAt: instant,
        bytes: z.instanceof(Uint8Array) }).strict().safeParse(delivery);
      if (!d.success) return reject('INVALID_UPLINK');
      if (d.data.bytes.byteLength > config.maxEnvelopeBytes) return reject('ENVELOPE_TOO_LARGE');
      const snapshot: NetworkServerDelivery = { ...d.data, bytes: Uint8Array.from(d.data.bytes) };
      const fingerprint = networkServerDeliveryFingerprint(snapshot);
      const v = verified.safeParse(await bounded(() => o.verifier.verify({ ...snapshot, bytes: Uint8Array.from(snapshot.bytes) }, fingerprint, evidence)));
      if (!v.success || v.data.realm !== config.realm || v.data.fingerprint !== fingerprint) return reject('AUTH_UNVERIFIED');
      let uplink: CanonicalLoRaWanUplink;
      try { uplink = canonical.parse(o.envelopeDecoder.decode(Uint8Array.from(snapshot.bytes), snapshot.receivedAt)); }
      catch { metric('decodeErrors'); return reject('INVALID_UPLINK'); }
      if (uplink.receivedAt !== snapshot.receivedAt) return reject('INVALID_UPLINK');
      // Preserve private bytes across dependency calls; RF metadata never enters the event sink/hash.
      const bytes = Uint8Array.from(uplink.payloadBytes);
      const decoded = o.applicationDecoder.decode(Uint8Array.from(bytes));
      if (decoded !== 'telemetry' && decoded !== 'non-telemetry') { metric('decodeErrors'); return reject('PAYLOAD_DECODE_FAILED'); }
      const request = { realm: config.realm, principalReference: v.data.principalReference, deviceIdentity: { ...uplink.deviceIdentity } };
      const mapping = resolved.safeParse(await bounded(() => o.devices.resolve(structuredClone(request))));
      if (!mapping.success || mapping.data.realm !== request.realm || mapping.data.principalReference !== request.principalReference ||
        mapping.data.deviceIdentity.kind !== request.deviceIdentity.kind || mapping.data.deviceIdentity.value !== request.deviceIdentity.value) {
        metric('unknownDevice'); return reject('UNKNOWN_DEVICE');
      }
      const result = sinkResult.safeParse(await bounded(() => o.sink.submit({ nodeKey: mapping.data.nodeKey, receivedAt: snapshot.receivedAt, payloadBytes: bytes })));
      if (!result.success) return reject('DEPENDENCY_UNAVAILABLE');
      if (result.data.status === 'rejected') { if (result.data.code === 'EVENT_CONFLICT') metric('conflicts'); return reject(result.data.code); }
      if (result.data.status === 'ignored') return { status: 'ignored', applicationAckPolicy: 'APPLICATION_ACK_POLICY_PENDING' };
      if (!result.data.eventId.startsWith(mapping.data.nodeKey + ':')) return reject('DEPENDENCY_UNAVAILABLE');
      metric(result.data.status === 'duplicate' ? 'duplicates' : 'outboxAccepted');
      return { ...result.data, stage: 'application-outbox', backendConfirmed: false, applicationAckPolicy: 'APPLICATION_ACK_POLICY_PENDING' };
    } catch { return reject('DEPENDENCY_UNAVAILABLE'); }
    finally { inFlight -= 1; }
  } });
}
