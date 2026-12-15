import express, { type ErrorRequestHandler, type Request } from 'express';
import type { NetworkServerHttpWebhookAdapter } from '../adapters/network-server-http-webhook.adapter.js';
import { createLoRaWanWebhookController } from '../controllers/lorawan-webhook.controller.js';

// Explicit test/review composition. Never imported by app.ts or scripts/start.ts.
export function createLoRaWanWebhookRouter(o: { adapter: NetworkServerHttpWebhookAdapter; maxEnvelopeBytes: number;
  authenticationEvidence(request: Request): unknown }) {
  if (!Number.isInteger(o.maxEnvelopeBytes) || o.maxEnvelopeBytes < 1 || o.maxEnvelopeBytes > 1048576 ||
    typeof o.authenticationEvidence !== 'function') throw new TypeError('LORAWAN_HTTP_CONFIG_REQUIRED');
  const router = express.Router();
  router.post('/uplinks', express.raw({ type: () => true, limit: o.maxEnvelopeBytes, inflate: false }),
    createLoRaWanWebhookController(o.adapter, o.authenticationEvidence));
  const errorHandler: ErrorRequestHandler = (error: unknown, _request, response, next) => {
    if (response.headersSent) { next(error); return; }
    let type: unknown = null;
    try { type = typeof error === 'object' && error !== null && 'type' in error ? error.type : null; } catch { /* no reflected diagnostics */ }
    const status = type === 'entity.too.large' ? 413 : type === 'encoding.unsupported' ? 415 : 503;
    const code = status === 413 ? 'ENVELOPE_TOO_LARGE' : status === 415 ? 'UNSUPPORTED_MEDIA_TYPE' : 'DEPENDENCY_UNAVAILABLE';
    response.setHeader('Cache-Control', 'no-store'); response.status(status).json({ error: { code, message: 'Uplink no aceptado.' } });
  };
  router.use(errorHandler); return router;
}
