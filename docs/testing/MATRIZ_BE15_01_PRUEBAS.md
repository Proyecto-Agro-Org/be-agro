# MATRIZ BE15-01 — Pruebas

Archivos: `test/be15-01-gateway.test.js` (24), `test/be15-01-mutants.test.js` (12 = 6 mutantes + 6 controles), fixtures sintéticas `test-support/be15-01-lora-fixtures.json` (sin hardware, sin registros Modbus, sin datos sensibles).

## Cobertura de los 23 casos pedidos
| # | Caso | Test |
|---|---|---|
| 1 | mensaje válido | G01 |
| 2 | versión inválida | G02 |
| 3 | tipo desconocido | G02 (y G03 para `hb/st/err`) |
| 4 | malformado | G04 (10 variantes + no UTF-8 + > 200 bytes) |
| 5 | duplicado | G05 |
| 6 | misma secuencia, mismos bytes | G05, G06 (también con otro receive-time) |
| 7 | misma secuencia, bytes distintos | G07 |
| 8 | eventId inválido | G08 |
| 9 | timestamp válido | G09 (bytes deterministas) |
| 10 | timestamp inválido | G10 (negativo, flotante, string) |
| 11 | múltiples lecturas | G11 (orden de claves irrelevante) |
| 12 | magnitud/campo desconocido | G12 (incl. `gw_*` reservado y campo no permitido al nodo) |
| 13 | dispositivo desconocido | G13 |
| 14 | payload canónico del backend | G01 (parser real + fingerprint real) y G23b (boundary real) |
| 15 | retry byte-idéntico | G14 |
| 16 | reinicio del gateway con outbox simulado | G19 |
| 17 | intención MQTT QoS 1 | G14 (puerto MQTT real de BE14 sobre un factory falso: `qos:1`, `clientId=nodeKey`, topic) |
| 18 | PUBACK no es éxito | G15 |
| 19 | confirmación | G16 |
| 20 | conflict | G17 |
| 21 | quarantine | G17 |
| 22 | unconfirmed | G18 |
| 23 | política de multiplexación | G23a, G23b (boundary real) |
Extras: G20 (red caída: se acepta y se retiene), G21 (fuera de orden/replay), G22 (saturación explícita).

## Mutantes (6, todos detectados; cada uno con control sin mutar)
| ID | Defecto sembrado | Detectado por |
|---|---|---|
| M1 | un duplicado crea un `eventId` nuevo | probe de duplicado (1 entrada, id estable) |
| M2 | PUBACK confirma | probe: con PUBACK y backend sin evidencia no queda `CONFIRMED` |
| M3 | un emisor desconocido es aceptado | probe: `UNKNOWN_SENDER`, 0 publishers |
| M4 | el payload cambia en un retry | probe: bytes idénticos en todos los intentos |
| M5 | un paquete LoRa malformado (versión inválida) pasa el parser | probe del parser |
| M6 | el gateway publica como un nodo no autorizado | probe: `NODE_NOT_AUTHORIZED` y 0 publishers |

## Actualización CWT — 14/12/2026

`test-support/be15-cwt-modbus-fixtures.json` agrega siete registros sintéticos con escalas/unidades reales y mensaje semántico candidato de cuatro campos del catálogo. N/P/K no se publican hasta resolver mapping. Test CWT en `test/be15-01-gateway.test.js` ejercita parser, normalizador, serialización canónica y hash reales, incluida temperatura negativa ya escalada. No implementa decoder Modbus, LoRaWAN ni aprueba catálogo; 200 bytes es límite local de prueba. Los 36 tests históricos y placeholders se conservan para regresión/mutantes.
