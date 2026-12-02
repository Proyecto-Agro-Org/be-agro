# CONTRATO A (BE15-01) — LILYGO → Gateway (LoRa) — PROPUESTA

Estado: **`RECOMMENDATION` — requiere acuerdo con el equipo de hardware.** No es firmware, no implementa Modbus ni radio. Es el contrato mínimo que el gateway ya sabe validar (`scripts/be15-01/lora-contract.ts`, 24+12 tests). Independiente de librería LoRa y de modelo de gateway. El contrato hacia el backend es otro documento: `docs/contracts/CONTRATO_BE15_GATEWAY_BACKEND.md`.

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
No debe mandar: identidad (el gateway la toma del **emisor de radio**; una clave `k`/`clientid`/`sourceId` ⇒ el mensaje se rechaza), unidades (las asigna el backend por campo), claves extra (formato cerrado), strings en `r`.
Nombres de campo: `^[a-z][a-z0-9_]{0,63}$`. Los nombres reales los decide el catálogo de variables (BE04, estado PARCIAL); en las pruebas se usan placeholders (`temperature`, `humidity`).
Otros ejemplos: dos lecturas `{"v":1,"t":"tel","s":43,"ts":1795115600000,"r":{"humidity":55.25,"temperature":21.5}}` (85 bytes); sin reloj `{"v":1,"t":"tel","s":44,"r":{"temperature":20}}` (47 bytes); con arranque `{"v":1,"t":"tel","b":3,"s":1,"ts":1795115601000,"r":{"temperature":19.75}}` (74 bytes). Peor caso razonable (4 lecturas, secuencia máxima, con `b` y `ts`): 123 bytes.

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
Los datos del sensor **no se inventan**: la plantilla de abajo la completa el equipo Modbus.

## 2. Plantilla de mapeo Modbus (a completar por hardware — NO hay registros inventados)
`Registro Modbus → significado → unidad cruda → escala → magnitud canónica (campo del catálogo)`
| Dirección | Función Modbus | Variable | Tipo (signed/unsigned, 16/32 bit) | Endianness / orden de palabras | Escala/offset | Unidad cruda | Rango válido | Código de error/sentinela | Campo canónico (BE04) | Frecuencia de lectura |
|---|---|---|---|---|---|---|---|---|---|---|
| (completar) | | | | | | | | | | |
Información necesaria del equipo Modbus: mapa de registros · variable por registro · escala y offset · unidad · signed/unsigned · endianness · frecuencia de muestreo · rango válido · códigos de error (qué valor/excepción indica fallo de lectura: **no** se debe enviar un valor inventado cuando la lectura falla; se envía `t:"err"` o se omite el campo) · modelo exacto del sensor (la unidad física **no** se deduce del nombre del campo).

## 3. Tipos de mensaje
`tel` (medición, único que llega al backend) · `hb` (heartbeat: vida del nodo, local al gateway) · `st` (estado: batería, RSSI propio…, local) · `err` (error de lectura/sensor, local y contabilizado). El backend de BE13 solo conoce `messageType: telemetry`; heartbeat/status/error **no** se mezclan con mediciones. Cómo se exponen al operador (métrica local del gateway) queda para la etapa del gateway real.

## 4. Pérdida LoRa y ACK de aplicación (RECOMMENDATION)
LoRa **no garantiza entrega**. Sin ACK, la LILYGO no sabe si el gateway recibió el mensaje: el mensaje puede perderse **antes** del gateway, y eso es un riesgo **nuevo y distinto de F-E2** (BE13/BE14 no lo cubren). Recomendación:
1. **ACK de aplicación** gateway → LILYGO con `(s)` o `(b,s)` cuando el gateway lo guardó en su outbox durable (`ack=true`); no ACK cuando está lleno o lo rechazó.
2. La LILYGO conserva cada medición hasta recibir el ACK y **reenvía el mismo `s`** (con backoff y tope); el gateway es idempotente ante el duplicado (G05/G06/G21).
3. Si la LILYGO no tiene almacenamiento para retener, la pérdida es **aceptada y explícita** (contador de pérdidas por hueco de `s` en el gateway: detectar huecos de secuencia es posible y barato).
4. Alternativa mínima sin ACK: reenvío redundante N veces (el duplicado es inocuo) — mejora la probabilidad, no da garantía.
Decisiones pendientes para hardware: ¿hay almacenamiento en la LILYGO?, ¿duty-cycle permitido para ACK/reintentos?, ¿LoRa crudo o LoRaWAN (que ya trae confirmados y MIC)?
Autenticidad: LoRa crudo no autentica al emisor; un `senderId` falsificable permitiría inyectar mediciones. **RECOMMENDATION**: MIC/HMAC truncado por nodo (o LoRaWAN). No se implementa ni se elige aquí.

## 5. Garantías por segmento
Ver `docs/testing/MATRIZ_BE15_01_GARANTIAS_E2E.md`.
