// TEST_ONLY example wire envelope. A real NS needs a reviewed provider decoder, not this synthetic schema.
import { z } from 'zod';
import type { NetworkServerEnvelopeDecoder } from '../../src/iot/lorawan-ingress.contracts.js';

export function createNeutralJsonUplinkDecoder(maxEnvelopeBytes: number): NetworkServerEnvelopeDecoder {
  const wire = z.object({ v: z.literal(1), deviceIdentity: z.object({ kind: z.enum(['dev-eui', 'node-id']), value: z.string() }).strict(),
    payloadBase64: z.string(), frameCounter: z.number().optional(), metadata: z.unknown().optional() }).strict();
  return { decode(bytes, receivedAt) {
    if (bytes.byteLength > maxEnvelopeBytes) throw new Error('ENVELOPE_TOO_LARGE');
    const parsed = wire.parse(JSON.parse(new TextDecoder('utf-8', { fatal: true }).decode(bytes)));
    const payloadBytes = Buffer.from(parsed.payloadBase64, 'base64');
    if (payloadBytes.toString('base64') !== parsed.payloadBase64) throw new Error('NON_CANONICAL_BASE64');
    return { deviceIdentity: parsed.deviceIdentity, receivedAt, payloadBytes,
      ...(parsed.frameCounter === undefined ? {} : { frameCounter: parsed.frameCounter }),
      ...(parsed.metadata === undefined ? {} : { metadata: parsed.metadata }) };
  } };
}
