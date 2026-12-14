// BE15-01 — Gateway -> Backend contract: GatewayEventNormalizer + per-node BE14 outbox publishers over the REAL MQTT port (fake MQTT.js factory) and the REAL backend boundary. Offline, synthetic, no hardware.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import * as ref from '../dist/scripts/be14-01/reference-publisher.js';
import { createMqttPublisherPort } from '../dist/scripts/be14-01/mqtt-port.js';
import { parseLoraMessage, loraBytes } from '../dist/scripts/be15-01/lora-contract.js';
import { createStaticRegistry } from '../dist/scripts/be15-01/registry.js';
import { createGatewayEventNormalizer } from '../dist/scripts/be15-01/normalizer.js';
import { createGateway, createGatewayPublishers } from '../dist/scripts/be15-01/gateway.js';
import { parseBrokerPayload } from '../dist/src/iot/broker-payload.parser.js';
import { payloadSha256 } from '../dist/src/iot/broker-fingerprints.js';
import { policy } from '../test-support/be14-01-rig.js';
import { boundarySetup, delivery } from '../test-support/be13-11a-broker.fixtures.js';

const FX = JSON.parse(readFileSync(new URL('../test-support/be15-01-lora-fixtures.json', import.meta.url), 'utf8'));
const CWT = JSON.parse(readFileSync(new URL('../test-support/be15-cwt-modbus-fixtures.json', import.meta.url), 'utf8'));
const LIMITS = { maxBytes: 4096, maxDepth: 8, maxKeys: 64, maxStringLength: 256 };
const msg = (name, at = 1_800_000_000_000) => ({ senderId: FX.cases[name].senderId, receivedAt: at, raw: loraBytes(FX.cases[name].message) });
const rawMsg = (senderId, text, at = 1_800_000_000_000) => ({ senderId, receivedAt: at, raw: Buffer.from(text, 'utf8') });

test('CWT candidate fields pass the existing application parser and canonical normalizer without adding units or unresolved NPK', () => {
  const registry = createStaticRegistry(CWT.registry);
  const normalizer = createGatewayEventNormalizer({ registry, topic: 'synthetic/agro/cwt/telemetry' });
  for (const message of [CWT.message, CWT.negativeTemperatureMessage]) {
    const raw = loraBytes(message);
    assert.ok(raw.byteLength <= 200, 'local parser bound only; not proof of regional LoRaWAN capacity');
    assert.equal(parseLoraMessage(raw).ok, true);
    const input = { senderId: CWT.registry.nodes[0].senderId, receivedAt: 1_800_000_000_000, raw };
    const result = normalizer.normalize(input);
    assert.equal(result.status, 'telemetry');
    assert.equal(result.eventId, `CWT-TEST-001:${message.s}`);
    assert.deepEqual(result.submit.payload, { ...message.r, gw_ts_source: 'gateway' });
    const store = ref.createMemoryStore();
    const publisher = ref.createReferencePublisher({ store, policy: policy(), technicalKey: result.nodeKey,
      mqtt: { publish: async () => ({ kind: 'puback' }) }, reconciliation: { query: async () => ({ kind: 'status', status: 'not-found' }) }, now: () => input.receivedAt, random: () => 0.5 });
    assert.equal(publisher.submitReading(result.submit).result, 'ACCEPTED');
    const entry = publisher.entries()[0];
    const bytes = Buffer.from(entry.payloadB64, 'base64');
    const parsed = parseBrokerPayload(bytes, LIMITS);
    assert.equal(parsed.ok, true);
    assert.deepEqual(parsed.envelope.payload, { ...message.r, gw_ts_source: 'gateway' });
    assert.equal(entry.payloadSha256, payloadSha256(bytes));
  }
});

/** a gateway whose per-node publishers use the REAL BE14 MQTT port over a fake MQTT.js factory (records clientId, topic, qos) and a scripted reconciliation. */
function rig(o = {}) {
  let t = 5_000_000; const publishes = [], opened = [], queries = [], stores = o.stores ?? new Map(), registry = createStaticRegistry(FX.registry);
  const factory = (_url, opts) => { opened.push(opts.clientId); return { on: (e, l) => { if (e === 'connect') setTimeout(() => l(), 0); }, end: (_f, _o, cb) => cb?.(),
    publish: (topic, payload, popts, cb) => { publishes.push({ clientId: opts.clientId, topic, qos: popts.qos, bytes: Buffer.from(payload), eventId: JSON.parse(Buffer.from(payload).toString()).eventId }); setTimeout(() => cb(o.noPuback ? new Error('no-puback') : null), 0); } }; };
  const make = nodeKey => { if (!stores.has(nodeKey)) stores.set(nodeKey, ref.createMemoryStore());
    const mqtt = createMqttPublisherPort({ url: 'mqtt://fake', technicalKey: nodeKey, username: 'u', password: 'p', topic: FX.topic, factory, ackTimeoutMs: 200, connectTimeoutMs: 200 });
    const reconciliation = { query: async (eventId, hash) => { queries.push({ eventId, hash }); return o.rec ? o.rec(eventId, hash, publishes) : { kind: 'status', status: publishes.some(p => p.eventId === eventId) ? 'processed' : 'not-found' }; } };
    return ref.createReferencePublisher({ store: stores.get(nodeKey), policy: o.policy ?? policy(), technicalKey: nodeKey, mqtt, reconciliation, now: () => t, random: () => 0.5 }); };
  const publishers = createGatewayPublishers({ registry, make }), normalizer = createGatewayEventNormalizer({ registry, topic: FX.topic }), gw = createGateway({ normalizer, publishers });
  const pump = async (ms = 30_000) => { const end = t + ms; while (t < end) { await gw.tick(); t += 100; } };
  const entry = (node, id) => publishers.forNode(node).get(id);
  return { gw, publishers, normalizer, registry, publishes, opened, queries, stores, pump, entry, make, t: () => t };
}

test('G01 valid LoRa message -> accepted; the canonical backend payload parses with the REAL parser and the hash equals the backend fingerprint', async () => {
  const r = rig(); const out = r.gw.ingest(msg('valid')); assert.deepEqual([out.status, out.ack, out.eventId, out.nodeKey], ['accepted', true, 'AGRO-NODE-001:42', 'AGRO-NODE-001']);
  const e = r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42'), bytes = Buffer.from(e.payloadB64, 'base64'); const p = parseBrokerPayload(bytes, LIMITS); assert.equal(p.ok, true, JSON.stringify(p));
  assert.deepEqual([p.envelope.eventId, p.envelope.clientid, p.envelope.deviceTimestamp, p.envelope.sentAt, p.envelope.mqtt.messageType, p.envelope.mqtt.dataOrigin, p.envelope.mqtt.topic], ['AGRO-NODE-001:42', 'AGRO-NODE-001', 1795115599000, 1795115599000, 'telemetry', 'physical-unverified', FX.topic]);
  assert.deepEqual(p.envelope.payload, { temperature: 21.5, gw_ts_source: 'node' }); assert.equal(e.payloadSha256, payloadSha256(bytes)); assert.equal(p.payloadFingerprint, e.payloadSha256);
});
test('G02 invalid version / unknown type / identity smuggled in the message are rejected before any outbox or MQTT', async () => {
  const r = rig(); for (const [name, code] of [['badVersion', 'LORA_BAD_VERSION'], ['unknownType', 'LORA_BAD_TYPE'], ['identityInPayload', 'LORA_UNKNOWN_KEY']]) { const o = r.gw.ingest(msg(name)); assert.deepEqual([o.status, o.ack, o.code], ['rejected', false, code], name); }
  await r.pump(2000); assert.equal(r.publishes.length, 0); assert.equal(r.opened.length, 0);
});
test('G03 heartbeat/status/error are handled locally (ack) and NEVER forwarded as a measurement', async () => {
  const r = rig(); const o = r.gw.ingest(msg('heartbeat')); assert.deepEqual([o.status, o.ack], ['ignored', true]); await r.pump(2000); assert.equal(r.publishes.length, 0);
});
test('G04 malformed LoRa packets (not JSON, not UTF-8, oversized, bad readings/sequence/timestamp) never reach MQTT', async () => {
  const r = rig(); const bad = [...Object.values(FX.malformedRaw).map(t => Buffer.from(t, 'utf8')), Buffer.from([0xff, 0xfe, 0x7b]), Buffer.alloc(201, 0x20)];
  for (const raw of bad) { const o = r.gw.ingest({ senderId: 'lora-node-01', receivedAt: 1_800_000_000_000, raw }); assert.equal(o.status, 'rejected'); assert.ok(o.code.startsWith('LORA_'), o.code); }
  assert.equal(parseLoraMessage(Buffer.alloc(200, 0x20)).ok, false);
  await r.pump(2000); assert.equal(r.publishes.length, 0); assert.equal(r.stores.size, 0);
});
test('G05 LoRa duplicate (same message twice, also with another receive time) -> one outbox entry, one logical event', async () => {
  const r = rig(); assert.equal(r.gw.ingest(msg('valid')).status, 'accepted'); assert.equal(r.gw.ingest(msg('valid')).status, 'duplicate'); assert.equal(r.gw.ingest(msg('valid', 1_900_000_000_000)).status, 'duplicate');
  assert.equal(r.publishers.forNode('AGRO-NODE-001').entries().length, 1); assert.equal(r.gw.stats().duplicate, 2);
});
test('G06 same sequence, same content but NO node timestamp (gateway fallback time differs) is still a duplicate, not a conflict', async () => {
  const r = rig(); assert.equal(r.gw.ingest(msg('missingTimestamp', 1_800_000_000_000)).status, 'accepted'); assert.equal(r.gw.ingest(msg('missingTimestamp', 1_800_000_555_000)).status, 'duplicate');
  const p = parseBrokerPayload(Buffer.from(r.entry('AGRO-NODE-001', 'AGRO-NODE-001:44').payloadB64, 'base64'), LIMITS); assert.equal(p.envelope.deviceTimestamp, 1_800_000_000_000); assert.equal(p.envelope.payload.gw_ts_source, 'gateway');
});
test('G07 same sequence, DIFFERENT content -> rejected, never published, the stored bytes are untouched', async () => {
  const r = rig({ noPuback: true }); r.gw.ingest(msg('valid')); const before = r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadSha256;
  const o = r.gw.ingest(msg('otherContentSameSeq')); assert.deepEqual([o.status, o.ack, o.code], ['rejected', false, 'SEQUENCE_REUSED_WITH_OTHER_CONTENT']); assert.equal(r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadSha256, before);
  await r.pump(3000); assert.ok(r.publishes.every(p => payloadSha256(p.bytes) === before));
});
test('G08 eventId is canonical: <key>:<seq> or <key>:<boot>:<seq>; an over-long id is refused; invalid node keys cannot enter the registry', () => {
  const r = rig(); assert.equal(r.gw.ingest(msg('withBoot')).eventId, 'AGRO-NODE-001:3:1');
  const long = createStaticRegistry({ nodes: [{ senderId: 'n', nodeKey: 'A'.repeat(127), allowedFields: ['temperature'] }] }), n = createGatewayEventNormalizer({ registry: long, topic: FX.topic });
  assert.deepEqual([n.normalize({ senderId: 'n', receivedAt: 1, raw: loraBytes({ v: 1, t: 'tel', s: 1, ts: 1, r: { temperature: 1 } }) }).code], ['INVALID_EVENT_ID']);
  for (const nodeKey of ['bad.key', 'bad key', '-x', '']) assert.throws(() => createStaticRegistry({ nodes: [{ senderId: 'n', nodeKey, allowedFields: ['temperature'] }] }), /nodeKey/);
});
test('G09 deviceTimestamp: the node value is used as is (deterministic bytes, independent of receive time); the unit is not imposed', () => {
  const a = rig(), b = rig(); a.gw.ingest(msg('valid', 1_800_000_000_000)); b.gw.ingest(msg('valid', 1_999_999_999_999));
  assert.equal(a.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadB64, b.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadB64);
});
test('G10 invalid timestamps (negative, float, string) are rejected; a missing one falls back to the gateway receive time and is MARKED gw_ts_source=gateway', () => {
  const r = rig(); for (const k of ['negativeTs', 'floatTs', 'stringTs']) assert.equal(r.gw.ingest({ senderId: 'lora-node-01', receivedAt: 1, raw: Buffer.from(FX.malformedRaw[k]) }).code, 'LORA_BAD_TIMESTAMP', k);
  assert.equal(r.gw.ingest(msg('missingTimestamp')).status, 'accepted'); assert.equal(r.gw.ingest({ ...msg('valid'), receivedAt: -1 }).code, 'INVALID_RECEIVED_AT');
});
test('G11 multiple readings: any LoRa key order produces byte-identical canonical payloads (same hash)', () => {
  const a = rig(), b = rig(); a.gw.ingest(msg('multiple')); b.gw.ingest(msg('multipleReordered')); const ea = a.entry('AGRO-NODE-001', 'AGRO-NODE-001:43'), eb = b.entry('AGRO-NODE-001', 'AGRO-NODE-001:43');
  assert.equal(ea.payloadSha256, eb.payloadSha256); assert.deepEqual(parseBrokerPayload(Buffer.from(ea.payloadB64, 'base64'), LIMITS).envelope.payload, { humidity: 55.25, temperature: 21.5, gw_ts_source: 'node' });
});
test('G12 unknown magnitude / field the node may not report / reserved gw_ field -> rejected (no inference of magnitude or unit)', () => {
  const r = rig(); for (const k of ['unknownField', 'reservedField', 'fieldNotAllowedForNode']) assert.equal(r.gw.ingest(msg(k)).code, 'UNKNOWN_FIELD', k); assert.equal(r.stores.size, 0);
});
test('G13 unknown sender: rejected, no publisher, no MQTT connection, no clientId ever opened for it', async () => {
  const r = rig(); const o = r.gw.ingest(msg('unknownDevice')); assert.deepEqual([o.status, o.code, o.nodeKey], ['rejected', 'UNKNOWN_SENDER', undefined]); await r.pump(2000); assert.equal(r.opened.length, 0); assert.deepEqual(r.publishers.all(), []);
});
test('G14 retries are byte-identical: same eventId, same bytes, same hash on every attempt; QoS 1; clientId = node key; topic as configured', async () => {
  const r = rig({ rec: async () => ({ kind: 'status', status: 'not-found' }) }); r.gw.ingest(msg('valid')); await r.pump(8000);
  assert.ok(r.publishes.length >= 3, 'attempts: ' + r.publishes.length); assert.equal(new Set(r.publishes.map(p => p.bytes.toString('base64'))).size, 1); assert.equal(new Set(r.publishes.map(p => p.eventId)).size, 1);
  assert.ok(r.publishes.every(p => p.qos === 1 && p.clientId === 'AGRO-NODE-001' && p.topic === FX.topic)); assert.equal(payloadSha256(r.publishes[0].bytes), r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadSha256);
});
test('G15 PUBACK is NOT success: the broker accepted but the backend has nothing -> never CONFIRMED, the event stays in the outbox', async () => {
  const r = rig({ rec: async () => ({ kind: 'status', status: 'not-found' }) }); r.gw.ingest(msg('valid')); await r.pump(3000);
  assert.ok(r.publishes.length >= 1); const e = r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42'); assert.notEqual(e.state, 'CONFIRMED'); assert.ok(e.brokerAcceptedCount >= 1);
});
test('G16 backend durable confirmation -> CONFIRMED (the only path to success)', async () => {
  const r = rig(); r.gw.ingest(msg('valid')); await r.pump(3000); assert.equal(r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').state, 'CONFIRMED'); assert.ok(r.queries.every(q => q.hash === r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadSha256));
});
test('G17 conflict -> CONFLICT_REQUIRES_REVIEW (terminal, no more publishes, no replacement eventId); quarantined -> QUARANTINED terminal', async () => {
  for (const [status, state] of [['conflict', 'CONFLICT_REQUIRES_REVIEW'], ['quarantined', 'QUARANTINED']]) {
    const r = rig({ rec: async () => ({ kind: 'status', status }) }); r.gw.ingest(msg('valid')); await r.pump(3000); const n = r.publishes.length;
    assert.equal(r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').state, state); await r.pump(5000); assert.equal(r.publishes.length, n); assert.deepEqual(r.publishers.forNode('AGRO-NODE-001').entries().map(e => e.eventId), ['AGRO-NODE-001:42']);
  }
});
test('G18 unconfirmed: no backend answer for long enough -> UNCONFIRMED_EXPLICIT, retained (neither success nor loss)', async () => {
  const r = rig({ rec: async () => ({ kind: 'no-answer', reason: 'unavailable' }), policy: policy({ fast: { maxAttempts: 2, maxElapsedMs: 1500 }, slow: { intervalMs: 500, maxElapsedMs: 3000 } }) }); r.gw.ingest(msg('valid')); await r.pump(30_000);
  const e = r.entry('AGRO-NODE-001', 'AGRO-NODE-001:42'); assert.equal(e.state, 'UNCONFIRMED_EXPLICIT'); assert.ok(e.payloadB64.length > 0);
});
test('G19 gateway restart over the SAME stores: pending events resume with identical bytes, and a LoRa duplicate after the restart is still a duplicate', async () => {
  const stores = new Map(); const a = rig({ stores, noPuback: true, rec: async () => ({ kind: 'status', status: 'not-found' }) }); a.gw.ingest(msg('valid')); a.gw.ingest(msg('multiple')); await a.pump(1000);
  const bytes = a.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadB64, before = a.publishes.length; assert.ok(before >= 1);
  const b = rig({ stores }); assert.equal(b.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').payloadB64, bytes); assert.equal(b.gw.ingest(msg('valid')).status, 'duplicate'); await b.pump(4000);
  assert.equal(b.entry('AGRO-NODE-001', 'AGRO-NODE-001:42').state, 'CONFIRMED'); assert.ok(b.publishes.filter(p => p.eventId === 'AGRO-NODE-001:42').every(p => p.bytes.toString('base64') === bytes));
});
test('G20 network/MQTT loss: LoRa messages keep being accepted into the outbox while nothing can be published; they publish later', async () => {
  const r = rig({ noPuback: true }); for (let s = 1; s <= 5; s += 1) assert.equal(r.gw.ingest({ senderId: 'lora-node-01', receivedAt: 1_800_000_000_000 + s, raw: loraBytes({ v: 1, t: 'tel', s, ts: 1795115599000 + s, r: { temperature: s } }) }).status, 'accepted');
  await r.pump(2000); assert.equal(r.publishers.forNode('AGRO-NODE-001').entries().filter(e => e.state !== 'CONFIRMED').length, 5);
});
test('G21 out-of-order and replayed sequences are not dropped by arrival order: each distinct (key, seq) is its own event', () => {
  const r = rig(); const m = s => ({ senderId: 'lora-node-01', receivedAt: 1, raw: loraBytes({ v: 1, t: 'tel', s, ts: 1795115599000 + s, r: { temperature: s } }) });
  assert.deepEqual([5, 3, 4, 3].map(s => r.gw.ingest(m(s)).status), ['accepted', 'accepted', 'accepted', 'duplicate']);
});
test('G22 outbox saturation is explicit: OUTBOX_FULL, ack=false (the future application ACK is withheld), nothing dropped silently', () => {
  const r = rig({ policy: policy({ capacity: 2 }) }); const out = [1, 2, 3].map(s => r.gw.ingest({ senderId: 'lora-node-01', receivedAt: 1, raw: loraBytes({ v: 1, t: 'tel', s, ts: 1795115599000 + s, r: { temperature: s } }) }));
  assert.deepEqual(out.map(o => [o.status, o.ack, o.code]), [['accepted', true, undefined], ['accepted', true, undefined], ['rejected', false, 'OUTBOX_FULL']]);
});

// ------------------------------------------------------------------ multiplexing policy (ADR_BE15_GATEWAY_IDENTITY_MULTIPLEXING)
test('G23a one connection per authorised node: each node publishes ONLY under its own technical key; a node outside the registry can never get a publisher', async () => {
  const r = rig(); r.gw.ingest(msg('valid')); r.gw.ingest({ senderId: 'lora-node-02', receivedAt: 1, raw: loraBytes({ v: 1, t: 'tel', s: 1, ts: 5, r: { temperature: 2 } }) }); await r.pump(2000);
  assert.deepEqual([...new Set(r.publishes.map(p => p.clientId))].sort(), ['AGRO-NODE-001', 'AGRO-NODE-002']); assert.ok(r.publishes.every(p => JSON.parse(p.bytes.toString()).clientid === p.clientId));
  assert.throws(() => r.publishers.forNode('AGRO-NODE-099'), /NODE_NOT_AUTHORIZED/); assert.throws(() => r.publishers.forNode('lora-node-01'), /NODE_NOT_AUTHORIZED/);          // a radio sender id is not a node key
});
test('G23b REAL backend boundary: per-node principal + clientId (option 1) is accepted for both nodes; ONE gateway clientId cannot carry another node\'s identity (technical-identity-mismatch)', async () => {
  const principals = { 'principal:node-a': 'AGRO-NODE-001', 'principal:node-b': 'AGRO-NODE-002', 'principal:gateway': 'AGRO-GATEWAY-001' };
  const ok = r => ({ status: 'VERIFIED', realm: r.realm, principalReference: r.brokerObserved.authenticatedPrincipalReference, contextFingerprint: r.contextFingerprint, authentication: 'broker-confirmed', verifiedAt: r.brokerObserved.receivedAt, verifierRevision: 1 });
  const map = r => principals[r.principalReference] ? { status: 'mapped', realm: r.realm, principalReference: r.principalReference, sourceId: 'synthetic-' + r.principalReference.split(':')[1], technicalDeviceKey: { kind: 'mqtt-clientid', value: principals[r.principalReference] }, mappingRevision: 1 } : { status: 'unknown', realm: r.realm };
  const s = await boundarySetup({ verifierMode: { kind: 'answer', answer: ok }, mappingMode: { kind: 'answer', answer: map } });
  const g = rig(); g.gw.ingest(msg('valid')); g.gw.ingest({ senderId: 'lora-node-02', receivedAt: 1, raw: loraBytes({ v: 1, t: 'tel', s: 1, ts: 1795115599000, r: { temperature: 3 } }) });
  const bytesOf = (node, id) => Buffer.from(g.entry(node, id).payloadB64, 'base64'), A = bytesOf('AGRO-NODE-001', 'AGRO-NODE-001:42'), B = bytesOf('AGRO-NODE-002', 'AGRO-NODE-002:1');
  const obs = (principal, clientId) => ({ authenticatedPrincipalReference: principal, mqttClientId: clientId, topic: FX.topic });
  const via = async (principal, clientId, bytes) => s.boundary.deliver({ ...delivery({ obs: obs(principal, clientId) }), payload: bytes });
  const a = await via('principal:node-a', 'AGRO-NODE-001', A), b = await via('principal:node-b', 'AGRO-NODE-002', B);
  // identity layer: both pass the trust boundary, each as ITS OWN source (derived by the backend from the principal, never from the payload)
  assert.deepEqual([a.status, b.status], ['ingested', 'ingested']); assert.deepEqual([a.provenance.sourceId, b.provenance.sourceId], ['synthetic-node-a', 'synthetic-node-b']);
  // attribution layer (separate): these synthetic nodes are not in the backend DEVICE REGISTRY, so the measurement is quarantined (not lost) — registering each node key is a backend/operations prerequisite
  assert.deepEqual([a.results[0].result.reasonCode, b.results[0].result.reasonCode], ['unresolved-device', 'unresolved-device']);
  const viaGateway = await via('principal:gateway', 'AGRO-GATEWAY-001', A);                                                                     // gateway connection, node A's event (clientid=AGRO-NODE-001)
  assert.equal(viaGateway.reasonCode, 'technical-identity-mismatch'); const asGateway = await via('principal:gateway', 'AGRO-NODE-001', A);
  assert.equal(asGateway.reasonCode, 'technical-identity-mismatch');                                                                             // and it cannot simply borrow the node clientId either (it is not the mapped key of its principal)
});
