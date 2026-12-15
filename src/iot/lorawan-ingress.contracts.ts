// BE15-02: unmounted integration ports. No provider, region, credentials or productive policy defaults.
export interface CanonicalLoRaWanUplink {
  readonly deviceIdentity: { readonly kind: 'dev-eui' | 'node-id'; readonly value: string };
  readonly receivedAt: number; // adapter observation, epoch ms; not an authoritative device clock
  readonly payloadBytes: Uint8Array; // decrypted application payload, not an RF/PHYPayload frame
  readonly frameCounter?: number;
  readonly metadata?: { readonly gatewayIds?: readonly string[]; readonly rssi?: number; readonly snr?: number;
    readonly frequencyHz?: number; readonly dataRate?: string };
}
export interface NetworkServerDelivery {
  readonly transport: 'http' | 'mqtt'; readonly channel: string; readonly receivedAt: number; readonly bytes: Uint8Array;
}
export interface NetworkServerVerifier {
  verify(delivery: NetworkServerDelivery, fingerprint: string, evidence: unknown): Promise<unknown>;
}
export interface NetworkServerEnvelopeDecoder {
  decode(bytes: Uint8Array, receivedAt: number): unknown;
}
export interface LoRaWanDeviceResolver {
  // Principal and realm come ONLY from the verifier. This is an authorized mapping, not a payload lookup.
  resolve(input: { readonly realm: string; readonly principalReference: string;
    readonly deviceIdentity: CanonicalLoRaWanUplink['deviceIdentity'] }): Promise<unknown>;
}
export interface LilygoApplicationDecoder {
  decode(bytes: Uint8Array): 'telemetry' | 'non-telemetry' | 'invalid';
}
export interface LoRaWanApplicationSink {
  submit(input: { readonly nodeKey: string; readonly receivedAt: number; readonly payloadBytes: Uint8Array }): Promise<unknown>;
}
export const LORAWAN_METRICS = ['uplinksReceived', 'decodeErrors', 'unknownDevice', 'duplicates', 'conflicts',
  'outboxAccepted', 'durableAccepted', 'processed', 'quarantined', 'reconciliationSuccess', 'reconciliationTimeout', 'rejected'] as const;
export type LoRaWanMetric = typeof LORAWAN_METRICS[number];
export interface LoRaWanMetrics { increment(metric: LoRaWanMetric): void }
export type LoRaWanIngressCode = 'INVALID_UPLINK' | 'ENVELOPE_TOO_LARGE' | 'AUTH_UNVERIFIED' | 'UNKNOWN_DEVICE'
  | 'PAYLOAD_DECODE_FAILED' | 'INGRESS_BUSY' | 'DEPENDENCY_UNAVAILABLE' | 'EVENT_CONFLICT' | 'OUTBOX_FULL' | 'APPLICATION_REJECTED';
export type LoRaWanIngressResult =
  | { readonly status: 'accepted' | 'duplicate'; readonly eventId: string; readonly stage: 'application-outbox';
    readonly backendConfirmed: false; readonly applicationAckPolicy: 'APPLICATION_ACK_POLICY_PENDING' }
  | { readonly status: 'ignored'; readonly applicationAckPolicy: 'APPLICATION_ACK_POLICY_PENDING' }
  | { readonly status: 'rejected'; readonly code: LoRaWanIngressCode };
export interface LoRaWanIngressPort {
  handleUplink(delivery: NetworkServerDelivery, authenticationEvidence: unknown): Promise<LoRaWanIngressResult>;
}
