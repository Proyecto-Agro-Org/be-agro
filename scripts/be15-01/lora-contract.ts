// BE15-01 — CONTRACT A (LILYGO -> Gateway): the LoRa application message. PROPOSAL (RECOMMENDATION, needs agreement with the hardware team); transport-library independent.
// The parser knows NOTHING about Modbus registers, sensors or radios: it validates only the envelope + generic readings (field name -> finite number).
//   {"v":1,"t":"tel","s":42,"ts":1795115599000,"r":{"temperature":21.5}}     ts and b optional; no identity inside the message (the radio sender id is the identity)
// Units and magnitudes are NOT carried: the backend catalogue assigns them to the field (BE04 / trust gate). The node never sends units.
import { Buffer } from 'node:buffer';

export const LORA_CONTRACT_VERSION = 1;
/** PROPOSED ceiling (LoRa application payloads are tens to ~220 bytes depending on region/spreading factor). A parameter, not a decision. */
export const DEFAULT_MAX_LORA_BYTES = 200;
export const MAX_READINGS = 8;
/** reserved: heartbeat / status / error — handled locally by the gateway, NEVER forwarded as a measurement (BE13 only knows messageType "telemetry") */
export const NON_TELEMETRY_TYPES = ['hb', 'st', 'err'] as const;
const FIELD_KEY = /^[a-z][a-z0-9_]{0,63}$/;
const U32_MAX = 4_294_967_295;

export type LoraParseFailure = 'LORA_TOO_LARGE' | 'LORA_NOT_UTF8' | 'LORA_NOT_JSON' | 'LORA_NOT_OBJECT' | 'LORA_UNKNOWN_KEY' | 'LORA_BAD_VERSION' | 'LORA_BAD_TYPE' | 'LORA_BAD_SEQUENCE' | 'LORA_BAD_BOOT' | 'LORA_BAD_TIMESTAMP' | 'LORA_BAD_READINGS' | 'LORA_BAD_READING_KEY' | 'LORA_BAD_READING_VALUE';
export type LoraMessage =
  | { kind: 'telemetry'; v: 1; seq: number; boot: number | null; ts: number | null; readings: Readonly<Record<string, number>> }
  | { kind: 'non-telemetry'; v: 1; type: typeof NON_TELEMETRY_TYPES[number] };
export type LoraParse = { ok: true; message: LoraMessage } | { ok: false; code: LoraParseFailure };

/** What the (future, library-specific) LoRa adapter hands to the gateway core. `senderId` is the RADIO-layer identity of the node (never read from the payload). */
export interface GatewayInboundMessage { readonly senderId: string; readonly receivedAt: number; readonly raw: Uint8Array; readonly transport?: Readonly<Record<string, string | number | boolean>> }

export function parseLoraMessage(raw: Uint8Array, maxBytes = DEFAULT_MAX_LORA_BYTES): LoraParse {
  const f = (code: LoraParseFailure): LoraParse => ({ ok: false, code });
  if (raw.length > maxBytes) return f('LORA_TOO_LARGE');
  let text: string; try { text = new TextDecoder('utf-8', { fatal: true }).decode(raw); } catch { return f('LORA_NOT_UTF8'); }
  let j: unknown; try { j = JSON.parse(text); } catch { return f('LORA_NOT_JSON'); }
  if (!j || typeof j !== 'object' || Array.isArray(j)) return f('LORA_NOT_OBJECT');
  const o = j as Record<string, unknown>;
  for (const k of Object.keys(o)) if (!['v', 't', 's', 'b', 'ts', 'r'].includes(k)) return f('LORA_UNKNOWN_KEY');          // closed: no identity, tenant or unit can be smuggled in
  if (o.v !== LORA_CONTRACT_VERSION) return f('LORA_BAD_VERSION');
  if (typeof o.t === 'string' && (NON_TELEMETRY_TYPES as readonly string[]).includes(o.t)) return { ok: true, message: { kind: 'non-telemetry', v: 1, type: o.t as typeof NON_TELEMETRY_TYPES[number] } };
  if (o.t !== 'tel') return f('LORA_BAD_TYPE');
  const u32 = (x: unknown): x is number => typeof x === 'number' && Number.isInteger(x) && x >= 0 && x <= U32_MAX;
  if (!u32(o.s)) return f('LORA_BAD_SEQUENCE');
  if (o.b !== undefined && !u32(o.b)) return f('LORA_BAD_BOOT');
  if (o.ts !== undefined && !(typeof o.ts === 'number' && Number.isSafeInteger(o.ts) && o.ts >= 0)) return f('LORA_BAD_TIMESTAMP');
  if (!o.r || typeof o.r !== 'object' || Array.isArray(o.r)) return f('LORA_BAD_READINGS');
  const entries = Object.entries(o.r as Record<string, unknown>); if (entries.length < 1 || entries.length > MAX_READINGS) return f('LORA_BAD_READINGS');
  const readings: Record<string, number> = {};
  for (const [k, v] of entries) { if (!FIELD_KEY.test(k)) return f('LORA_BAD_READING_KEY'); if (typeof v !== 'number' || !Number.isFinite(v)) return f('LORA_BAD_READING_VALUE'); readings[k] = v; }
  return { ok: true, message: { kind: 'telemetry', v: 1, seq: o.s, boot: o.b === undefined ? null : (o.b as number), ts: o.ts === undefined ? null : (o.ts as number), readings: Object.freeze(readings) } };
}
export const loraBytes = (o: unknown): Uint8Array => Buffer.from(JSON.stringify(o), 'utf8');
