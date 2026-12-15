import type { RequestHandler } from 'express';
import type { NetworkServerHttpWebhookAdapter } from '../adapters/network-server-http-webhook.adapter.js';

export function createLoRaWanWebhookController(adapter: NetworkServerHttpWebhookAdapter,
  authenticationEvidence: (request: Parameters<RequestHandler>[0]) => unknown): RequestHandler {
  return async (request, response, next) => {
    try {
      const result = await adapter.receive({ body: request.body as Uint8Array, contentType: request.get('content-type'),
        contentEncoding: request.get('content-encoding') }, authenticationEvidence(request));
      response.setHeader('Cache-Control', 'no-store'); response.status(result.status).json(result.body);
    } catch (error: unknown) { next(error); }
  };
}
