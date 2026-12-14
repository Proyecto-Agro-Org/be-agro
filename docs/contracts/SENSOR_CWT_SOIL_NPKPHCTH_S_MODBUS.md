# Sensor real — CWT-SOIL-NPKPHCTH-S / Modbus

Estado: información **confirmada por el equipo de hardware**, comunicada en la consigna del 14/12/2026. No es una captura ni certificación de campo. Sustituye la plantilla vacía de BE15-01; el mapa S8 histórico no corresponde a este modelo. No se implementan drivers, firmware ni cambios productivos.

Placa confirmada: **LILYGO LoRa ESP32 T3 V1.6.1**. Enlace al gateway: **LoRaWAN, DECIDED**. Gateway: `GATEWAY_MODEL_PENDING`. Integración: [ADR LoRaWAN](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md).

## Mapa confirmado y candidatos del catálogo

Endianness: **Big-Endian** dentro de cada registro de 16 bits. No se agregan registros ni se infiere orden de palabras de tipos multirregistro. Los rangos son los indicados por hardware, no umbrales agronómicos ni validadores nuevos.

| Registro Modbus | Variable física | Tipo | Escala | Unidad | Rango indicado | Campo backend / estado |
|---|---|---|---|---|---|---|
| `0x0000` | Humedad del suelo reportada | `uint16` | `raw / 10` | `% RH` | 0–100 % | V02: `soil_moisture_reported_pct`, candidato; aprobación pendiente |
| `0x0001` | Temperatura | signed, registro de 16 bits | `raw / 10` | `°C` | −40 a 80 °C | V01: `soil_temperature_c`, candidato; aprobación pendiente |
| `0x0002` | Conductividad eléctrica (EC) | `uint16` | `raw × 1` | `µS/cm` | 0–20000 | V05: `conductivity_ds_m`, candidato; requiere conversión adicional `/1000` para dS/m |
| `0x0003` | pH | `uint16` | `raw / 10` | `pH` | 3.0–9.0 | V12: `soil_ph`, candidato; procedencia/método del CWT por aprobar |
| `0x0004` | Nitrógeno (N) reportado | `uint16` | `raw × 1` | `mg/kg` | 0–1999 mg/kg | `PENDING_FIELD_MAPPING` |
| `0x0005` | Fósforo (P) reportado | `uint16` | `raw × 1` | `mg/kg` | 0–1999 mg/kg | `PENDING_FIELD_MAPPING` |
| `0x0006` | Potasio (K) reportado | `uint16` | `raw × 1` | `mg/kg` | 0–1999 mg/kg | `PENDING_FIELD_MAPPING` |

Los candidatos provienen de [CATALOGO_VARIABLES_BE04.md](../CATALOGO_VARIABLES_BE04.md), que sigue siendo parcial. No hay catálogo productivo aprobado demostrado. N genérico no demuestra nitrato o NO₃-N; P no demuestra fósforo disponible Olsen/Bray; K no demuestra potasio intercambiable. No asignar V08–V11 por coincidencia de unidad. La confirmación de registros NPK/pH no prueba método, exactitud ni equivalencia con laboratorio. No aplicar el mapa S8 (salinidad/TDS en 3/4) al CWT (pH/N en 3/4). Humedad reportada no equivale a VWC ni humedad ambiental.

Temperatura: signed está confirmado; la representación exacta sigue pendiente. Interpretar como **int16 en complemento a dos** sería una implementación Modbus estándar **a validar con hardware**, no una confirmación adicional. Big-Endian no resuelve por sí mismo esa representación. No se presume offset, códigos de función, dirección del esclavo, baudrate, paridad, transporte RTU, sentinelas ni códigos de fallo.

## Frecuencia, memoria e identidad

| Dato | Estado / alcance |
|---|---|
| Pruebas actuales cada 5 segundos | `TEST / LAB`; no intervalo productivo |
| Objetivo cada 15 o 30 minutos | `TARGET FIELD INTERVAL`; elección 15 vs 30 pendiente |
| Guardar una lectura en flash mientras falta ACK | `SUPPORTED_BY_HARDWARE`; `PENDING_FIRMWARE_IMPLEMENTATION` |
| Node ID en memoria no volátil | Confirmado; formato y asociación con identidad LoRaWAN/backend pendientes |
| Frame Counter en memoria no volátil | Confirmado; `FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION` (MAC, aplicación o ambos) |

Capacidad de buffer, máximo de eventos, duración de retención, atomicidad ante corte, estrategia de persistencia y desgaste flash siguen pendientes. Poder guardar una lectura no demuestra una cola durable de múltiples eventos. No hay garantía E2E de hardware certificada. El ACK que permite liberar flash debe acordarse: MAC ACK no demuestra persistencia de aplicación.

## Ejemplo semántico propuesto y fixtures

Se conserva el formato BE15-01 (`v`, `t`, `s`, `r`, opcionales `b`/`ts`). Este **subconjunto candidato** usa nombres existentes del catálogo y valores escalados, sin aprobarlos para producción:

```json
{"v":1,"t":"tel","s":15,"r":{"soil_moisture_reported_pct":42.3,"soil_temperature_c":21.7,"conductivity_ds_m":0.86,"soil_ph":6.4}}
```

Corresponde a raw 423, 217, 860 y 64. EC: `860 µS/cm = 0.86 dS/m`; usar `conductivity_ds_m:860` sería incorrecto. El punto de conversión a la unidad candidata debe acordarse con firmware/integrador; no se modifica el normalizador actual (no convierte valores). No enviar simultáneamente dos unidades del mismo valor ni escalar dos veces.

N=120, P=80, K=150 mg/kg pueden conservarse en evidencia Modbus, pero **se omiten del mensaje semántico hasta resolver el mapping**. No usar `n`, `p`, `k`, `ec`, `ph` ni otros nombres nuevos. Ausencias/fallos no se completan con cero; `r` admite solo números finitos y al menos una lectura válida. Las unidades son metadatos del contrato/fixture, **no viajan en Gateway → Backend**; el backend las obtiene del catálogo del campo.

Fixture sintético con los siete registros: [be15-cwt-modbus-fixtures.json](../../test-support/be15-cwt-modbus-fixtures.json). No es evidencia de radio ni captura del sensor. El límite local de 200 bytes del parser no demuestra que este JSON quepa en LoRaWAN para una región/data rate determinados.

## Pendientes para BE15-02

Prioridad: **definir gateway LoRaWAN real + región/banda/frecuencia/channel plan + Network Server**. Multicanal es recomendación; ocho canales no está decidido. No asumir US915, AU915, AS923 ni EU868.

Luego confirmar runtime/conectividad/storage, integración MQTT/HTTP y responsable del outbox, versión LoRaWAN/activación/clase, payload máximo/puerto, fuente horaria, identidad confiable, auth MQTT/HTTP, mapeos de campos y método, ACK de aplicación/downlink, secuencia propia persistente o boot persistente, política de retries/capacidad y prueba LoRaWAN real (reinicio/join/corte/retransmisión). No se configura ningún servicio en esta entrega.
