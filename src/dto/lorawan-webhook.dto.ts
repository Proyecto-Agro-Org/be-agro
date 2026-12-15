import type { LoRaWanIngressResult } from '../iot/lorawan-ingress.contracts.js';

// Isolated factory only: route-relative POST /uplinks; no public mount approved.
export interface PostLoRaWanUplinkRequest {
  readonly body: Uint8Array; readonly contentType: string | undefined; readonly contentEncoding: string | undefined;
}
export type PostLoRaWanUplinkResponse = LoRaWanIngressResult | { readonly error: { readonly code: string; readonly message: string } };
