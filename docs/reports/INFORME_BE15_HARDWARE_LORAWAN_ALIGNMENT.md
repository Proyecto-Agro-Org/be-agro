# Informe — Hardware real y preparación BE15-02

14/12/2026. Entrega documental y fixture/test de contrato. Base `dev` = `0eae0430703fa291a8e1b47c38f7224d01a723ea`; rama `docs/hardware-lorawan-alignment`. No firmware, drivers, NS instalado, gateway configurado, migración ni despliegue. `productionReady=false`. No se marca ninguna etapa Done.

## Hardware confirmado

Fuente: información de hardware comunicada por el usuario en esta tarea; no inspección de dispositivo ni captura de campo.

| Dato | Resultado |
|---|---|
| Sensor | CWT-SOIL-NPKPHCTH-S |
| Placa | LILYGO LoRa ESP32 T3 V1.6.1 |
| Radio objetivo | LoRaWAN, decidido; P2P solo histórico/de prueba |
| Registros | 0x0000 humedad; 0x0001 temperatura; 0x0002 EC; 0x0003 pH; 0x0004 N; 0x0005 P; 0x0006 K |
| Escalas | Humedad/temperatura/pH `/10`; EC/N/P/K `×1` |
| Unidades | `% RH`, `°C`, `µS/cm`, `pH`, `mg/kg` para N/P/K |
| Tipos | uint16 excepto temperatura signed; complemento a dos por validar |
| Endianness | Big-Endian |
| Frecuencia | 5 s TEST/LAB; 15 o 30 min TARGET FIELD INTERVAL, sin elegir |
| Flash | Retener una lectura sin ACK: SUPPORTED_BY_HARDWARE; PENDING_FIRMWARE_IMPLEMENTATION |
| Node ID | Persistente en memoria no volátil; relación con DevEUI/nodeKey pendiente |
| Frame Counter | Persistente; FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION |

Tabla completa de rangos, mapeo y pendientes en el [contrato CWT](../contracts/SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md), única fuente del mapa vivo. Los documentos BE04 conservan evidencia S8 etiquetada por modelo; no aplicar su mapa al CWT.

## Conclusiones de integración

Se mantiene eventId con **secuencia de aplicación independiente** (`nodeKey:seq` o `nodeKey:boot:seq`). FCnt no garantiza identidad de medición entre joins/sesiones, reinicios, agotamiento y retries de aplicación; persistirlo no resuelve esos problemas. No se cambia el contrato ni se presume persistencia de `s`/`b`.

La ruta estándar agrega Network/Application Server entre gateway y adaptador. Un packet forwarder no implica decodificador, outbox ni publisher MQTT. Se comparan MQTT, webhook HTTP e integración en plataforma sin elegir proveedor ni implementar endpoint. Restricción backend de un principal por nodo y reconciliación por principal conservada. DevEUI → nodeKey es candidato de mapping explícito autenticado; JoinEUI, DevAddr y device name no son sustitutos automáticos.

MAC ACK, aceptación NS/AS, `GATEWAY_DURABLY_ACCEPTED` y reconciliación backend son confirmaciones distintas. Confirmed uplink no demuestra persistencia del outbox/inbox. Downlink de aplicación y transferencia de responsabilidad por flash siguen pendientes. Análisis y fuentes primarias: [ADR LoRaWAN](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md).

Catálogo BE04 parcial: candidatos existentes `soil_moisture_reported_pct`, `soil_temperature_c`, `conductivity_ds_m`, `soil_ph`. EC requiere `/1000` adicional para el nombre en dS/m (860 µS/cm → 0.86 dS/m). N/P/K: `PENDING_FIELD_MAPPING`; no confundir N con nitrato, P con Olsen/Bray ni K con fracción intercambiable. Ningún campo productivo nuevo aprobado. Unidades no viajan en Gateway → Backend; se resuelven por catálogo.

## Documentos, fixtures y verificación

Actualizados contratos A/B, ADR de identidad y nuevo ADR LoRaWAN, matrices BE15 de garantías/pruebas, avisos en catálogo/decisiones/normalización BE04, especificación, plan e índice. Informe BE15-01 preservado como histórico con aviso de vigencia.

PR #58 se verificó **abierto**, rama `docs/guia-general-arquitectura`, base `dev`. Se eligió rama nueva por incluir contratos y fixture/test fuera de su alcance. La actualización hardware de la guía se entrega como commit documental separado en esa rama, sin resolver login, `/api/v1`, errores, nombres FE, alcance MQTT, aprobación de reconciliación ni mocks. Ninguno de los PR se fusiona desde esta tarea.

Fixture adicional [be15-cwt-modbus-fixtures.json](../../test-support/be15-cwt-modbus-fixtures.json): siete registros y valores sintéticos realistas; solo cuatro campos candidatos en el mensaje semántico. Se conservan placeholders históricos para regresión/mutantes. Se amplía el archivo de pruebas BE15 existente con un caso que verifica parser, normalizador, serialización canónica y hash, incluyendo temperatura negativa ya escalada. No es test de driver ni de LoRaWAN físico; JSON candidato de 129 bytes cumple límite local de 200, no certifica límite regional.

| Verificación | Resultado |
|---|---|
| `npm.cmd ci --offline` | PASS, 157 paquetes; audit npm reportó 0 vulnerabilidades |
| `npm.cmd run typecheck` | PASS |
| `npm.cmd run build` | PASS |
| `npm.cmd test` | **1299/1299 PASS**, 0 fail/skip |
| `node scripts/verify-be10-http.mjs` | **13/13 PASS**, salida 0; errores 500 sintéticos son parte del escenario |
| `git diff --check` | PASS |
| Secret scan | Sin coincidencias de patrones en líneas añadidas y archivos nuevos; heurístico local, no escaneo de historial completo ni gitleaks |
| Enlaces relativos | Sin destinos rotos en documentos modificados/nuevos |

No se ejecutó campaña contra Mongo/EMQX reales ni se probaron credenciales/productivo. La suite no sustituye pruebas físicas. No se encontraron Issues vinculados explícitos en documentos BE15; búsqueda GitHub `BE15` sin resultados. PR de implementación previa #55 y PR documental #58 sirven de trazabilidad; no se inventa un Issue BE15-02.

## Pendientes reales y siguiente paso

**Primero: gateway LoRaWAN real + región/banda/frecuencia/channel plan + Network Server.** Gateway multicanal es recomendación; ocho canales no decidido. No elegir región ni proveedor NS por inferencia.

Luego ubicación del adaptador/outbox, OS/runtime/storage y cortes, auth MQTT/HTTP, provisión de nodos/mapping confiable, versión/activación/clase/puerto/data rate, fuente horaria, representación signed y parámetros Modbus/sentinelas, mapeos y método agronómico, contador propio/boot/agotamiento, ACK/downlink y retención, buffer/desgaste/retries/offline, elección 15 vs 30 min y prueba LoRaWAN real. Obtener estos datos para abrir BE15-02 con plataforma concreta; no activar ni desplegar desde esta entrega.
