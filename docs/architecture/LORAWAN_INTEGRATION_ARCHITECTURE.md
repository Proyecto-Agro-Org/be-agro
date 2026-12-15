# BE15-02 — Arquitectura de integración LoRaWAN

15/12/2026. Base `dev` `259be360a930edbabd1276d1046b319d68ae82b6`. **Preparación provider-neutral, no integración física certificada.** `productionReady=false`. No se elige gateway, región, Network Server, auth, hosting ni transporte productivo.

## Auditoría previa y reutilización

| Componente existente | Estado / uso en esta entrega |
|---|---|
| `src/app.ts`, `scripts/start.ts`, `vercel.json` | App pública de health; permanecen sin cambios. No importan el ingress nuevo |
| `scripts/be15-01/lora-contract.ts` | Parser JSON compacto LILYGO reutilizado; no se crea codec binario |
| `scripts/be15-01/normalizer.ts`, `registry.ts`, `gateway.ts` | Normalización, secuencia/eventId, campos permitidos, dedup y transferencia al outbox reutilizados |
| `scripts/be14-01/reference-publisher.ts` | REFERENCE_IMPLEMENTATION_ONLY: serialización única, hash exacto, outbox, retries/recovery y reconciliación reutilizados |
| BE13 boundary, inbox, proceso y confirmaciones | Servicios implementados y composiciones de laboratorio; no runtime productivo. Harness nuevo usa estas funciones reales con stores/verificadores sintéticos |
| `src/adapters/emqx-mqtt-broker.adapter.ts` | LOCAL_TEST_ONLY, loopback, sobre **broker-authored** EMQX. No decodifica mensajes NS ni se trata como verificador genérico de NS |
| `scripts/be13-11d/lab-consumer.ts` y proceso hijo | Runtime local de campañas, no bootstrap productivo. No se instala otro proceso ni se duplica su control de ACK |
| [Guía](../GUIA_GENERAL_BACKEND_Y_ARQUITECTURA.md), [matriz FE/BE/IoT](MATRIZ_ALINEACION_FE_BE_IOT.md), [ADR previo](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md) | Decisiones y límites preservados; catálogo parcial, políticas y activación siguen pendientes |

## Fronteras y pipeline único

```text
CWT-SOIL-NPKPHCTH-S → Modbus → LILYGO T3 V1.6.1
  → LoRaWAN RF → Gateway LoRaWAN → packet forwarder / IP → NS / AS
  → MQTT o HTTP (sin elegir)
  → verifier de integración + decoder de envelope inyectados
  → CanonicalLoRaWanUplink (application bytes descifrados)
  → decoder LILYGO BE15-01 → validar → resolver identidad autorizada
  → normalizador BE15-01 → eventId de aplicación → outbox/publisher BE14
  → Contrato B canónico → boundary BE13 → Durable Inbox → proceso/cuarentena
  → reconciliación BE13/BE14
```

El gateway puede ser solo forwarder: no se supone que interprete JSON de negocio ni que publique MQTT directo al backend. Si NS y Application Server son componentes separados, el decoder recibe **payload de aplicación ya descifrado**, no tramas RF cifradas. No se implementa stack LoRaWAN ni gestión de claves.

La elección interna es **puerto común con dependencias explícitas**, no MQTT versus HTTP productivo. El ingress y los adapters viven en `src/` como factories sin montaje; la composición reutilizable en `scripts/be15-02/` es de referencia. No hay dependencia `src → scripts`. No hay un segundo algoritmo de eventId, hash, idempotencia o reconciliación.

La referencia interpone el publisher de Contrato B incluso si el ingreso NS es HTTP. Una futura ingesta HTTP directa al Durable Inbox debe aprobar su frontera/procedencia y persistencia; no se activa por este PR. Cada nodo mantiene su principal técnico de publicación/reconciliación. El principal NS entrante **no** se convierte automáticamente en principal de todos los nodos; la autorización NS→nodo es un registro explícito y no cambia el mapping 1:1 BE13.

## Dos opciones de transporte, ninguna decidida

| Opción | Ventajas | Condiciones / límites |
|---|---|---|
| NS → MQTT → ingress en runtime persistente | Conexión continua y control de consumo; mismo puerto de aplicación | `PERSISTENT_IOT_RUNTIME`; auth/ACL de publicación, evidencia de quién publicó, sesión/reconexión/ACK/redelivery y backpressure por definir. Una suscripción no revela por sí sola al publisher |
| NS → webhook HTTP → API → mismo ingress | HTTP encaja con API/Vercel; validación de request y respuestas explícitas | Verificar firma/auth antes de confiar, admitir durablemente y acordar retries/timeout. No confiar en trabajo en memoria después de responder. Endpoint nuevo NO montado en app pública |

Hay abstracciones de puertos y loops de laboratorio, pero no un runtime productivo seleccionado. HTTP en Vercel no crea un MQTT subscriber persistente ni garantiza que `tick()` corra después de una respuesta. Outbox/storage real y procesamiento/reconciliación asíncrona requieren composición y operación aprobadas. No se elige proveedor de hosting.

## ACK, flash y estados

| Etapa | Evidencia / tratamiento |
|---|---|
| Radio/network acceptance | MAC ACK de confirmed uplink; unconfirmed no lo solicita. No demuestra almacenamiento de aplicación |
| NS acceptance | Servidor de red aceptó/entregó según proveedor; no prueba Durable Inbox |
| Application outbox | `accepted`/`duplicate` del ingress: evento en el outbox configurado. En memoria TEST_ONLY no es durabilidad física |
| Durable ingestion | Recibo `received-durable` de BE13, distinto de procesamiento terminado |
| Processed | `processed`/`duplicate-confirmed`, según contrato backend |
| Reconciled | Publisher consulta **eventId + hash de sus bytes** por su ámbito autenticado; no usa PUBACK como éxito |

El ingress responde `backendConfirmed:false`, `stage:application-outbox` y `APPLICATION_ACK_POLICY_PENDING`. No envía downlinks ni decide cuándo borrar flash. Flujo de firmware esperado, sin implementarlo: **lectura → persistir → uplink → esperar confirmación acordada → liberar flash**. La capacidad de retener una lectura no acredita tamaño de cola, desgaste, atomicidad o duración. Política de ACK de aplicación, confirmed/unconfirmed, clase del nodo y duty-cycle siguen pendientes.

## Idempotencia, metadata y relojes

`eventId = nodeKey:seq` o `nodeKey:boot:seq`, reutilizando BE15-01. Node ID y Frame Counter no volátiles confirmados; `FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION`. Se mantiene secuencia propia, porque joins/sesiones y retries de aplicación impiden usar FCnt como identidad estable. Los tests de FCnt 0/máximo/fuera de orden prueban **independencia de la identidad**, no autorizan wraparound MAC bajo las mismas claves.

Un mismo evento recibido por MQTT, HTTP o varios gateways conserva bytes/hash del primer outbox. Cambios de RSSI/SNR/gateway/frecuencia/data rate/FCnt/receive-time no crean mediciones nuevas. Esta metadata opcional se valida y se descarta antes del sink; no se cambia el modelo Mongo. La diversidad RF corresponde al NS; el backend agrega idempotencia lógica, no un algoritmo de RF diversity.

Hallazgo corregido en el núcleo BE15-01: mismo seq y lecturas con **otro timestamp declarado por el nodo** ya no se acepta silenciosamente como duplicado. Es conflicto; los bytes originales se conservan. Cambiar solo el receive-time de fallback sigue siendo duplicado. El reloj de recepción es observación del adapter, no autoridad del dispositivo ni prueba de tiempo real del nodo.

No se mantiene otra caché ilimitada de dedup. Se heredan capacidad y retención del outbox BE14. Si se purga ese estado y el nodo carece de timestamp, un receive-time nuevo puede generar otro hash: es un límite conocido, no una promesa de estabilidad tras perder todo el outbox. La retención/recovery productiva debe resolverse antes de activar.

## Observabilidad y seguridad

Contadores acotados sin etiquetas con IDs/payload: uplinksReceived, decodeErrors, unknownDevice, duplicates, conflicts, outboxAccepted, durableAccepted, processed, quarantined, reconciliationSuccess y reconciliationTimeout. Los de backend se instrumentan solo sobre respuestas del cliente de reconciliación existente; no desde FCnt, MAC ACK, PUBACK o body NS. Cuentan observaciones, no eventos únicos. Un fallo del contador no altera aceptación.

Limits de bytes, gateways por metadata, solicitudes concurrentes y timeouts son explícitos. No se fijan capacidad/retry productivos; los números del harness son TEST_ONLY. Una dependencia colgada retiene su cupo hasta terminar aunque expire el timeout. Un timeout del sink significa resultado incierto: puede persistir tarde; se debe reintentar con misma identidad/contenido. No se afirma cancelación de efectos externos.

No hay logs nuevos de body, headers, claves ni diagnósticos. Nunca incluir AppKey/NwkKey/session keys/passwords en fixtures, errores o repositorio. Las opciones API key/Bearer/mTLS/signed webhook quedan `NETWORK_SERVER_AUTH_PENDING`; el verifier es obligatorio y no tiene implementación productiva permisiva. No reutilizar credenciales de nodo para NS. Un topic no acredita identidad.

## Opciones de Network Server, no selección

Consulta de fuentes primarias el 15/12/2026; capacidades publicadas, sin configurar ni recomendar proveedor final:

| Network Server | MQTT | HTTP | Self-hosted | Cloud | Estado |
|---|---|---|---|---|---|
| ChirpStack | Integración documentada | Integración documentada | Software desplegable por operador | Infraestructura del operador posible; servicio gestionado no evaluado | Opción, compatibilidad con gateway por validar |
| The Things Stack | MQTT Server/integraciones | Webhooks documentados | Opciones on-premises documentadas | Cloud gestionado documentado | Opción; edición/condiciones por evaluar |
| Fabricante | Por confirmar | Por confirmar | Por confirmar | Por confirmar | Sin modelo/proveedor, no inferir capacidades |

Fuentes: [ChirpStack](https://www.chirpstack.io/), [MQTT ChirpStack](https://www.chirpstack.io/docs/chirpstack/integrations/mqtt.html), [HTTP ChirpStack](https://www.chirpstack.io/docs/chirpstack/integrations/http.html), [MQTT TTS](https://www.thethingsindustries.com/docs/integrations/other-integrations/mqtt/), [integraciones TTS](https://www.thethingsindustries.com/docs/integrations/), [deployment TTS](https://www.thethingsindustries.com/the-things-stack/deployment-options). Identidad/MAC ACK se fundamentan además en el [ADR previo y sus fuentes](../adr/ADR_BE15_LORAWAN_ALIGNMENT.md).

## Reutilización de iot-ingest

Checkout local `b99e30ba3c9b66bb61147347a3805e6f8db7db46`, inspección de `src/app.ts`, `src/security/protected-app.ts` y servicios legacy. **REUSE_CANDIDATE** como referencia para validación de bytes HTTP, límites, errores sanitizados y store inyectado. La factory protegida no está montada por su app legacy y su store transaccional presupone replica set/índices explícitos. No es un decoder NS ni un mapping empresarial; su contrato EMQX y sus IDs no se copian. El legacy conserva JSON sin normalizar y no autentica la identidad declarada. **No reutilizar directamente la ruta legacy como ingress confiable.** No se migra código ni se modifica ese repo; destino final `PENDING_ARCHITECTURE_DECISION`.

Siguiente decisión prioritaria: **gateway real + región/channel plan + Network Server**. Después hacen falta muestras sanitizadas, decoder/verifier del proveedor, mapping y composición durable/operativa reales; no se reducen esos requisitos a “solo enchufar” hardware. Ver [checklist/pendientes](CHECKLIST_BE15_02_GATEWAY_AND_DECISIONS.md) y [contrato](../contracts/LORAWAN_NETWORK_SERVER_CONTRACT.md).
