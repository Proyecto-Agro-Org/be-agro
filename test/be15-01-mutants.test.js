// BE15-01 — mutation check of the gateway: each seeded defect must be DETECTED by its probe (a probe that still passes = a surviving mutant). Control = the unmutated module behaves correctly under the same probe.
import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, rmSync } from 'node:fs';

const url = p => new URL('../' + p, import.meta.url);
const load = async (file, patch, id) => {
  if (!patch) return import(url(file).href);
  const text = readFileSync(url(file), 'utf8'); assert.equal(text.split(patch[0]).length - 1, 1, 'mutation anchor must match exactly once: ' + patch[0].slice(0, 80));
  const copy = file.replace(/\.js$/, `.mut-${id}.js`); writeFileSync(url(copy), text.replace(patch[0], patch[1]));
  try { return await import(url(copy).href); } finally { rmSync(url(copy), { force: true }); }
};
const D = 'dist/scripts/';
const REF = D + 'be14-01/reference-publisher.js', NORM = D + 'be15-01/normalizer.js', REG = D + 'be15-01/registry.js', LORA = D + 'be15-01/lora-contract.js', GW = D + 'be15-01/gateway.js';
const FX = JSON.parse(readFileSync(url('test-support/be15-01-lora-fixtures.json'), 'utf8'));
const lora = o => Buffer.from(JSON.stringify(o), 'utf8');
const POLICY = { mode: 'TEST_ONLY', capacity: 100, fast: { initialDelayMs: 100, backoffFactor: 2, maxDelayMs: 1000, jitterRatio: 0, maxAttempts: 3, maxElapsedMs: 20_000 }, slow: { intervalMs: 5000, confirmWaitMs: 50, maxElapsedMs: 40_000 } };

/** builds a gateway from (possibly mutated) modules; scripted mqtt/reconciliation; returns helpers */
async function build(m = {}) {
  const ref = m.ref ?? await load(REF), reg = m.reg ?? await load(REG), norm = m.norm ?? await load(NORM), gwm = m.gw ?? await load(GW);
  let t = 5_000_000; const publishes = [], stores = new Map(), registry = reg.createStaticRegistry(FX.registry);
  const make = nodeKey => { stores.set(nodeKey, ref.createMemoryStore());
    const mqtt = { publish: async (eventId, bytes) => { publishes.push({ nodeKey, eventId, bytes: Buffer.from(bytes) }); return true; } };
    const reconciliation = { query: async () => ({ kind: 'status', status: m.status ?? 'not-found' }) };
    return ref.createReferencePublisher({ store: stores.get(nodeKey), policy: POLICY, technicalKey: nodeKey, mqtt, reconciliation, now: () => t, random: () => 0.5 }); };
  const publishers = gwm.createGatewayPublishers({ registry, make }), gw = gwm.createGateway({ normalizer: norm.createGatewayEventNormalizer({ registry, topic: FX.topic }), publishers });
  const pump = async (ms = 8000) => { const end = t + ms; while (t < end) { await gw.tick(); t += 100; } };
  return { gw, publishers, publishes, pump };
}
const msg = (senderId, at, o) => ({ senderId, receivedAt: at, raw: lora(o ?? FX.cases.valid.message) });

/** each probe returns true when the (possibly mutated) module BEHAVES CORRECTLY */
const MUTANTS = [
  { id: 'M1', what: 'a LoRa duplicate creates a NEW eventId', file: NORM, patch: ["m.boot === null ? `${node.nodeKey}:${m.seq}`", "m.boot === null ? `${node.nodeKey}:${m.seq}x${msg.receivedAt}`"],
    probe: async mod => { const b = await build({ norm: mod }); b.gw.ingest(msg('lora-node-01', 1_800_000_000_000)); b.gw.ingest(msg('lora-node-01', 1_800_000_999_000)); return b.publishers.forNode('AGRO-NODE-001').entries().length === 1 && b.publishers.forNode('AGRO-NODE-001').entries()[0].eventId === 'AGRO-NODE-001:42'; } },
  { id: 'M2', what: 'PUBACK confirms the event', file: REF, patch: ["move(e, 'publish-ok');", "move(e, 'publish-ok'); e.state = 'CONFIRMED';"],
    probe: async mod => { const b = await build({ ref: mod }); b.gw.ingest(msg('lora-node-01', 1_800_000_000_000)); await b.pump(3000); return b.publishes.length >= 1 && b.publishers.forNode('AGRO-NODE-001').get('AGRO-NODE-001:42').state !== 'CONFIRMED'; } },
  { id: 'M3', what: 'an unknown LoRa sender is accepted', file: REG, patch: [": { status: 'unknown' }; }", ": { status: 'known', senderId: s, nodeKey: 'AGRO-INTRUDER', allowedFields: ['temperature'] }; }"],
    probe: async mod => { const b = await build({ reg: mod }); try { const o = b.gw.ingest(msg('lora-node-99', 1_800_000_000_000)); return o.status === 'rejected' && o.code === 'UNKNOWN_SENDER' && b.publishers.all().length === 0; } catch { return false; } } },
  { id: 'M4', what: 'the payload changes on a retry', file: REF, patch: ["o.mqtt.publish(e.eventId, Buffer.from(e.payloadB64, 'base64'))", "o.mqtt.publish(e.eventId, e.publishAttempts > 0 ? Buffer.concat([Buffer.from(e.payloadB64, 'base64'), Buffer.from(' ')]) : Buffer.from(e.payloadB64, 'base64'))"],
    probe: async mod => { const b = await build({ ref: mod }); b.gw.ingest(msg('lora-node-01', 1_800_000_000_000)); await b.pump(8000); return b.publishes.length >= 2 && new Set(b.publishes.map(p => p.bytes.toString('base64'))).size === 1; } },
  { id: 'M5', what: 'a malformed LoRa packet (bad version) passes the parser and would reach MQTT', file: LORA, patch: ['o.v !== LORA_CONTRACT_VERSION', 'false && o.v !== LORA_CONTRACT_VERSION'],
    probe: async mod => mod.parseLoraMessage(lora(FX.cases.badVersion.message)).ok === false },
  { id: 'M6', what: 'the gateway publishes as an UNAUTHORIZED node key', file: GW, patch: ['if (!o.registry.isAuthorized(nodeKey))', 'if (false)'],
    probe: async mod => { const b = await build({ gw: mod }); try { b.publishers.forNode('AGRO-NODE-099'); return false; } catch (e) { return /NODE_NOT_AUTHORIZED/.test(e.message) && b.publishers.all().length === 0; } } },
];
for (const m of MUTANTS) {
  test(`KMUT0 control — ${m.id}: the unmutated module behaves correctly under the same probe`, async () => { assert.equal(await m.probe(await load(m.file, null, 'c')), true); });
  test(`${m.id} is DETECTED — ${m.what}`, async () => { const mod = await load(m.file, m.patch, m.id); assert.equal(await m.probe(mod), false, `${m.id} survived: the probe still passes on the mutated module`); });
}
