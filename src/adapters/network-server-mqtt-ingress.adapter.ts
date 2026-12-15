import type { LoRaWanIngressPort, LoRaWanIngressResult } from '../iot/lorawan-ingress.contracts.js';

export interface NetworkServerMqttDelivery { readonly topic: string; readonly retained: boolean; readonly bytes: Uint8Array }
export interface NetworkServerMqttSubscriptionPort {
  // Real implementation MUST await the handler and define broker ACK/retry/backpressure semantics.
  // Subscriber identity does not prove who published: authenticationEvidence must come from a trusted integration.
  subscribe(topic: string, handle: (delivery: NetworkServerMqttDelivery, authenticationEvidence: unknown) => Promise<LoRaWanIngressResult>): Promise<() => Promise<void>>;
}
export function createNetworkServerMqttIngressAdapter(o: { ingress: LoRaWanIngressPort; now(): number; topic: string }) {
  if (!o.topic || o.topic.length > 1024 || /[+#\u0000]/.test(o.topic)) throw new TypeError('EXPLICIT_MQTT_TOPIC_REQUIRED');
  let active = false;
  const receive = async (d: NetworkServerMqttDelivery, evidence: unknown): Promise<LoRaWanIngressResult> => {
    try {
      if (!d || d.topic !== o.topic || d.retained !== false) return { status: 'rejected', code: 'INVALID_UPLINK' };
      return await o.ingress.handleUplink({ transport: 'mqtt', channel: d.topic, receivedAt: o.now(), bytes: d.bytes }, evidence);
    }
    catch { return { status: 'rejected', code: 'DEPENDENCY_UNAVAILABLE' }; }
  };
  return Object.freeze({ receive, async start(source: NetworkServerMqttSubscriptionPort): Promise<() => Promise<void>> {
    if (active) throw new Error('MQTT_SUBSCRIPTION_ALREADY_ACTIVE'); active = true;
    try {
      const stop = await source.subscribe(o.topic, receive);
      let stopped = false;
      return async () => { if (!stopped) { await stop(); stopped = true; active = false; } };
    } catch { active = false; throw new Error('MQTT_SUBSCRIPTION_UNAVAILABLE'); }
  } });
}
