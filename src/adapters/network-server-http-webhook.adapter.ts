import type { PostLoRaWanUplinkRequest, PostLoRaWanUplinkResponse } from '../dto/lorawan-webhook.dto.js';
import type { LoRaWanIngressPort } from '../iot/lorawan-ingress.contracts.js';

export function createNetworkServerHttpWebhookAdapter(o: { ingress: LoRaWanIngressPort; now(): number; channel: string }) {
  return Object.freeze({ async receive(request: PostLoRaWanUplinkRequest, evidence: unknown): Promise<{ status: number; body: PostLoRaWanUplinkResponse }> {
    if (!/^application\/json(?:\s*;\s*charset=utf-8)?$/i.test(request.contentType ?? '') ||
      (request.contentEncoding !== undefined && request.contentEncoding !== 'identity')) {
      return { status: 415, body: { error: { code: 'UNSUPPORTED_MEDIA_TYPE', message: 'JSON UTF-8 requerido.' } } };
    }
    try {
      const r = await o.ingress.handleUplink({ transport: 'http', channel: o.channel, receivedAt: o.now(), bytes: request.body }, evidence);
      if (r.status !== 'rejected') return { status: r.status === 'accepted' ? 202 : 200, body: r };
      const status = r.code === 'AUTH_UNVERIFIED' ? 401 : r.code === 'UNKNOWN_DEVICE' ? 404 : r.code === 'EVENT_CONFLICT' ? 409 :
        r.code === 'ENVELOPE_TOO_LARGE' ? 413 : ['INGRESS_BUSY', 'OUTBOX_FULL'].includes(r.code) ? 429 : r.code === 'DEPENDENCY_UNAVAILABLE' ? 503 : 400;
      return { status, body: { error: { code: r.code, message: 'Uplink no aceptado.' } } };
    } catch { return { status: 503, body: { error: { code: 'DEPENDENCY_UNAVAILABLE', message: 'Ingreso no disponible.' } } }; }
  } });
}
export type NetworkServerHttpWebhookAdapter = ReturnType<typeof createNetworkServerHttpWebhookAdapter>;
