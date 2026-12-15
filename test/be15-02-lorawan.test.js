import test from 'node:test';import assert from 'node:assert/strict';import express from 'express';import {once} from 'node:events';
import {createLoRaWanIngress,networkServerDeliveryFingerprint} from '../dist/src/services/lorawan-ingress.service.js';
import {createLoRaWanWebhookRouter} from '../dist/src/routes/lorawan-webhook.routes.js';
import {createApp} from '../dist/src/app.js';
import {instrumentLoRaWanReconciliation,createLoRaWanCounters} from '../dist/scripts/be15-02/reference-integration.js';
import {networkServerRig,fixture,wire,application} from '../test-support/be15-02-network-server-rig.js';

test('LW01 valid neutral uplink reuses LILYGO/BE15/BE14, never promises backend confirmation on admission',async()=>{
 const r=await networkServerRig();const out=await r.send();assert.equal(out.status,'accepted');assert.equal(out.backendConfirmed,false);assert.equal(out.applicationAckPolicy,'APPLICATION_ACK_POLICY_PENDING');assert.equal(out.eventId,'synthetic-device-001:15');
 const stored=r.entry(out.eventId);const body=JSON.parse(Buffer.from(stored.payloadB64,'base64'));assert.deepEqual(body.payload,{soil_temperature_c:21.7,gw_ts_source:'gateway'});assert.equal(body.eventId,out.eventId);assert.equal(r.metrics.snapshot().durableAccepted,0);assert.equal(r.published.length,0);
});
test('LW02 retries and multi-gateway metadata changes preserve the SAME event and exact outbox bytes/hash',async()=>{
 const r=await networkServerRig();const a=await r.send();const before=r.entry(a.eventId);r.advance(30000);
 for(const name of ['duplicate','multigateway']){const b=await r.send(fixture(name));assert.equal(b.status,'duplicate');assert.equal(b.eventId,a.eventId);assert.equal(r.entry(a.eventId).payloadB64,before.payloadB64);assert.equal(r.entry(a.eventId).payloadSha256,before.payloadSha256);}
 assert.equal(r.integration.publishers.forNode('synthetic-device-001').entries().length,1);assert.equal(r.metrics.snapshot().duplicates,2);
});
test('LW03 same seq with changed readings is an explicit conflict; original bytes survive',async()=>{
 const r=await networkServerRig();const a=await r.send();const before=r.entry(a.eventId).payloadB64;const b=await r.send(fixture('conflict'));assert.deepEqual(b,{status:'rejected',code:'EVENT_CONFLICT'});assert.equal(r.entry(a.eventId).payloadB64,before);assert.equal(r.metrics.snapshot().conflicts,1);
});
test('LW04 unknown device or unauthorized NS cannot create an outbox or leak identity',async()=>{
 const r=await networkServerRig();assert.deepEqual(await r.send(fixture('unknown-device')),{status:'rejected',code:'UNKNOWN_DEVICE'});assert.deepEqual(await r.send(fixture('valid'),{}),{status:'rejected',code:'AUTH_UNVERIFIED'});assert.equal(r.integration.publishers.all().length,0);
});
test('LW05 malformed payload, missing identity, bad base64 and secret/tenant fields fail closed',async()=>{
 const r=await networkServerRig();const valid=fixture('valid');
 for(const v of [{...valid,deviceIdentity:undefined},{...valid,payloadBase64:'!'}, {...valid,payloadBase64:Buffer.from('bad JSON').toString('base64')}, {...valid,sourceId:'foreign'}, {...valid,metadata:{AppKey:'DO_NOT_ACCEPT'}}])assert.equal((await r.send(v)).status,'rejected');
 for(const patch of [{v:2},{r:{}},{r:{soil_temperature_c:'21.7'}},{clientid:'foreign'}])assert.equal((await r.send(application(valid,patch))).code,'PAYLOAD_DECODE_FAILED');assert.equal(r.integration.publishers.all().length,0);
});
test('LW06 application sequence and boot drive eventId; out-of-order/reset/wrap FCnt never drives event identity',async()=>{
 const r=await networkServerRig();const v=fixture('valid');
 for(const [s,frameCounter]of [[15,4294967295],[16,0],[17,2]]){const out=await r.send({...application(v,{s}),frameCounter});assert.equal(out.eventId,`synthetic-device-001:${s}`);assert.equal(out.status,'accepted');}
 assert.equal((await r.send({...application(v,{s:15}),frameCounter:1})).status,'duplicate');assert.equal((await r.send(application(v,{s:1,b:3}))).eventId,'synthetic-device-001:3:1');assert.equal((await r.send({...v,frameCounter:-1})).status,'rejected');
});
test('LW07 one pipeline reaches the REAL boundary/inbox/process and REAL reconciliation service with synthetic stores',async()=>{
 const r=await networkServerRig();const a=await r.send();await r.pump();assert.ok(r.answers.length>=1);assert.equal(r.answers[0].status,'ingested');assert.equal(r.backend.persistence.measurements.size,1);assert.ok(r.backend.inbox.rows.size>=1);assert.equal(r.entry(a.eventId).state,'CONFIRMED');assert.ok(r.metrics.snapshot().reconciliationSuccess>=1);assert.ok(r.metrics.snapshot().processed>=1);
 assert.equal((await r.send(fixture('multigateway'))).status,'duplicate');await r.pump();assert.equal(r.backend.persistence.measurements.size,1);
});
test('LW08 PUBACK without delivery is unconfirmed; retry uses exact bytes and timeout is observable',async()=>{
 const r=await networkServerRig({noDelivery:true,timeout:true});const a=await r.send();const initial=r.entry(a.eventId);await r.pump();assert.notEqual(r.entry(a.eventId).state,'CONFIRMED');assert.ok(r.published.length>1);assert.ok(r.published.every(p=>p.bytes.toString('base64')===initial.payloadB64));assert.equal(r.metrics.snapshot().durableAccepted,0);assert.ok(r.metrics.snapshot().reconciliationTimeout>0);
});
test('LW09 memory-store restart keeps pending bytes and dedup even when RF observations change',async()=>{
 const stores=new Map();const a=await networkServerRig({stores,noDelivery:true});const out=await a.send();const before=a.entry(out.eventId).payloadB64;const b=await networkServerRig({stores});assert.equal((await b.send(fixture('multigateway'))).status,'duplicate');assert.equal(b.entry(out.eventId).payloadB64,before);await b.pump();assert.equal(b.entry(out.eventId).state,'CONFIRMED');
});
test('LW10 MQTT subscription is explicit, rejects retained/wrong topic and has a stop lifecycle',async()=>{
 const r=await networkServerRig();let handler,stops=0;const stop=await r.mqtt.start({async subscribe(topic,fn){assert.equal(topic,'synthetic/lorawan/uplink');handler=fn;return async()=>{stops++;};}});await assert.rejects(r.mqtt.start({}),/ALREADY_ACTIVE/);
 const d={topic:'synthetic/lorawan/uplink',retained:false,bytes:wire(fixture('valid'))};assert.equal((await handler({...d,retained:true},r.evidence)).status,'rejected');assert.equal((await handler({...d,topic:'wrong'},r.evidence)).status,'rejected');assert.equal((await handler(d,r.evidence)).status,'accepted');await stop();await stop();assert.equal(stops,1);
});
test('LW11 isolated HTTP webhook exercises validation, mapping, conflict and target error shape over real HTTP',async()=>{
 const r=await networkServerRig();const app=express();app.use('/test-only/ns',createLoRaWanWebhookRouter({adapter:r.http,maxEnvelopeBytes:4096,authenticationEvidence:req=>req.get('x-test-ns')==='synthetic'?r.evidence:null}));const server=app.listen(0,'127.0.0.1');await once(server,'listening');
 try{const root=`http://127.0.0.1:${server.address().port}/test-only/ns/uplinks`;const post=(v,headers={})=>fetch(root,{method:'POST',headers:{'Content-Type':'application/json','x-test-ns':'synthetic',...headers},body:wire(v)});
 let res=await post(fixture('valid'));assert.equal(res.status,202);assert.equal((await res.json()).backendConfirmed,false);res=await post(fixture('duplicate'));assert.equal(res.status,200);await res.json();res=await post(fixture('conflict'));assert.equal(res.status,409);assert.equal((await res.json()).error.code,'EVENT_CONFLICT');res=await post(fixture('valid'),{'x-test-ns':'bad'});assert.equal(res.status,401);await res.json();res=await post(fixture('unknown-device'));assert.equal(res.status,404);await res.json();res=await post(fixture('valid'),{'Content-Type':'text/plain'});assert.equal(res.status,415);await res.json();res=await post({payload:'x'.repeat(5000)});assert.equal(res.status,413);assert.equal((await res.json()).error.code,'ENVELOPE_TOO_LARGE');
 }finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
});
test('LW12 public app remains unmounted and raw verified=true cannot enable NS ingress',async()=>{
 const server=createApp().listen(0,'127.0.0.1');await once(server,'listening');try{const res=await fetch(`http://127.0.0.1:${server.address().port}/uplinks`,{method:'POST'});assert.equal(res.status,404);await res.text();}finally{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));}
 const r=await networkServerRig();assert.equal((await r.send({...fixture('valid'),verified:true})).status,'rejected');
});
test('LW13 auth fingerprint and mapping outputs are revalidated; foreign principal/realm/device are rejected',async()=>{
 for(const change of [{realm:'foreign'},{fingerprint:'0'.repeat(64)}]){const r=await networkServerRig({ingressOptions:{verifier:{async verify(d,f){return {status:'verified',realm:'test',principalReference:'ns:synthetic-a',fingerprint:f,...change};}}}});assert.equal((await r.send()).code,'AUTH_UNVERIFIED');}
 const r=await networkServerRig();const ingress=createLoRaWanIngress({...r.settings,applicationDecoder:{decode:()=> 'telemetry'},sink:{submit:async()=>({status:'accepted',eventId:'synthetic-device-001:15'})},devices:{async resolve(q){return {status:'mapped',...q,principalReference:'foreign',nodeKey:'synthetic-device-001'};}}});assert.equal((await ingress.handleUplink({transport:'mqtt',channel:'test',receivedAt:1,bytes:wire(fixture('valid'))},r.evidence)).code,'UNKNOWN_DEVICE');
});
test('LW14 dependency timeout is bounded and retains capacity until a hung operation settles',async()=>{
 const r=await networkServerRig({ingressOptions:{dependencyTimeoutMs:10,maxInFlight:1,verifier:{verify:()=>new Promise(()=>{})}}});const a=await r.send();assert.equal(a.code,'DEPENDENCY_UNAVAILABLE');assert.equal((await r.send()).code,'INGRESS_BUSY');assert.equal(r.integration.publishers.all().length,0);
});
test('LW15 reconciliation instrumentation separates durable receipt, processed, quarantine and timeout',async()=>{
 const m=createLoRaWanCounters();for(const status of ['received-durable','processed','quarantined','pending']){const c=instrumentLoRaWanReconciliation({query:async()=>({kind:'status',status})},m);assert.equal((await c.query('id','hash')).status,status);}assert.equal(m.snapshot().durableAccepted,2);assert.equal(m.snapshot().processed,1);assert.equal(m.snapshot().quarantined,1);assert.equal(m.snapshot().reconciliationSuccess,2);
});
test('LW16 delivery fingerprint includes exact bytes/channel/transport, never RF-level dedup',()=>{
 const d={transport:'http',channel:'test',receivedAt:1,bytes:wire(fixture('valid'))};const h=networkServerDeliveryFingerprint(d);assert.notEqual(h,networkServerDeliveryFingerprint({...d,transport:'mqtt'}));assert.notEqual(h,networkServerDeliveryFingerprint({...d,channel:'other'}));
});
test('LW17 a changed device timestamp with the same seq is a conflict; observation time remains excluded',async()=>{
 const r=await networkServerRig();const v=fixture('valid');const first=await r.send(application(v,{ts:1795115600000}));const bytes=r.entry(first.eventId).payloadB64;
 r.advance(1000);assert.equal((await r.send(application(fixture('multigateway'),{ts:1795115600000}))).status,'duplicate');
 assert.deepEqual(await r.send(application(v,{ts:1795115600001})),{status:'rejected',code:'EVENT_CONFLICT'});assert.equal(r.entry(first.eventId).payloadB64,bytes);
});
test('LW18 resolver and sink failures return safe errors; logging ports cannot block or invent acceptance',async()=>{
 const r=await networkServerRig({ingressOptions:{metrics:{increment(){throw new Error('do not expose this diagnostic');}}}});assert.equal((await r.send()).status,'accepted');
 const bad=await networkServerRig({ingressOptions:{verifier:{async verify(){throw new Error('AppKey should never be logged');}}}});assert.deepEqual(await bad.send(),{status:'rejected',code:'DEPENDENCY_UNAVAILABLE'});
});
test('LW19 saturating the inherited outbox refuses new events and does not pretend durable acceptance',async()=>{
 const r=await networkServerRig({policy:{capacity:1}});assert.equal((await r.send()).status,'accepted');assert.deepEqual(await r.send(application(fixture('valid'),{s:16})),{status:'rejected',code:'OUTBOX_FULL'});assert.equal(r.metrics.snapshot().durableAccepted,0);
});
test('LW20 HTTP and MQTT converge on one event without putting transport or metadata into the published bytes',async()=>{
 const r=await networkServerRig();const a=await r.http.receive({body:wire(fixture('valid')),contentType:'application/json',contentEncoding:undefined},r.evidence);assert.equal(a.status,202);const before=r.entry(a.body.eventId).payloadB64;r.advance(1000);const b=await r.send(fixture('multigateway'));assert.equal(b.status,'duplicate');assert.equal(b.eventId,a.body.eventId);assert.equal(r.entry(b.eventId).payloadB64,before);
});
test('LW21 known NS mapping does not bypass backend physical-device attribution or quarantine',async()=>{
 const r=await networkServerRig();r.backend.w.state.devices=[];const a=await r.send();await r.pump();assert.equal(r.answers[0].results[0].result.reasonCode,'unresolved-device');assert.equal(r.backend.persistence.measurements.size,0);assert.equal(r.entry(a.eventId).state,'QUARANTINED');assert.ok(r.metrics.snapshot().quarantined>0);
});
test('LW22 payload/envelope limits, strict RF metadata and unapproved NPK fields reject before publishing',async()=>{
 const r=await networkServerRig();const v=fixture('valid');for(const patch of [{metadata:{gatewayIds:Array(33).fill('gw')}},{metadata:{extra:'not-allowed'}},{payloadBase64:Buffer.alloc(201,32).toString('base64')}])assert.equal((await r.send({...v,...patch})).status,'rejected');
 assert.equal((await r.send(application(v,{r:{n:120}}))).code,'APPLICATION_REJECTED');assert.equal(r.published.length,0);assert.equal((await r.send({...v,pad:'x'.repeat(5000)})).code,'ENVELOPE_TOO_LARGE');
});
test('LW23 concurrent observations of the same event share one outbox entry and preserve bytes',async()=>{
 const r=await networkServerRig();const outcomes=await Promise.all(['valid','duplicate','multigateway'].map(n=>r.send(fixture(n))));assert.equal(outcomes.filter(r=>r.status==='accepted').length,1);assert.equal(outcomes.filter(r=>r.status==='duplicate').length,2);assert.equal(r.integration.publishers.forNode('synthetic-device-001').entries().length,1);
});
