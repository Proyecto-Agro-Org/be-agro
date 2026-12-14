# CONTRATO A (BE15-01) — LILYGO → Gateway (LoRaWAN) — formato PROPUESTO

Actualización hardware 14/12/2026: **LoRaWAN DECIDED**, sensor **CWT-SOIL-NPKPHCTH-S** y placa **LILYGO LoRa ESP32 T3 V1.6.1** confirmados. [Mapa Modbus vivo](SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md) y [ADR LoRaWAN](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md). Gateway/NS/adaptador reales siguen pendientes; el senderId sintético no es identidad LoRaWAN verificada.

Estado del formato: **`RECOMMENDATION` — requiere acuerdo con el equipo de hardware.** No es firmware, no implementa Modbus ni radio. Es el contrato mínimo que el gateway ya sabe validar (`scripts/be15-01/lora-contract.ts`, 24+12 tests). Independiente de librería LoRa y de modelo de gateway. El contrato hacia el backend es otro documento: `docs/contracts/CONTRATO_BE15_GATEWAY_BACKEND.md`.

# ESTO NECESITO QUE MANDE LA LILYGO
Un mensaje JSON compacto (UTF-8) por medición, **≤ 200 bytes** (parámetro propuesto; el real depende de región/SF):

```json
{"v":1,"t":"tel","s":42,"ts":1795115599000,"r":{"temperature":21.5}}
```
| Clave | Obligatoria | Qué es |
|---|---|---|
| `v` | sí | versión del contrato = `1`. Si cambia el formato, cambia `v` |
| `t` | sí | tipo: `tel` (telemetría). Reservados, **no se publican como medición**: `hb` heartbeat, `st` status, `err` error |
| `s` | sí | **secuencia** entera 0…4294967295, +1 por medición, **no se repite** para mediciones distintas |
| `b` | opcional | contador de **arranques** (entero, persistido, +1 por cada reinicio). Si lo mandan, se usa en el id: permite no persistir `s` en flash (solo `b`) |
| `ts` | opcional | marca temporal **entera ≥ 0** del nodo. Solo si tiene una fuente de tiempo real. Si no la tiene: **omitir** (no inventar un valor) |
| `r` | sí | lecturas: objeto `{ "<campo>": <número> }`, 1 a 8 entradas, valores **numéricos finitos**, ya **escalados** (valor de ingeniería) |
No debe mandar: identidad (la referencia la toma del **emisor de radio**; LoRaWAN requiere metadata NS/AS autenticada y mapping explícito; una clave `k`/`clientid`/`sourceId` ⇒ el mensaje se rechaza), unidades (las asigna el backend por campo), claves extra (formato cerrado), strings en `r`.
Nombres de campo: `^[a-z][a-z0-9_]{0,63}$`. Los nombres reales los decide el catálogo de variables (BE04, estado PARCIAL); los fixtures históricos usan placeholders (`temperature`, `humidity`), no campos aprobados. Ejemplo CWT candidato:

```json
{"v":1,"t":"tel","s":15,"r":{"soil_moisture_reported_pct":42.3,"soil_temperature_c":21.7,"conductivity_ds_m":0.86,"soil_ph":6.4}}
```

Es un subconjunto: N/P/K siguen `PENDING_FIELD_MAPPING`. EC está convertida de 860 µS/cm a 0.86 dS/m. Ver contrato Modbus para candidatos y pendientes. 200 bytes es límite local de prueba; región/data rate y tamaño real siguen pendientes.
Los ejemplos históricos de prueba usan nombres cortos `temperature`/`humidity`; sus tamaños no son un máximo para los nombres candidatos CWT. El tamaño depende de campos, valores, `s`, `b` y `ts`; medir cada configuración frente al límite regional/data rate antes de implementarla. El mensaje CWT de cuatro campos anterior ocupa 129 bytes sin espacios.

## Qué responde el gateway
Con el contrato de aplicación **sin ACK** (hoy) el gateway no contesta a la LILYGO. Cada llamada al gateway devuelve `ack` (`true` = el gateway ya es dueño del evento, durable en su outbox; `false` = rechazado/lleno) pensado para un **ACK de aplicación** futuro (ver §4).

## 1. Opción A (payload semántico) vs Opción B (registros Modbus crudos)
| Criterio | A — LILYGO interpreta y envía lecturas escaladas | B — LILYGO envía registros crudos, el gateway interpreta |
|---|---|---|
| Tamaño LoRa | mayor por lectura (nombre + número, ~20 B) | menor (2 B por registro) |
| Versionado/firmware | cambiar escala/mapa ⇒ reflashear nodos | cambiar escala/mapa ⇒ solo el gateway |
| Independencia del sensor | el gateway es agnóstico al sensor | el gateway conoce cada sensor (mapa por modelo) |
| Debug | valores legibles en el aire | hay que decodificar |
| Responsabilidad | nodo: interpretación; gateway: validación | gateway: interpretación y calibración |
| Riesgo | valores erróneos viajan "ya validados" | un mapa mal cargado corrompe en bloque |
**RECOMMENDATION: Opción A** para el contrato inicial (mensaje autoexplicativo, gateway genérico, ya probado) **más un campo de versión** (`v`) para poder pasar a B/binario sin romper. Reconsiderar B si el tamaño de LoRa o la necesidad de recalibrar sin reflashear lo exigen: el cambio sería `v:2` con `r` de registros (el parser actual rechaza `v≠1` por diseño). Hay que acordarlo con hardware.
El mapa real está confirmado en el contrato Modbus enlazado; el formato semántico sigue siendo propuesta.

## 2. Mapeo Modbus confirmado

La tabla única de registros, escalas, unidades, tipos, Big-Endian, rangos, frecuencia y campos candidatos está en [SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md](SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md). Sustituye la plantilla vacía. No copiar registros del S8. Función Modbus, parámetros de comunicación, sentinelas y representación signed exacta siguen pendientes. Lectura fallida: omitir campo o usar `err`, sin completar cero.

## 3. Tipos de mensaje
`tel` (medición, único que llega al backend) · `hb` (heartbeat: vida del nodo, local al gateway) · `st` (estado: batería, RSSI propio…, local) · `err` (error de lectura/sensor, local y contabilizado). El backend de BE13 solo conoce `messageType: telemetry`; heartbeat/status/error **no** se mezclan con mediciones. Cómo se exponen al operador (métrica local del gateway) queda para la etapa del gateway real.

## 4. Pérdida LoRaWAN y ACK de aplicación (RECOMMENDATION)
La recepción de red LoRaWAN **no garantiza persistencia de aplicación**. Sin ACK de aplicación durable, la LILYGO no sabe si el outbox recibió el mensaje: puede perderse antes de ese punto, riesgo distinto de F-E2 (BE13/BE14 no lo cubren). Recomendación para el componente de aplicación (ubicación pendiente):
1. **ACK de aplicación** gateway → LILYGO con `(s)` o `(b,s)` cuando el gateway lo guardó en su outbox durable (`ack=true`); no ACK cuando está lleno o lo rechazó.
2. La LILYGO conserva cada medición hasta recibir el ACK y **reenvía el mismo `s`** (con backoff y tope); el gateway es idempotente ante el duplicado (G05/G06/G21).
3. Hardware soporta flash para una lectura; falta implementar y verificar la retención. Si el buffer no alcanza, la política de saturación/pérdida debe acordarse y hacerse explícita. Los huecos de `s` pueden indicar faltantes, pero no los recuperan ni demuestran pérdida definitiva ante mensajes fuera de orden.
4. Alternativa mínima sin ACK: reenvío redundante N veces (el duplicado es inocuo) — mejora la probabilidad, no da garantía.
Confirmado: flash para una lectura sin ACK (`SUPPORTED_BY_HARDWARE`), Node ID y Frame Counter no volátiles. Implementación: `PENDING_FIRMWARE_IMPLEMENTATION`; tipo de contador: `FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION`. Capacidad, desgaste, atomicidad, retries y tiempo de aire siguen pendientes. LoRaWAN decidido; raw LoRa/P2P es solo antecedente de prueba.

MAC ACK, aceptación NS y ACK de aplicación durable son evidencias diferentes. `ack=true` del núcleo TEST_ONLY no transmite un downlink ni demuestra entrega física. No liberar flash por MAC ACK: ver [ADR](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md). La identidad debe verificarse por NS/AS e integración autenticada. No se agrega HMAC propio por inferencia.

## 5. Garantías por segmento
Ver `docs/testing/MATRIZ_BE15_01_GARANTIAS_E2E.md`.
