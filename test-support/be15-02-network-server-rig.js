// TEST_ONLY neutral NS simulator, real BE15/BE14/BE13 functions, in-memory stores; no broker/DB/credentials.
import {readFileSync} from 'node:fs';
import {createReferenceLoRaWanIntegration,createLoRaWanCounters,instrumentLoRaWanReconciliation} from '../dist/scripts/be15-02/reference-integration.js';
import {createNeutralJsonUplinkDecoder} from '../dist/scripts/be15-02/neutral-envelope.js';
import {createReferencePublisher,createMemoryStore} from '../dist/scripts/be14-01/reference-publisher.js';
import {createNetworkServerHttpWebhookAdapter} from '../dist/src/adapters/network-server-http-webhook.adapter.js';
import {createNetworkServerMqttIngressAdapter} from '../dist/src/adapters/network-server-mqtt-ingress.adapter.js';
import {createIngestConfirmationService} from '../dist/src/services/ingest-confirmation.service.js';
import {boundarySetup,delivery,KEY,PRINCIPAL} from './be13-11a-broker.fixtures.js';
import {RECEIVED} from './be13-composition.fixtures.js';
import {policy} from './be14-01-rig.js';
export const fixture=name=>JSON.parse(readFileSync(new URL(`./lorawan-uplink-${name}.json`,import.meta.url),'utf8'));
export const wire=value=>Buffer.from(JSON.stringify(value));
export const application=(value,patch)=>({...value,payloadBase64:Buffer.from(JSON.stringify({...JSON.parse(Buffer.from(value.payloadBase64,'base64').toString()),...patch})).toString('base64')});
export async function networkServerRig(options={}){
  let now=RECEIVED;const authenticationEvidence=Object.freeze({syntheticTestOnly:true}),metrics=createLoRaWanCounters(),published=[],answers=[],stores=options.stores??new Map();
  const backend=await boundarySetup({extra:{boundaryConfig:{topicRoutes:[{prefix:'synthetic/agro/',messageType:'telemetry'}],retained:'block',fields:['soil_temperature_c'],verifierTimeoutMs:50,auditVerifiedDeliveries:true}}});
  backend.w.state.catalogue.soil_temperature_c={magnitude:'temperature',unit:'celsius'};
  // Synthetic authority attests a synthetic "physical" origin to exercise the physical-unverified branch.
  // This is a test double, never evidence that a real sensor was verified.
  backend.w.state.hardware.origin='physical';
  const evidence={
    async claims(scope,id){return [...backend.persistence.claims].flatMap(([key])=>{const[r,s,,eventId]=JSON.parse(key);return r===scope.realm&&s===scope.sourceId&&eventId===id?[{realm:r,sourceId:s,eventId,committedAt:backend.inbox.now()}]:[];});},
    async inbox(scope,id){return [...backend.inbox.rows.values()].filter(r=>r.realm===scope.realm&&r.sourceId===scope.sourceId&&JSON.parse(Buffer.from(r.rawPayload).toString()).eventId===id).map(r=>({realm:r.realm,sourceId:r.sourceId,eventId:id,persistedAt:r.rawPersistedAt,payloadSha256:r.rawPayloadSha256}));},
    async quarantine(scope,id){return [...backend.quarantine.rows.values()].filter(r=>r.realm===scope.realm&&r.sourceId===scope.sourceId&&r.eventId===id).map(r=>({realm:r.realm,sourceId:r.sourceId,eventId:r.eventId}));},
  };
  const confirmation=createIngestConfirmationService({evidence});
  const settings={realm:'test',maxEnvelopeBytes:4096,maxPayloadBytes:200,dependencyTimeoutMs:200,maxInFlight:4,
    verifier:{async verify(d,fingerprint,e){return e===authenticationEvidence?{status:'verified',realm:'test',principalReference:'ns:synthetic-a',fingerprint}:{status:'unverified'};}},
    envelopeDecoder:createNeutralJsonUplinkDecoder(4096),metrics,
    bindings:[{realm:'test',principalReference:'ns:synthetic-a',deviceIdentity:fixture('valid').deviceIdentity,nodeKey:KEY,allowedFields:['soil_temperature_c']}],
    topic:'synthetic/agro/lorawan/telemetry',makePublisher(nodeKey){
      if(!stores.has(nodeKey))stores.set(nodeKey,createMemoryStore());
      return createReferencePublisher({technicalKey:nodeKey,store:stores.get(nodeKey),policy:policy(options.policy),now:()=>now,random:()=>0.5,
        mqtt:{async publish(eventId,bytes){published.push({eventId,bytes:Buffer.from(bytes)});if(!options.noDelivery){const result=await backend.boundary.deliver({...delivery({obs:{authenticatedPrincipalReference:PRINCIPAL,mqttClientId:nodeKey,topic:'synthetic/agro/lorawan/telemetry',receivedAt:now}}),payload:bytes});answers.push(result);}return true;}},
        reconciliation:instrumentLoRaWanReconciliation({async query(id,hash){if(options.timeout)return {kind:'no-answer',reason:'timeout'};const r=await confirmation.confirm({realm:'test',sourceId:'synthetic-ingest',principalReference:PRINCIPAL},id,hash);return {kind:'status',status:r.status};}},metrics)});
    },...options.ingressOptions};
  const integration=createReferenceLoRaWanIntegration(settings);
  const http=createNetworkServerHttpWebhookAdapter({ingress:integration.ingress,now:()=>now,channel:'test-only/ns/uplinks'});
  const mqtt=createNetworkServerMqttIngressAdapter({ingress:integration.ingress,now:()=>now,topic:'synthetic/lorawan/uplink'});
  const send=(value=fixture('valid'),e=authenticationEvidence)=>mqtt.receive({topic:'synthetic/lorawan/uplink',retained:false,bytes:wire(value)},e);
  const pump=async(ms=2500)=>{const end=now+ms;while(now<end){await integration.tick();now+=100;}};
  return {integration,settings,backend,http,mqtt,metrics,published,answers,stores,send,pump,evidence:authenticationEvidence,advance:ms=>{now+=ms;},entry:id=>integration.publishers.forNode(KEY).get(id),confirmation};
}
