# CONTRATO B (BE15-01) — Gateway → MQTT → Backend

Estado: **contrato cerrado a nivel de interfaz; implementación de referencia `TEST_ONLY` en `scripts/be15-01/`**. No introduce un contrato nuevo hacia el backend: **el gateway se adapta al backend actual** (BE13/BE14). Todo lo que no está aquí se hereda de `docs/contracts/CONTRATO_BE13_RECONCILIACION_E2E.md`, `docs/contracts/CONTRATO_PUBLISHER_OUTBOX.md` y `docs/contracts/ESPECIFICACION_BE14_FUTURE_PUBLISHER_REQUIREMENTS.md` (que aplican al gateway como publisher real). `productionReady=false`. No se usó hardware.

BE15-02 prepara un [ingress NS neutral](LORAWAN_NETWORK_SERVER_CONTRACT.md) que converge aquí. Refuerzo del núcleo de dedup: mismo eventId con timestamp **declarado por nodo** cambiado es conflicto, aunque coincidan lecturas; receive-time de fallback y metadata RF no alteran un evento ya almacenado. No se aprueba transporte/auth ni montaje productivo.

Separación: **Contrato A** (LILYGO → gateway, LoRaWAN) está en `docs/contracts/CONTRATO_BE15_LILYGO_GATEWAY.md`. Este documento NO mezcla radio, Modbus ni sensores.

## 1. Frontera

Actualización 14/12/2026: **LoRaWAN DECIDED**. La ruta estándar agrega Gateway LoRaWAN → Network/Application Server → adaptador antes del publisher canónico. Ver [LoRaWAN transport integration options](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md). El gateway puede ser solo packet forwarder; ubicación del normalizador/outbox/publicación/reconciliación sigue pendiente. No se presupone MQTT directo del gateway. Auth e identidad 1:1 siguen vigentes; un sobre MQTT/webhook NS no es compatible por sí solo.

`GatewayInboundMessage` (bytes LoRa + `senderId` de radio + `receivedAt`) → `GatewayEventNormalizer` → evento canónico → outbox durable (BE14) → MQTT QoS 1 → trust boundary del backend → Durable Inbox → procesamiento → medición; y la reconciliación HTTP de vuelta.

## 2. Inventario del evento canónico (extraído del parser real `src/iot/broker-payload.parser.ts`)
| Campo | Regla (código) | Lo que pone el gateway |
|---|---|---|
| `version` | literal `1` | `1` |
| `eventId` | `^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$` | `<nodeKey>:<seq>` o `<nodeKey>:<boot>:<seq>` |
| `sentAt` | entero 0…8.64e15 | = `deviceTimestamp` (propuesta; ver §6) |
| `clientid` | opcional; si viaja **debe** = clave técnica (si no, `technical-identity-mismatch`) | `nodeKey` |
| `deviceTimestamp` | opcional en el parser; **solo un entero ≥ 0 es procesable** | valor del nodo, o receive-time del gateway **marcado** |
| `payload` | claves `^[a-z][a-z0-9_]{0,63}$`, valores escalares | lecturas **sin unidad** + `gw_ts_source` |
| `mqtt.messageType` | literal `telemetry` | `telemetry` |
| `mqtt.dataOrigin` | `simulated\|physical-unverified\|unknown` | `physical-unverified` |
| `mqtt.topic` | opcional ≤ 1024 | topic configurado |
| **rechazados** | cualquier otra clave de primer nivel (`realm`, `sourceId`, `trusted`, `verified`…) ⇒ payload malformado; `payload` con `clientid`/`clientId`/`client_id` ≠ clave ⇒ mismatch | — |

**Unidad y magnitud no viajan en el evento.** El backend las asigna a cada *campo* mediante su catálogo (`catalogue.resolve(field) → magnitude, unit` en el trust gate; campo desconocido ⇒ `unapproved-magnitude`). Por eso el gateway **no infiere ni envía unidades**, y la forma conceptual `{magnitude,value,unit}` **no** es el contrato: es `payload: { <campo>: <número> }`. Qué campos están aprobados lo decide el catálogo (BE04, estado PARCIAL); la configuración `fields` del boundary lista los medidos.

## 3. Qué hace el gateway (y qué no)
**Hace:** (1) recibe el mensaje LoRa; (2) identifica al nodo por el **`senderId` de radio** a través del registro explícito; (3) valida formato mínimo (Contrato A); (4) mapea `senderId → nodeKey`; (5) construye `eventId` estable; (6) fija `deviceTimestamp`; (7) normaliza lecturas (orden fijo de claves); (8) arma el payload canónico; (9) calcula `payloadSha256` de los **bytes exactos** (lo hace el outbox BE14); (10) persiste en el outbox; (11) publica MQTT QoS 1; (12) reconcilia por HTTP; (13) reintenta; (14) trata `conflict`/`quarantined`/`UNCONFIRMED_EXPLICIT`.
**No hace:** inventar mediciones; cambiar valores; inferir unidades; reemplazar un `eventId` en un retry; tomar PUBACK por éxito; descartar en silencio (saturación = `OUTBOX_FULL` explícito); confiar en una identidad declarada en el payload (el Contrato A **no la admite**: clave desconocida ⇒ rechazo).

## 4. Identidad
`senderId de radio → nodeKey (= MQTT clientId) → sourceId`. Los dos primeros pasos los resuelve el **registro de nodos** (`NodeRegistry`, configuración inyectada, sin IDs en código ni secretos). El tercero lo deriva **el backend** del principal MQTT autenticado (`brokerIdentityMapping.resolve(principalReference) → {sourceId, technicalDeviceKey}`). El `senderId` de LoRa **no** es un `_id` de Mongo ni un `sourceId`. Dato que necesita el gateway por nodo: `senderId`, `nodeKey`, campos permitidos, y (cuando se decida la auth) la credencial MQTT/HTTP **de ese nodo**. Dato que necesita el backend por nodo: principal ↔ `nodeKey`/`sourceId` (mapping) **y** dispositivo físico registrado (de lo contrario `unresolved-device`, ver ADR §3).

## 5. `eventId` y deduplicación LoRaWAN

Se mantiene **seq de aplicación independiente del LoRaWAN Frame Counter**. Su persistencia está confirmada; tipo MAC/aplicación por confirmar. Joins/sesiones y retries de aplicación impiden equipararlo a eventId sin evidencia. Node ID persistente no decide DevEUI/nodeKey. Análisis: [ADR LoRaWAN](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md).

`eventId = <nodeKey>:<seq>` (o `<nodeKey>:<boot>:<seq>` si el nodo envía `b`). Estrategia de **referencia** (como en BE14: no se vuelve contrato productivo sin aprobación). Es estable por construcción: depende solo de la clave y de contadores del nodo, nunca del reloj ni de la recepción. Un duplicado de radio (mismo `eventId`) se resuelve contra el outbox (donde también viven las entradas terminales): mismas lecturas ⇒ `duplicate` (sin segunda medición, `ack=true`); otras lecturas ⇒ `SEQUENCE_REUSED_WITH_OTHER_CONTENT` (rechazo explícito, nunca se publica ni reemplaza los bytes guardados). No hay una segunda identidad paralela: `eventId` + hash, como BE13. Fuera de orden y repeticiones: cada `(nodeKey, seq)` distinto es un evento propio; no se descarta nada por llegar tarde.

## 6. `deviceTimestamp` y `gatewayReceivedAt`
Estado verificado: el backend procesa solo un **entero ≥ 0**; la unidad **no se impone** (convención del proyecto: epoch ms) y el valor declarado **no es autoridad temporal** (hoy se usa `received-at`). Quién lo genera, de preferible a menos preferible: (1) **sensor/nodo con reloj válido** (determinista, no depende de cuándo llega); (2) **LILYGO** (T3 V1.6.1 no trae RTC: sin fuente horaria el valor sería un contador, no una hora — no se asume reloj confiable); (3) **gateway** (receive-time) como *fallback marcado* `gw_ts_source=gateway`. `gatewayReceivedAt` **no se publica**: queda solo como dato local de auditoría, porque meterlo en los bytes haría que un duplicado tardío (tras perder el estado del gateway) generara otros bytes ⇒ `conflict` en el backend. El `payload` solo lleva `gw_ts_source` (`node|gateway`). Las claves `gw_*` están **reservadas**: no pueden configurarse como campos de medición ni enviarse desde el nodo.

## 7. MQTT
| Aspecto | Valor |
|---|---|
| QoS | **1** (verificado por `L1-01` del kit y por G14) |
| PUBACK | `BROKER_ACCEPTED` solamente; nunca éxito |
| `clientId` | **= `nodeKey`**, una conexión por nodo (ADR) |
| Topic | cadena configurable; el backend solo enruta por prefijo (`topicRoutes.prefix` + `messageType`) y **no** deriva identidad del topic. `agro/lab/in/<x>` / `synthetic/agro/` son contratos de PRUEBA; **topic productivo PENDING_PRODUCT_DECISION**. Se puede incluir el nodo o el gateway en el topic para trazabilidad, sin valor de autoridad |
| Retain | no (el boundary bloquea `retained`) |

## 8. Outbox, máquina de estados y reconciliación (reuso íntegro de BE14)
Mapeo de los puertos pedidos al diseño existente (sin duplicar): `append` = `submitReading/submitBytes`; `readPending` = `entries()` no terminales; `update/confirm/fail` = transiciones de la máquina (`PENDING_PUBLISH → BROKER_ACCEPTED → WAITING_CONFIRMATION → CONFIRMED | CONFLICT_REQUIRES_REVIEW | QUARANTINED | RETRY_REQUIRED → … | UNCONFIRMED_EXPLICIT`); `recover` = `DurableOutboxStore.load()`; `capacity` = `OutboxPolicy.capacity` (`OUTBOX_FULL` explícito). **Un outbox (y un publisher) por nodo.** Puerto MQTT: `MqttPublisherPort` (clientId, topic, bytes, QoS 1, resultado de PUBACK); cliente de reconciliación: `ReconciliationClient`. El almacenamiento real del gateway **no se elige** (depende del modelo/OS del gateway, ver informe §Preguntas). El gateway borra/finaliza un evento **solo** con confirmación durable del backend (`processed|duplicate-confirmed|received-durable`).
Consecuencia de identidad: la consulta de reconciliación está acotada al principal autenticado, así que **cada nodo consulta con su propio principal** (mismo que su conexión MQTT).

## 9. Red caída
En la referencia TEST_ONLY, con Internet caído el componente de aplicación sigue aceptando entradas: cada mensaje queda en el outbox del nodo (`ack=true`), y se publica al volver (G20). Si el outbox se llena: `OUTBOX_FULL`, `ack=false` (no se toma la responsabilidad del mensaje).

Lo anterior no demuestra buffering offline de un packet forwarder LoRaWAN ni ACK recibido por la LILYGO. Storage, ubicación de outbox y downlink se validan con la plataforma elegida.

## 10. Qué sigue PENDING

`GATEWAY_MODEL_PENDING`, región/banda/frecuencia/channel plan, Network Server, integración MQTT/HTTP y ubicación del adaptador/outbox, identidad LoRaWAN confiable, payload real y pruebas físicas. Flash de una lectura, Node ID y Frame Counter persistentes son capacidades confirmadas, no implementación certificada.

Auth MQTT/HTTP, valores de retry, capacidad/saturación, storage del gateway, topic productivo, límites de payload, ownership de `UNCONFIRMED`, autoridad temporal, **registro de los nodos en el device registry del backend**, y la alternativa de delegación (ADR). Nada de esto se marca `DECIDED`.
