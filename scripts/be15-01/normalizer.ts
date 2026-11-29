// BE15-01 — GatewayEventNormalizer: GatewayInboundMessage (LoRa) -> canonical BE13/BE14 event input. Pure; no radio library, no MQTT, no clock of its own (receivedAt is an input).
// Output feeds the BE14 reference outbox (`submitReading`), which serialises ONCE, hashes those exact bytes and keeps them for every retry.
import { parseLoraMessage, DEFAULT_MAX_LORA_BYTES, type GatewayInboundMessage, type LoraParseFailure } from './lora-contract.js';
import type { NodeRegistry } from './registry.js';
import { isValidEventId } from '../../src/iot/event-id.js';

export type NormalizeFailure = LoraParseFailure | 'UNKNOWN_SENDER' | 'UNKNOWN_FIELD' | 'INVALID_EVENT_ID' | 'INVALID_RECEIVED_AT';
/** Everything `submitReading` needs. `payload` = readings (+ the reserved `gw_ts_source` marker); the backend ignores keys that are not configured measurement fields. */
export interface CanonicalSubmit { payload: Record<string, number | string>; eventId: string; sentAt: number; deviceTimestamp: number; topic: string; dataOrigin: 'physical-unverified' }
export type Normalized =
  | { status: 'telemetry'; nodeKey: string; eventId: string; submit: CanonicalSubmit; gatewayReceivedAt: number; tsSource: 'node' | 'gateway' }
  | { status: 'non-telemetry'; nodeKey: string; type: string }
  | { status: 'rejected'; code: NormalizeFailure; nodeKey: string | null };

/** `gw_*` keys are reserved gateway markers: they must NEVER be configured as backend measurement fields. */
export const RESERVED_PREFIX = 'gw_';
export const TS_SOURCE_KEY = 'gw_ts_source';

export function createGatewayEventNormalizer(o: { registry: NodeRegistry; topic: string; maxLoraBytes?: number }) {
  return {
    normalize(msg: GatewayInboundMessage): Normalized {
      // 1. identity comes from the RADIO sender through the explicit registry — never from the payload
      const node = o.registry.resolve(msg.senderId);
      if (node.status !== 'known') return { status: 'rejected', code: 'UNKNOWN_SENDER', nodeKey: null };
      // 2. contract A validation (closed, bounded)
      const p = parseLoraMessage(msg.raw, o.maxLoraBytes ?? DEFAULT_MAX_LORA_BYTES);
      if (!p.ok) return { status: 'rejected', code: p.code, nodeKey: node.nodeKey };
      if (p.message.kind === 'non-telemetry') return { status: 'non-telemetry', nodeKey: node.nodeKey, type: p.message.type };
      const m = p.message;
      if (!Number.isSafeInteger(msg.receivedAt) || msg.receivedAt < 0) return { status: 'rejected', code: 'INVALID_RECEIVED_AT', nodeKey: node.nodeKey };
      // 3. every field must be one this node is allowed to report (no inference of magnitude/unit: the backend catalogue owns that)
      for (const k of Object.keys(m.readings)) if (!node.allowedFields.includes(k) || k.startsWith(RESERVED_PREFIX)) return { status: 'rejected', code: 'UNKNOWN_FIELD', nodeKey: node.nodeKey };
      // 4. stable eventId: <nodeKey>:<seq> or <nodeKey>:<boot>:<seq> (REFERENCE STRATEGY from BE14; canonical charset, never the clock)
      const eventId = m.boot === null ? `${node.nodeKey}:${m.seq}` : `${node.nodeKey}:${m.boot}:${m.seq}`;
      if (!isValidEventId(eventId)) return { status: 'rejected', code: 'INVALID_EVENT_ID', nodeKey: node.nodeKey };
      // 5. deviceTimestamp: the node's own value when it sends one (deterministic bytes); otherwise the gateway receive time, MARKED so nobody mistakes it for a device clock.
      const tsSource = m.ts === null ? 'gateway' : 'node', deviceTimestamp = m.ts ?? msg.receivedAt;
      const payload: Record<string, number | string> = {};
      for (const k of Object.keys(m.readings).sort()) payload[k] = m.readings[k]!;      // fixed key order: the same readings always serialise to the same bytes
      payload[TS_SOURCE_KEY] = tsSource;
      return { status: 'telemetry', nodeKey: node.nodeKey, eventId, gatewayReceivedAt: msg.receivedAt, tsSource,
        submit: { payload, eventId, sentAt: deviceTimestamp, deviceTimestamp, topic: o.topic, dataOrigin: 'physical-unverified' } };
    },
  };
}
export type GatewayEventNormalizer = ReturnType<typeof createGatewayEventNormalizer>;
