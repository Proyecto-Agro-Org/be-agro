# BE15-02 — Preparación neutral de ingress LoRaWAN

15/12/2026. Base `dev` = `259be360a930edbabd1276d1046b319d68ae82b6`. Rama `feature/be15-02-lorawan-ingress`. Entrega de software de preparación, **no conexión con un Network Server o gateway reales**. `productionReady=false`. No se marca ninguna etapa del plan Done.

## Resultado y alcance

Arquitectura interna: puerto común con verifier y decoder de envelope inyectados; HTTP/MQTT convergen en el mismo servicio y la misma composición BE15-01/BE14/BE13. DTO neutral con identidad explícita, bytes de aplicación, recepción, FCnt y RF opcionales. No se eligen transporte, proveedor, gateway, región, auth ni hosting.

Se agregan factories HTTP/MQTT sin montaje público, controller delgado y router HTTP aislado con DTO/OpenAPI TEST_ONLY. MQTT registra handler async mediante subscription port inyectado; no abre un cliente real, conecta un broker ni sustituye las garantías de ACK/reconexión que debe implementar el runtime. La referencia JSON/base64 no es un contrato TTS/ChirpStack. `src/` no importa `scripts/`.

Se reutilizan parser LILYGO JSON, normalizador, outbox, hash de bytes exactos, publishers/retries/recovery y reconciliación existentes. Único refuerzo del gateway compartido: timestamp declarado distinto para el mismo seq es conflicto; el receive-time y RF distintos conservan el evento ya almacenado. Prueba nueva cubre ese caso y la regresión/mutantes BE15-01 siguen pasando.

Seguridad: fingerprint de bytes/contexto verificado, realm/principal/identidad del resolver revalidados, sin tenant/identidad confiable en payload/topic. Principal NS distinto de credenciales del nodo y mapping backend 1:1 conservado. DevEUI es **RECOMMENDED_DEVICE_IDENTITY**, no decidido. Seq/boot siguen dando eventId; FCnt persistente tiene tipo por confirmar. Ningún endpoint ni consumidor productivo fue activado.

MAC ACK, NS accepted, outbox, Durable Inbox, processed y reconciled se documentan por separado. La respuesta inicial no confirma backend ni libera flash: `APPLICATION_ACK_POLICY_PENDING`. Límites explícitos y timeout con cupo retenido para dependencias colgadas; timeout de un sink puede tener efectos tardíos y exige retry de la misma identidad. No se promete cancelación ni durabilidad de memoria. Metadata RF no viaja en el evento backend ni cambia idempotencia/modelo Mongo.

Observabilidad acotada: received/decode/unknown/duplicate/conflict/outbox, aceptación durable/procesamiento/cuarentena y éxito/timeout de reconciliación. Métricas de backend nacen de respuestas del cliente de reconciliación; no de PUBACK/ACK MAC/NS. No hay logs nuevos de body, headers, claves o diagnósticos ni infraestructura externa de métricas.

## Evidencia y validación

Simulador NS en `test-support/be15-02-network-server-rig.js`, cinco fixtures neutrales y **23 tests nuevos**, con HTTP real local y suscripción MQTT simulada. El recorrido de integración usa funciones reales del boundary, inbox, proceso y reconciliación con stores/autoridades sintéticos. No es certificación física. Una autoridad de hardware sintética permite probar la rama physical-unverified; no verifica ningún equipo real. Ver [matriz de tests](../testing/MATRIZ_BE15_02_TESTS.md).

| Comando / control | Resultado |
|---|---|
| `npm.cmd ci --offline` | PASS; 157 paquetes, audit npm informó 0 vulnerabilidades |
| `npm.cmd run typecheck` / `npm.cmd run build` | PASS |
| `npm.cmd test` (concurrencia default) | 1322 ejecutados, 1320 PASS; dos procesos hijos de tests existentes agotaron timeout 5000 ms bajo contención |
| `node --test test/associated-telemetry.test.js test/authentication-persistence.test.js` | 74/74 PASS; los dos casos agotados respondieron correctamente en menos de un segundo cada uno |
| `npm.cmd test -- --test-concurrency=4` | **1322/1322 PASS**, 0 fallos/omitidos; sin alterar tests, límites ni package scripts |
| `node scripts/verify-be10-http.mjs` | **13/13 PASS**, salida 0; los 500 sintéticos forman parte del escenario |
| `git diff --check` | PASS |
| Secret scan de adiciones/archivos nuevos | 0 coincidencias en patrones heurísticos; no es scanner completo de historial |
| Enlaces Markdown relativos y anclas | Sin destinos rotos |
| OpenAPI nuevo | JSON, referencias internas y estructura de responses revisados; no se afirma certificación externa OpenAPI |

La validación default no se oculta ni se debilita: fueron timeouts de arranque de CLI existentes; se conserva el resultado original y la repetición completa con concurrencia acotada. No se modifica ninguna prueba previa para obtener verde.

`src/app.ts`, `scripts/start.ts`, `package.json`, lockfile y `vercel.json` no cambian. No hay migraciones/modelos Mongo nuevos, acceso a Mongo real, cambios FE/ingesta, firmware ni despliegue manual. La inspección de `iot-ingest` fue de lectura del checkout `b99e30ba3c9b66bb61147347a3805e6f8db7db46`: **REUSE_CANDIDATE** para patrones HTTP/store/validación, no para copiar su contrato legacy como identidad confiable. No se migra código.

## Documentación y próximos pasos

- [Arquitectura y comparación de transportes/proveedores](../architecture/LORAWAN_INTEGRATION_ARCHITECTURE.md).
- [Contrato NS y mapeo Modbus/campos](../contracts/LORAWAN_NETWORK_SERVER_CONTRACT.md).
- [ADR identidad](../adr/ADR_LORAWAN_DEVICE_IDENTITY.md).
- [Checklist gateway y matriz de decisiones](../architecture/CHECKLIST_BE15_02_GATEWAY_AND_DECISIONS.md).
- Guía, documento maestro, plan, índice y Contrato B actualizados sin aprobar decisiones humanas.

Primero **gateway real + región/banda/frecuencia/channel plan + NS/AS**. Después evidencia del proveedor para decoder/verifier y mapping, auth, runtime/storage/backpressure, retención/retry/ACK y prueba LoRaWAN real. N/P/K siguen `PENDING_FIELD_MAPPING`, 15 vs 30 min pendiente; no se elige un valor por defecto. El PR es **READY_FOR_HUMAN_REVIEW** como preparación neutral, no activación productiva ni cierre de BE15-02 físico. No fusionar automáticamente.
