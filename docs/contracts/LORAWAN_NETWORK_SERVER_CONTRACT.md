# BE15-02 — Contrato neutral Network Server → ingress

Estado: **implementado como puertos/factories sin montaje y composición REFERENCE_IMPLEMENTATION_ONLY**. No es contrato de ChirpStack/TTS, endpoint público ni aprobación de auth. `productionReady=false`. No sustituye [Contrato A](CONTRATO_BE15_LILYGO_GATEWAY.md), [Contrato B](CONTRATO_BE15_GATEWAY_BACKEND.md) o [reconciliación](CONTRATO_BE13_RECONCILIACION_E2E.md).

## Puerto y DTO interno

[`LoRaWanIngressPort`](../../src/iot/lorawan-ingress.contracts.ts): `handleUplink(delivery, authenticationEvidence) → Promise<LoRaWanIngressResult>`. La entrega observada contiene transport (`http|mqtt`), channel, receivedAt (epoch ms) y bytes exactos del sobre. El verifier obligatorio autentica y devuelve realm/principal/fingerprint; el fingerprint liga bytes y contexto. No se confía en `verified`, sourceId, realm, cliente, device principal o tenant enviados en el JSON.

El decoder inyectado convierte un sobre NS autenticado al DTO `CanonicalLoRaWanUplink`:

| Campo | Regla |
|---|---|
| deviceIdentity | `{kind,value}`; `dev-eui` (16 hex minúsculas) o `node-id` (clave explícita acotada). Soportar candidatos no aprueba ninguno para producción |
| receivedAt | Epoch ms observado por adapter; no se permite que el decoder cambie ese valor |
| payloadBytes | Uint8Array de aplicación descifrada, no RF cifrada; longitud acotada por configuración |
| frameCounter | Opcional, entero uint32. Metadata no autoritativa; no se usa como eventId ni filtro de llegada |
| metadata | Opcional y cerrada: gatewayIds (hasta 32), rssi/snr finitos, frequencyHz positiva, dataRate acotado. No se transmite al evento backend |

Envelopes con propiedades desconocidas o encoding no canónico se rechazan en el decoder de ejemplo. Un decoder productivo debe validar su schema/versiones/evento/FPort/encoding y no aceptar join/status como telemetría. La identidad la acredita la integración autenticada + mapping autorizado, no el nombre del dispositivo o el topic. El mapping se valida de nuevo contra realm/principal/identidad solicitados; nodeKey sale de esa fuente confiable.

## Decoder y contrato LILYGO

Reutilizado `parseLoraMessage`: JSON UTF-8 compacto `v=1,t=tel,s,r` y opcionales `b,ts`, sin identidad/unidades/tenant; 1–8 números finitos. `r:{}` no es telemetría válida. hb/st/err se ignoran como medición, sin emitir ACK de aplicación. El límite 200 B del harness sigue siendo propuesto, no prueba regional. No hay codec binario nuevo ni driver Modbus.

Fixture neutral de ejemplo: `v=1, deviceIdentity, payloadBase64, frameCounter?, metadata?`, implementado en `scripts/be15-02/neutral-envelope.ts`. Base64 representa exactamente el JSON LILYGO; es **TEST_ONLY**, no estructura central impuesta a proveedores. El DTO central contiene bytes, no campos TTS/ChirpStack. El harness solo usa temperatura candidata para recorrer una magnitud; [fixture CWT](../../test-support/be15-cwt-modbus-fixtures.json) conserva los siete registros sin inventar NPK.

## Mapeo sensor → mensaje → backend

| Modbus | LILYGO field candidato | Canonical backend field candidato | Estado |
|---|---|---|---|
| 0x0000 humedad /10 % RH | soil_moisture_reported_pct | soil_moisture_reported_pct | Catálogo parcial; no VWC por identidad |
| 0x0001 temperatura signed /10 °C | soil_temperature_c | soil_temperature_c | Candidato; signed exacto por validar |
| 0x0002 EC ×1 µS/cm | conductivity_ds_m después de conversión adicional /1000 | conductivity_ds_m | Candidato; 860 µS/cm = 0.86 dS/m; no convierte el normalizador |
| 0x0003 pH /10 | soil_ph | soil_ph | Mapping/método CWT por aprobar |
| 0x0004 N ×1 mg/kg | PENDING_FIELD_MAPPING | PENDING_FIELD_MAPPING | No equivale a nitrato automáticamente |
| 0x0005 P ×1 mg/kg | PENDING_FIELD_MAPPING | PENDING_FIELD_MAPPING | No acredita método/fracción disponible |
| 0x0006 K ×1 mg/kg | PENDING_FIELD_MAPPING | PENDING_FIELD_MAPPING | No acredita fracción intercambiable |

Modelo/escalas/Big-Endian/frecuencia/persistencia confirmados: [contrato CWT](SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md). La interpretación del sensor necesita escala/unidad; el evento Gateway→Backend lleva campo y valor, sin unidades. El catálogo backend las resuelve. Ningún fixture aprueba la magnitud ni su procedencia productiva; el registro lista campos autorizados por nodo y los desconocidos se rechazan.

## HTTP y MQTT

- `createNetworkServerHttpWebhookAdapter` + controller delgado + `createLoRaWanWebhookRouter`: factory aislada, POST relativo `/uplinks`, cuerpo bytes JSON UTF-8, sin compresión. No hay prefijo público elegido; tests montan `/test-only/ns`. `PostLoRaWanUplinkRequest/Response` están tipados. [OpenAPI de referencia](../openapi-lorawan-test-only.json) no certifica un endpoint desplegado.
- HTTP 202 (`accepted`), 200 (`duplicate|ignored`): éxito de **admisión al outbox**, nunca confirmación del backend ni instrucción para borrar flash. accepted/duplicate devuelven `stage:application-outbox`, `backendConfirmed:false`, `APPLICATION_ACK_POLICY_PENDING`.
- Errores opt-in `{error:{code,message}}`: 400 inválido/decode/campos; 401 auth; 404 nodo sin mapping; 409 conflicto; 413 tamaño; 415 media/encoding; 429 capacidad/concurrencia; 503 dependencia/fallo incierto. Mensajes seguros, sin eco de entradas. 503 aquí documenta indisponibilidad temporal. No cambia errores legacy.
- `createNetworkServerMqttIngressAdapter`: topic explícito sin default ni wildcard; `lorawan/uplink` es solo **PROPOSED**, tests usan `synthetic/lorawan/uplink`. Bloquea retained y otro topic. `start(subscriptionPort)` registra handler async y devuelve stop idempotente; no abre un cliente real al importarse.
- El subscription port debe definir conexión/reconexión/sesión, ACK/redelivery, await de callbacks y backpressure. No es un cliente MQTT productivo; el adapter EMQX existente usa otra frontera y no puede autenticar NS por reutilización ciega. Un ACK de suscripción o recepción no es recibo durable.

Las dos entradas usan el mismo `createLoRaWanIngress` y la misma composición downstream, sin fork de lógica de medición. La API pública no las monta y permanece sin cambios.

## EventId, hashes y confirmaciones

Secuencia propia (`s`, opcional `b`), no FCnt. El normalizador/outbox existentes generan eventId y hash canónico. Duplicados de transporte/multi-gateway preservan el primer receive-time y bytes almacenados; solo cambia la observabilidad local. Otro contenido o timestamp de nodo para la misma identidad de evento es conflicto explícito. No se sobreescriben los bytes ni se publica evento sustituto.

Outbox lleno: rechazo, sin promesa de aceptación. Timeouts/fallos: resultado incierto con identidad/contenido conservados para retry; una dependencia puede terminar tarde. La cola real, retención/recovery y semántica de escritura durable dependen de plataforma. No se atribuye durabilidad a stores en memoria. `GATEWAY_DURABLY_ACCEPTED`, MAC ACK, NS accepted, Durable Inbox, processed y reconciled son etapas diferentes; [detalle](../architecture/LORAWAN_INTEGRATION_ARCHITECTURE.md).

`NETWORK_SERVER_AUTH_PENDING`: API key, Bearer, mTLS o webhook firmado son alternativas, no decisiones. Identidad/autorización del NS y credenciales del nodo para Contrato B se mantienen separadas. Sin verifier/decoder/resolver/sink/metrics/config explícitos, la factory no se construye. Nada crea credenciales o instala proveedor.
