# INFORME BE15-01 — Contrato e integración Gateway → MQTT → Backend

> Informe **histórico**: las preguntas sobre modelo, mapa, LoRa vs LoRaWAN y flash se resolvieron parcialmente por hardware el 14/12/2026. Estado vigente: [contrato CWT](../contracts/SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md) y [ADR LoRaWAN](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md). Las secciones siguientes describen la referencia sintética anterior, no la arquitectura física objetivo ni pendientes actuales. Gateway real/región/NS pendientes; se mantiene secuencia de aplicación.

Estado: contrato Gateway→Backend **cerrado a nivel de interfaz** y ejecutable en `TEST_ONLY` (`scripts/be15-01/`); contrato LILYGO→Gateway como **propuesta (`RECOMMENDATION`)**. No se programó firmware, ni Modbus, ni radio LoRa; no se tocó hardware, backend ni auth. `productionReady=false`. Base: `dev` = `main` = `af4e0f4`.

## 1. Arquitectura final
```
Sensor ─Modbus→ LILYGO ─LoRa(Contrato A)→ Gateway ─MQTT QoS1 (Contrato B)→ Broker → Trust boundary → Durable Inbox → Medición
                                           │ registro de nodos (senderId→nodeKey) · normalizador · 1 outbox+1 conexión por nodo
                                           └ reconciliación HTTP por nodo (mismo principal) ←─ confirmación durable
```
Qué se construyó (todo en `scripts/be15-01/`, sin tocar `src/`): `lora-contract.ts` (parser del Contrato A, cerrado y acotado), `registry.ts` (mapeo explícito `senderId→nodeKey`, sin secretos), `normalizer.ts` (`GatewayEventNormalizer`: entrada `GatewayInboundMessage`, salida evento canónico), `gateway.ts` (núcleo + `createGatewayPublishers`, un publisher BE14 por nodo autorizado). **Se reutiliza íntegro el publisher de referencia BE14** (outbox, máquina de estados, carriles, 429, reconciliación, conflict/quarantine/unconfirmed): no se duplicó lógica ni se inventaron estados.

## 2. Respuestas a las seis preguntas
1. **¿Qué manda la LILYGO?** `{"v":1,"t":"tel","s":<seq>,["b":<boot>,]["ts":<int>,]"r":{"<campo>":<número escalado>}}` ≤ 200 B (`docs/contracts/CONTRATO_BE15_LILYGO_GATEWAY.md`, sección *ESTO NECESITO QUE MANDE LA LILYGO*). Sin identidad, sin unidades.
2. **¿Qué hace el gateway?** Identifica al nodo por el emisor de radio, valida (cerrado), construye `eventId` estable, fija `deviceTimestamp` (valor del nodo o receive-time **marcado**), normaliza (orden fijo), deduplica contra su outbox, persiste, publica, reconcilia, reintenta y trata terminales. Nunca inventa/infiere/descarta en silencio.
3. **¿Qué publica por MQTT?** El evento canónico BE13 (`version:1`, `eventId`, `sentAt`, `clientid=nodeKey`, `deviceTimestamp`, `payload{campos + gw_ts_source}`, `mqtt{topic, telemetry, physical-unverified}`), QoS 1, bytes exactos idénticos en cada reintento.
4. **¿Cómo identifica el backend al dispositivo real con un gateway en medio?** Por el **principal MQTT autenticado + clientId == clave técnica** del nodo (mapeo 1:1 en el backend). **El backend actual NO soporta multiplexación con una sola identidad** (evidencia en el ADR y G23b contra el boundary real). La única vía sin tocar el backend es **una conexión/principal por nodo** (Opción 1). Delegación gateway→dispositivo (Opción 2/3) requiere diseño y cambios de backend: documentada en el ADR, **no implementada**.
5. **¿Qué riesgos quedan entre LILYGO y gateway?** Pérdida de mensajes LoRa antes del gateway (riesgo nuevo, distinto de F-E2), sin ACK ni reintento hoy; emisor LoRa no autenticado (spoofing de `senderId`); reloj de la LILYGO (sin RTC); duty-cycle. Mitigaciones recomendadas: ACK de aplicación + reenvío del mismo `s`, detección de huecos de secuencia, MIC/HMAC o LoRaWAN.
6. **¿Qué necesita hardware?** Ver §5 y la plantilla Modbus del Contrato A.

## 3. Hallazgos nuevos (auditoría del backend)
| # | Hallazgo | Consecuencia |
|---|---|---|
| H1 | El mapping de identidad es **1 principal ↔ 1 clave técnica**; el boundary exige `mqttClientId == clave` y que todo `clientid` declarado coincida | un gateway no puede multiplexar nodos con una sola conexión (ADR); Opción 1 hoy |
| H2 | **Unidad y magnitud no viajan en el payload**: el backend las asigna por campo desde su catálogo; el payload real es `payload:{campo:número}` | el `{magnitude,value,unit}` conceptual del enunciado no es el contrato; el gateway no envía unidades; los campos aprobados dependen del catálogo BE04 (PARCIAL) |
| H3 | Un nodo cuya clave no está en el **device registry** se admite en el boundary pero se **cuarentena** (`unresolved-device`) | prerrequisito operativo: registrar cada nodo y su asociación; no hay pérdida (cuarentena) |
| H4 | La reconciliación está acotada al principal: cada nodo debe consultar con **su** principal | N credenciales HTTP además de N MQTT (auth PENDING) |
| H5 | `deviceTimestamp` solo exige entero ≥ 0 y no es autoridad temporal hoy; la LILYGO T3 V1.6.1 no trae RTC | el gateway usa el valor del nodo si existe, si no su receive-time **marcado** (`gw_ts_source`); `gatewayReceivedAt` no se publica para no romper el determinismo de bytes |
| H6 | El parser del backend ignora claves de `payload` no configuradas como campos | permite `gw_ts_source` como marcador sin riesgo; `gw_*` queda reservado |

## 4. Tests y mutantes
**36 tests nuevos**: 24 de gateway (cubren los 23 casos pedidos; G20–G22 son extras; G23b contra el boundary real del backend, G14 con el puerto MQTT real de BE14) y 12 de mutación (6 mutantes M1–M6 **todos detectados**, con control sin mutar). Detalle en `docs/testing/MATRIZ_BE15_01_PRUEBAS.md`. Sin Docker, sin hardware, sin campaña MQTT (innecesaria: el puerto real de BE14 se ejercita con un factory falso).

## 5. Lo que falta de hardware / gateway (no se inventó nada)
**Equipo Modbus**: mapa de registros, variable por registro, escala/offset, unidad cruda, signed/unsigned y ancho, endianness, frecuencia, rango válido, códigos de error, modelo del sensor (plantilla en el Contrato A §2).
**LILYGO**: ¿hay RTC/fuente horaria?, ¿almacenamiento para retener hasta ACK?, ¿persistencia (NVS) para `b`?, ¿LoRa crudo o LoRaWAN?, parámetros de radio (SF, duty-cycle), frecuencia de mensajes.
**Gateway real**: modelo, SO/runtime, conectividad (Ethernet/Wi-Fi/LTE), almacenamiento y su comportamiento ante cortes, **cantidad de nodos**, mensajes LoRa/minuto esperados, **duración máxima offline**, opciones de autenticación (condiciona N credenciales). Calculadora de capacidad: `scripts/be14-05/capacity.ts`.

## 6. Decisiones (ninguna `DECIDED`)
Nuevas de BE15-01: **(a)** Opción 1 vs delegación (ADR) — la 1 es la única viable hoy; **(b)** Contrato A: Opción A vs B, ACK de aplicación, autenticación del enlace — `RECOMMENDATION`; **(c)** registro de nodos en el device registry. Se suman a las de BE13/14 (auth, retry, capacidad, topic productivo, ownership de `UNCONFIRMED`, almacenamiento).

## 7. Riesgos
LoRa sin ACK; spoofing del emisor; N conexiones/credenciales por gateway; reloj de la LILYGO; catálogo de campos BE04 sin aprobar; mapping/device registry por nodo aún sin definir; el almacenamiento del gateway no elegido (corte de energía).

## 8. Próximo paso recomendado
Compartir con hardware el Contrato A (sección *ESTO NECESITO QUE MANDE LA LILYGO*) y la plantilla Modbus; obtener las respuestas de §5; decidir con producto el número de nodos por gateway (define si basta la Opción 1) y la auth MQTT/HTTP por nodo. Con eso se puede abrir la etapa del gateway real (BE15-02), que ya tiene el núcleo listo.

## 9. Mensaje corto para el equipo Modbus/LoRa
> Necesitamos que cada nodo (LILYGO) mande por LoRa, por medición, un JSON ≤ 200 bytes: `{"v":1,"t":"tel","s":<contador que no se repite>,"ts":<opcional, solo si hay hora real, entero>,"r":{"<variable>":<valor ya escalado>}}`. No manden identidad (la toma el gateway de la radio), ni unidades, ni strings. Si una lectura falla no inventen un valor: manden `{"v":1,"t":"err"}` u omitan el campo. Nos pasan: mapa de registros Modbus (dirección, variable, tipo signed/unsigned y ancho, endianness, escala/offset, unidad, rango válido, códigos de error), frecuencia de lectura, si hay RTC, si pueden guardar mediciones hasta recibir un ACK del gateway, y si usan LoRa crudo o LoRaWAN. Detalle en `docs/contracts/CONTRATO_BE15_LILYGO_GATEWAY.md`.
