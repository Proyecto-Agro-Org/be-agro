// BE15-01 — explicit identity mapping: radio sender identity -> node technical key (= MQTT clientId) + the fields that node may report. NEVER hardcoded: injected configuration.
// LoRa senderId is not a Mongo _id and not a backend sourceId: the backend derives sourceId from the broker-authenticated principal (CONTRATO_BE13 §2). This registry only says which nodes THIS gateway may speak for.
import { isValidEventId } from '../../src/iot/event-id.js';

export interface NodeEntry { readonly senderId: string; readonly nodeKey: string; readonly allowedFields: readonly string[] }
export type NodeResolution = ({ status: 'known' } & NodeEntry) | { status: 'unknown' };
export interface NodeRegistry { resolve(senderId: string): NodeResolution; isAuthorized(nodeKey: string): boolean; nodeKeys(): readonly string[] }
const SECRET_KEY = /(pass(word)?|secret|token|api[-_]?key|credential)$/i, FIELD_KEY = /^[a-z][a-z0-9_]{0,63}$/;

/** Validates a registry document (secret-free: credentials live elsewhere). Throws a stable Error without echoing values. */
export function createStaticRegistry(raw: unknown): NodeRegistry {
  const bad = (m: string): never => { throw new Error('gateway registry: ' + m); };
  if (!raw || typeof raw !== 'object' || !Array.isArray((raw as { nodes?: unknown }).nodes)) return bad('nodes[] missing');
  const walk = (o: unknown, p: string): void => { if (o && typeof o === 'object') for (const [k, v] of Object.entries(o)) { if (SECRET_KEY.test(k) && typeof v === 'string' && v !== '') bad('inline secret at "' + p + k + '"'); walk(v, p + k + '.'); } };
  walk(raw, '');
  const bySender = new Map<string, NodeEntry>(), keys = new Set<string>();
  for (const n of (raw as { nodes: unknown[] }).nodes) {
    const e = n as Partial<NodeEntry>;
    if (typeof e.senderId !== 'string' || !/^[\x21-\x7e]{1,64}$/.test(e.senderId)) bad('invalid senderId');
    if (typeof e.nodeKey !== 'string' || !isValidEventId(e.nodeKey)) bad('nodeKey must be a canonical technical id');
    if (!Array.isArray(e.allowedFields) || e.allowedFields.length < 1 || e.allowedFields.some(f => typeof f !== 'string' || !FIELD_KEY.test(f))) bad('allowedFields invalid');
    if (bySender.has(e.senderId!) || keys.has(e.nodeKey!)) bad('duplicate senderId or nodeKey');
    bySender.set(e.senderId!, Object.freeze({ senderId: e.senderId!, nodeKey: e.nodeKey!, allowedFields: Object.freeze([...e.allowedFields!]) })); keys.add(e.nodeKey!);
  }
  return Object.freeze({ resolve: (s: string): NodeResolution => { const e = bySender.get(s); return e ? { status: 'known', ...e } : { status: 'unknown' }; }, isAuthorized: (k: string) => keys.has(k), nodeKeys: () => Object.freeze([...keys]) });
}
