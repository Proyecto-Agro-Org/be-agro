# MATRIZ BE15-01 — Garantías extremo a extremo por segmento

Actualización 14/12/2026: CWT-SOIL-NPKPHCTH-S, LILYGO T3 V1.6.1 y LoRaWAN confirmados. [Mapa](../contracts/SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md), [NS/ACK/adaptador](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md). Garantías del núcleo TEST_ONLY, sin validación física.

BE13/BE14 cubren principalmente el **segmento C**. **No se afirma** cobertura de A ni B. Dónde puede perderse información hoy está en la columna "Garantía / pérdida posible".

| Segmento | Protocolo | ACK | Retry | Persistencia | Manejo de duplicados | Garantía / pérdida posible |
|---|---|---|---|---|---|---|
| **A — Sensor → LILYGO** | Modbus (RTU/otro; **a definir por hardware**) | respuesta Modbus/excepción por lectura (no es entrega) | reintento de lectura: **a definir** | ninguna definida | n/a (una lectura = una medición) | **Sin garantía definida.** Una lectura fallida o inválida se pierde salvo que el firmware la registre; no se debe inventar el valor (`err`) |
| **B — LILYGO → Gateway → NS/AS → aplicación** | LoRaWAN decidido (formato JSON propuesto de `docs/contracts/CONTRATO_BE15_LILYGO_GATEWAY.md`) | MAC ACK según modo no elegido; ACK de aplicación durable **PENDING** | **ninguno hoy** (reenvío del mismo `s` si hay ACK) | flash de una lectura **SUPPORTED_BY_HARDWARE**; firmware/buffer **PENDING** | el gateway deduplica por `(nodeKey, s)` + lecturas | **Puede perderse ANTES del gateway** (colisión, alcance, duty-cycle, gateway caído): riesgo **nuevo, distinto de F-E2**; los huecos de `s` permiten *detectarlo* en el gateway pero no recuperarlo |
| **C1 — Aplicación: recepción → outbox** | proceso local | `ack` interno (`accepted`/`duplicate` = el gateway es dueño) | n/a | outbox durable por nodo (puerto; almacenamiento **PENDING**) | `eventId` + comparación de lecturas; mismo `s` con otro contenido ⇒ rechazo explícito | desde `ack=true` no se pierde en silencio (saturación = `OUTBOX_FULL` explícito, `ack=false`). Depende del almacenamiento real del gateway (corte de energía: PLATFORM_SPECIFIC) |
| **C2 — Publisher de aplicación → Broker** | MQTT QoS 1, un clientId por nodo | PUBACK = `BROKER_ACCEPTED` (**no** éxito) | reintento del mismo `eventId`/bytes (carriles; valores PENDING) | outbox hasta confirmación | idempotencia del backend por `(realm, sourceId, operation, eventId, field)` | PUBACK ≠ entrega (F-E2 `BLOCKED_BY_BROKER_CAPABILITY`, mitigado por la reconciliación) |
| **C3 — Broker → Backend (inbox, proceso)** | trust boundary + Durable Inbox | evidencia durable `received-durable`/`processed` | republicación por el gateway hasta confirmar | Mongo (majority + journal) | un registro por `eventId`; `conflict` si otro hash | confirmación E2E por reconciliación HTTP; `conflict`/`quarantined` terminales; sin confirmación ⇒ `UNCONFIRMED_EXPLICIT` retenido |

## Lectura
- La garantía **"at-least-once + idempotente + durable + reconciliada"** vale **desde que el gateway hace `ack=true`** (C1→C3).
- **Antes** de ese punto (A y B) la garantía es **ninguna / a definir**. Mientras no se implemente/verifique ACK de aplicación y retención en la LILYGO, un mensaje LoRa perdido no se detecta salvo por huecos de secuencia.
- Ninguna fila promete exactly-once. `productionReady=false`.

## Tramo LoRaWAN nuevo

Gateway → NS/AS puede no tener spool durable. Aceptación NS, MAC ACK y `GATEWAY_DURABLY_ACCEPTED` no son equivalentes. C1 debe ubicarse en gateway con aplicación o servidor de integración; hasta elegir modelo/NS/runtime no se afirma funcionamiento offline ni ACK durable físico. Se conserva reconciliación BE13/14. Node ID y Frame Counter no volátiles confirmados; contador aplicación/boot por validar.
