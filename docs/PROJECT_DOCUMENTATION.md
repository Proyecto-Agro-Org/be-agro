# Proyecto Agro — Documentación Técnica

Documento maestro de `be-agro`. Resume **lo que rige hoy** y enlaza el detalle en contratos, ADR, matrices e informes.

**Cómo leerlo.** Cada sección separa:

- **Estado vigente** — lo que rige hoy.
- **Contexto histórico** — decisiones y pruebas anteriores que explican cómo se llegó ahí. Un contexto histórico no es una regla vigente.

**Precedencia** (Plan de Trabajo Backend A26T02 del 05/11/2026): acuerdos confirmados → código/contratos implementados → especificación reciente → propuestas históricas. Una propuesta no equivale a aprobación. Las reglas para agentes están en [AGENTS.md](../AGENTS.md); el listado completo de documentos, en [INDEX.md](INDEX.md).

## Índice

1. [Visión general](#1-visión-general)
2. [Arquitectura](#2-arquitectura)
3. [Modelo de datos](#3-modelo-de-datos)
4. [Contratos API](#4-contratos-api)
5. [IoT / Ingesta](#5-iot--ingesta)
6. [MQTT](#6-mqtt)
7. [Identidad y seguridad](#7-identidad-y-seguridad)
8. [Idempotencia y reconciliación](#8-idempotencia-y-reconciliación)
9. [Durable Inbox / Outbox](#9-durable-inbox--outbox)
10. [Publisher](#10-publisher)
11. [Gateway](#11-gateway)
12. [LILYGO / LoRa](#12-lilygo--lora)
13. [Modbus](#13-modbus)
14. [Observabilidad](#14-observabilidad)
15. [Testing](#15-testing)
16. [Deployment / Runtime](#16-deployment--runtime)
17. [Decisiones arquitectónicas](#17-decisiones-arquitectónicas)
18. [Limitaciones conocidas](#18-limitaciones-conocidas)
19. [Decisiones pendientes](#19-decisiones-pendientes)
20. [Estado actual del proyecto](#20-estado-actual-del-proyecto)
21. [Mapa de la documentación](#21-mapa-de-la-documentación)

---

## 1. Visión general

**Estado vigente.**

- `be-agro` es una API Express 5 / TypeScript (ESM, Node 24.x) para Vercel, con MongoDB. Hoy el único endpoint público montado es `GET /health` (salud del proceso; no verifica MongoDB), más CORS.
- Jerarquía de negocio: **Cliente → Campo → Área → Dispositivo → Mediciones**; el usuario pertenece a un cliente. `lotes`, `campos` y `areas` no se equiparan sin evidencia física y acuerdo.
- Colecciones MongoDB **convencionales, no Time Series**; se preservan los históricos.
- La normalización de magnitudes, nombres y unidades de la API corresponde al backend. Se distingue medición directa, estimación del dispositivo, derivación, laboratorio y ausencia; **nunca se completan ausencias con cero**. S8 no mide NPK ni pH y su humedad reportada no equivale a humedad volumétrica.
- La alerta visual por falta de mediciones corresponde al frontend. Worker, WebSocket e historial persistente de desconexión requieren una decisión posterior.
- `be-agro` no consume MQTT ni reemplaza el proceso de ingesta salvo que el alcance se modifique expresamente (ver §5 sobre el pipeline de laboratorio).
- Todo lo posterior a `/health` (sesiones, clientes/campos/áreas, sensores, mediciones, ingesta, reconciliación, gateway) está **implementado y probado de forma aislada, sin montar en la app pública**. `productionReady=false`.

**Contexto histórico.** La etapa BE-00/BE-01 auditó el repositorio original (Express/JavaScript). La línea temporal de entregas BE-05 a BE-10 está en [HISTORIAL_README_BE05_BE10.md](reports/HISTORIAL_README_BE05_BE10.md); BE-11 a BE-15 en sus informes (ver §21).

## 2. Arquitectura

**Estado vigente.** MVC por capas, definida en [AGENTS.md](../AGENTS.md):

```text
routes → controllers → services → repositories/models
```

- Controllers delgados: traducen HTTP a una llamada de aplicación y el resultado a status/headers/DTOResponse. Sin reglas de negocio ni consultas MongoDB.
- Services: reglas de dominio; no dependen de `Request`/`Response`.
- Repositories: única capa que construye consultas Mongoose. El filtro por entidad va en la consulta, no después.
- DTOs: un `DTORequest` y un `DTOResponse` tipados por operación; el modelo Mongo nunca se devuelve directo. Los DTO son tipos estáticos; la validación runtime es Zod.
- Adapters (`src/adapters/`): comunicación con proveedores externos (Google Identity, EMQX, etc.).
- Errores: un único error handler traduce errores de aplicación; formato objetivo `{ "error": { "code", "message" } }`. **Hoy el perfil default conserva `error: string` transitorio** (el DTO uniforme BE-03 no está aprobado).
- Perfil HTTP completo opcional (`createHttpInfrastructure`): logs start/finish/error, 400 Zod, 404 JSON, headers de seguridad, parser JSON estricto (16 KiB propuestos). El default no lo activa.
- Módulos en `src/`: `adapters, auth, business, config, controllers, dto, errors, http, infrastructure, iot, measurements, middlewares, models, repositories, routes, sensors, services, telemetry`.
- MongoDB: `src/infrastructure/mongodb.ts` (`mongoose@9.12.2`, `zod@4.6.7`). Conexión explícita, sin autoCreate/autoIndex/buffering, nunca desde `/health`. Un cierre fallido deja el manager en error permanente (se requiere reinicio del worker).

**Contexto histórico.** Detalle de la construcción por etapas: [BE-06 arquitectura](reports/INFORME_BE06_ARQUITECTURA_CAPAS.md), [BE-07 Mongoose/Zod](reports/INFORME_BE07_INFRAESTRUCTURA_MONGOOSE_ZOD.md), [BE-07.2 validación](reports/INFORME_BE07_2_VALIDACION_REQUESTS.md), [BE-08 hardening](reports/INFORME_BE08_3_HARDENING_SEGURIDAD.md). Ver también [especificación](ESPECIFICACION.md), [plan](IMPLEMENTATION_PLAN.md) y [definición de hecho](DEFINITION_OF_DONE.md).

## 3. Modelo de datos

**Estado vigente.**

- Los nombres físicos, tipos BSON e índices de BE-02 son **propuestas para aprobación**, no una descripción verificada de producción: la inspección de Atlas quedó bloqueada por falta de conexión autorizada de solo lectura.
- Índices planificados por cliente, dispositivo y tiempo. No se ejecutan migraciones por inferencia documental.
- Hallazgo de seguridad: un `entityId`/`areaId` dentro de documentos de telemetría puede venir del emisor; no es fuente confiable de autorización. Se propone separar catálogo confiable y estado recibido.
- Catálogo de magnitudes/unidades (BE-04): **PARCIAL, no aprobado** como autoridad versionada.
- Colecciones del pipeline de ingesta (BE13): Durable Inbox, cuarentena, idempotencia (`{realm,sourceId,operation,eventId,field}` único), auditoría append-only. Ver §9 y [persistencia atómica](contracts/CONTRATO_BE13_06_ATOMIC_PERSISTENCE.md).
- Mediciones: historiales por sensor, dispositivo, área y campo con orden `attributedAt DESC, id DESC`; ventanas de asociación semiabiertas `[validFrom, validTo)`.

Documentos: [BE-02 modelo de datos](reports/INFORME_BE02_MODELO_DATOS.md), [modelo AGRO-DB01](architecture/MODELO_AGRO_DB01_DATOS_Y_RELACIONES.md), [schema propuesto](architecture/SCHEMA_PROPUESTA.md), [catálogo de variables BE-04](CATALOGO_VARIABLES_BE04.md), [diagrama](../ddbb.puml).

**Contexto histórico.** Campañas con MongoDB real local: [AGRO-DB01 plan](plans/PLAN_AGRO_DB01_MONGODB_REAL.md), [AGRO-DB02](reports/INFORME_AGRO_DB02_PRUEBAS_MONGODB_REAL.md), [AGRO-DB03](reports/INFORME_AGRO_DB03_CONSOLIDACION.md). Todo MongoDB usado fue local y descartable; Atlas no se tocó.

## 4. Contratos API

**Estado vigente.**

- [docs/openapi.json](openapi.json) **no es un inventario de rutas desplegadas**: solo `health` existe en la app.
- BE-10 (clientes, campos, áreas — 11 operaciones), BE-11 (sensores/dispositivos/asociaciones) y BE-12 (mediciones/históricos) están implementados y probados con MongoDB 8.0.38 en replica set local, **deshabilitados en la app pública**. Dependen de sesiones, mapeo y aprobaciones pendientes.
- `AreaResumen` del frontend exige contadores agregados que el backend no entrega aún; no se completan con ceros.
- Contratos FE/BE: [BE-10 API frontend](contracts/CONTRATO_BE10_API_FRONTEND.md), [BE-10B dependencias BE-11](contracts/CONTRATO_BE10B_DEPENDENCIAS_BE11.md), [BE-12 FE/IoT](contracts/CONTRATO_BE12_FE_IOT.md), [DTO/Zod](CONTRATOS_DTO_ZOD.md), [OpenAPI BE-10 local](openapi-be10.json).
- Propuestas **no aprobadas**: [autenticación FE/BE](contracts/CONTRATO_PROPUESTO_AUTENTICACION_FE_BE.md), [usuario-cliente](contracts/CONTRATO_PROPUESTO_USUARIO_CLIENTE.md).
- API de reconciliación para publishers: ver §8.

**Reglas de contrato.** Al modificar un endpoint se actualizan DTOs, OpenAPI y la documentación frontend/backend en el mismo cambio. Status: `400` entrada mal formada, `401` sin sesión, `404` inexistente o fuera de entidad, `409` conflicto, `429` límite, `500` inesperado.

**Contexto histórico.** [BE-03 contratos](reports/INFORME_BE03_CONTRATOS_API.md), [decisiones BE-03](DECISIONES_BE03.md), [BE-10B cierre](reports/INFORME_BE10B_CIERRE_CONTRATOS.md), [matriz BE-10B FE/BE](testing/MATRIZ_BE10B_FE_BE.md).

## 5. IoT / Ingesta

**Estado vigente.** Semántica del sistema: **at-least-once + procesamiento idempotente + almacenamiento durable + reconciliación end-to-end. No se afirma exactly-once.**

```text
publisher (outbox durable)
  → broker EMQX (PUBACK = BROKER_ACCEPTED)
  → adapter / boundary (procedencia, declared.eventId, hash de bytes)
  → Durable Inbox (registro crudo + eventId + rawPayloadSha256; majority + journal)
  → procesamiento idempotente (claim + medición en una transacción) / cuarentena
  → API de confirmación (lecturas majority acotadas)
  ← publisher (consulta, reintenta con el mismo eventId)
```

- El pipeline vive en `src/iot/` y `src/adapters/`; **no está compuesto en la app** (root no montado, sin worker ni consumer). El composition root verifica dependencias obligatorias y falla cerrado con placeholders `BLOCKED`.
- Un evento es exitoso solo con evidencia durable del backend.
- Resoluciones de atribución: si un nodo no está en el device registry, el evento se **cuarentena** (`unresolved-device`); no se pierde.

**Contexto histórico.** BE13 (sub-etapas 01 a 11Q) construyó el pipeline capa por capa; cada una tiene contrato, informe y matriz. Cierre: [BE13 cierre final](reports/INFORME_BE13_CIERRE_FINAL.md). Auditoría previa: [BE13A IoT](reports/INFORME_BE13A_AUDITORIA_IOT.md).

## 6. MQTT

**Estado vigente.**

- Broker de laboratorio: EMQX 5.8.6 CE (loopback, `TEST_ONLY`). QoS 1. `retain` bloqueado por el boundary.
- **`PUBACK = BROKER_ACCEPTED`**: ni entrega, ni durabilidad, ni éxito.
- El `clientId` MQTT **es** la identidad técnica del dispositivo: una conexión por identidad; dos conexiones con el mismo `clientId` son una colisión.
- El topic se usa solo para ruteo por prefijo + `messageType`; **no** deriva identidad. `agro/lab/in/<x>` y `synthetic/agro/` son contratos de prueba; **topic productivo: pendiente**.
- El payload parser (`src/iot/broker-payload.parser.ts`) rechaza claves de primer nivel desconocidas (`realm`, `sourceId`, `trusted`, …). Unidad y magnitud **no** viajan en el payload: las asigna el catálogo por campo.
- Límite de durabilidad del broker (F-E2): `BLOCKED_BY_BROKER_CAPABILITY`. En EMQX 5.8.6 CE el estado de sesión/inflight no sobrevive con fidelidad y el PUBACK es anterior a la escritura durable. Se **mitiga a nivel sistema** con reconciliación E2E obligatoria (ver §8); no se arregla en el broker. La comparación con otra versión de broker (11O) no se ejecutó (`OPTIONAL / FUTURE`).

Contratos: [frontera MQTT](contracts/CONTRATO_BE13_11A_MQTT_BOUNDARY.md), [adapter MQTT](contracts/CONTRATO_BE13_11D_MQTT_ADAPTER.md), [adapter EMQX (port)](contracts/CONTRATO_BE13_11C_EMQX_ADAPTER_PORT.md). ADR: [procedencia/trust boundary](adr/ADR_BE13_11A_PROVENANCE_TRUST_BOUNDARY.md), [persist-before-ack](adr/ADR_BE13_11D_PERSIST_BEFORE_ACK.md), [durabilidad de sesión](adr/ADR_BE13_11F_BROKER_SESSION_DURABILITY.md).

**Contexto histórico.** Mediciones de laboratorio (throughput, sesiones, durabilidad): [matrices 11E/11F](testing/MATRIZ_BE13_11E_BENCHMARK.md), [informe 11F](reports/INFORME_BE13_11F_EMQX_DURABILITY.md), [reproducción del historial de sesión](reports/INFORME_BE13_11H_SESSION_HISTORY_REPRODUCTION.md).

## 7. Identidad y seguridad

**Estado vigente.**

- Todas las rutas de negocio requieren usuario autenticado salvo login y health; un usuario pertenece a **un** cliente. Sin roles ni permisos por endpoint en esta etapa: la protección es autenticación + aislamiento por entidad.
- El `entityId`/cliente se obtiene de una fuente confiable de sesión, **nunca** de body, query o headers públicos. Un recurso ajeno responde `404`.
- **La sesión definitiva requiere acuerdo.** El frontend actual usa Bearer y mocks de identidad/Google/campos; eso no demuestra autenticación real del backend.
- Infraestructura de sesiones **implementada y deshabilitada** (BE-09): adaptador Google, challenge/nonce de un uso, sesiones opacas con digest, expiración/revocación, repositorio Mongoose de challenges/sesiones, catálogo usuario-cliente aislado con CAS y generación de cliente. No hay login ni endpoints montados; BE-09 permanece parcial.
- Autenticación y rate limiting de la API de reconciliación y de MQTT: **`BLOCKED_BY_POLICY`** (tecnología no elegida; el default es `BLOCKED`).
- Boundary MQTT: principal autenticado por el broker → `brokerIdentityMapping` (1 principal ↔ 1 clave técnica ↔ 1 `sourceId`); `sourceId` nunca sale del payload ni del topic.
- Logging: DTO congelado de campos primitivos permitidos; sin stack, headers, body, query ni pathname. Logs del pipeline por allowlist.
- No se versionan secretos. `.env.example` usa dominios reservados. Los scripts de migración solo operan sobre loopback con opt-in explícito; Atlas prohibido.

**Contexto histórico.** [Análisis de autenticación BE-09](reports/INFORME_BE09_ANALISIS_AUTENTICACION.md), [diseño BE-09.2A](reports/INFORME_BE09_2A_DISENO_AUTENTICACION_REAL.md), [auditoría BE-09.2C](reports/INFORME_BE09_2C_AUDITORIA_FINAL.md), [catálogo BE-09.5A](reports/INFORME_BE09_5A_AUDITORIA_FINAL.md), [matriz autenticación/autorización](testing/MATRIZ_BE09_AUTENTICACION_AUTORIZACION.md), [decisiones del equipo BE-09.4](reports/RESUMEN_BE09_4_DECISIONES_EQUIPO.md). Gobernanza de operadores (BE13-09/10): [contrato de autorización](contracts/CONTRATO_BE13_09_AUTHORIZATION.md), [lease/fencing](contracts/CONTRATO_BE13_10B_LEASE_FENCING.md).

## 8. Idempotencia y reconciliación

**Estado vigente** (contrato consolidado: [CONTRATO_BE13_RECONCILIACION_E2E](contracts/CONTRATO_BE13_RECONCILIACION_E2E.md); manda sobre los contratos 11J y 11K, que quedan como historia).

- **Niveles que no se mezclan:** `BROKER_ACCEPTED` (PUBACK) → `INGEST_DURABLE` (`received-durable`) → `INGEST_CONFIRMED` (`processed | duplicate-confirmed | received-durable`).
- **Clave de reconciliación:** `(realm, sourceId, eventId)`. El `sourceId` lo deriva el servidor del principal autenticado.
- **`eventId`** (definición única, `src/iot/event-id.ts`): `^[A-Za-z0-9][A-Za-z0-9:_-]{0,127}$`; sensible a mayúsculas, sin `.`, sin normalización. El retry conserva el id y los **bytes exactos** (`payloadSha256`).
- **Conflicto:** un `eventId` reutilizado con otros bytes ⇒ `conflict` (por hash, no por semántica); terminal, requiere revisión, sin id de reemplazo.
- **Idempotencia:** claim + medición en una misma transacción; una medición lógica por evento aunque se reentregue (0 duplicadas en las campañas).
- **PUBACK, `pending`, `not-found`, timeouts, errores y estados desconocidos nunca son éxito.**
- API de confirmación: router factory con auth y rate limit `BLOCKED` por defecto, validación estricta, lecturas majority acotadas, evento ajeno ≡ inexistente. Cuarentena nueva guarda principal + hash + `eventId` declarado.
- **Eventos de cuarentena anteriores a 11M sin `sourceId` no son reconciliables.**
- Runbook de migración y operación: [RUNBOOK_PUBLISHER_RECONCILIATION](runbooks/RUNBOOK_PUBLISHER_RECONCILIATION.md).

**Migración (orden obligatorio; *roll-forward only*).**

1. Ensayar `--dry-run` sobre una copia; revisar `unbackfillable`.
2. Upgrade del validador de cuarentena (`upgradeQuarantineScopeBe1311m`) **antes** de desplegar el código que escribe los campos nuevos.
3. Inbox: `collMod` + índice (`--apply`, solo con autorización humana y en la ventana definida) **antes** del código que escribe `eventId`.
4. Desplegar el backend (lookup con fallback legacy activo).
5. Backfill por lotes; verificar conteos; opcionalmente desactivar el fallback legacy.
6. Rollback: no automático. Con registros que ya llevan `eventId`, el código anterior (esquemas estrictos) los rechaza; revertir exige `$unset` manual. La migración real **no está autorizada**.

**Contexto histórico.** [ADR 11K — decisión de reconciliación](adr/ADR_BE13_11K_RECONCILIATION_DECISION.md) (recomendación, no `DECIDED`), [11J E2E](reports/INFORME_BE13_11J_E2E_RECONCILIATION.md), [11L eventId en inbox](reports/INFORME_BE13_11L_INBOX_EVENTID.md), [11M seguridad de la API](reports/INFORME_BE13_11M_RECONCILIATION_API_SECURITY.md), [11Q recuperación](reports/INFORME_BE13_11Q_RECOVERY_OUTAGE.md), [informe de integración publisher](reports/INFORME_INTEGRACION_PUBLISHER_RECONCILIACION.md).

## 9. Durable Inbox / Outbox

**Estado vigente.**

- **Durable Inbox** (backend): persiste el registro crudo antes de ingerir (`persist-before-ingest`), con `writeConcern` majority + journal; índice `inbox_realm_source_event` `{realm, sourceId, eventId, rawPersistedAt:-1}` (no único). Reconciliación de registros `receipted` sin dueño con claim CAS y fencing. Ver [contrato inbox](contracts/CONTRATO_BE13_11B_DURABLE_INBOX.md), [ADR persist-before-ingest](adr/ADR_BE13_11B_PERSIST_BEFORE_INGEST.md).
- **Cuarentena / DLQ**: máquina de estados con lease `REPLAYING` y CAS por versión; operaciones autorizadas; pendiente el reprocesamiento operado en runtime. Auditoría append-only (no WORM; retención sin decidir).
- **Outbox del publisher** ([contrato](contracts/CONTRATO_PUBLISHER_OUTBOX.md)): durable, persistir **antes** de publicar, registro mínimo, fail-closed ante corrupción, nunca descarte silencioso, saturación explícita (`OUTBOX_FULL`).
- Estados del outbox: `PENDING_PUBLISH → BROKER_ACCEPTED → WAITING_CONFIRMATION → CONFIRMED | CONFLICT_REQUIRES_REVIEW | QUARANTINED | RETRY_REQUIRED → … | UNCONFIRMED_EXPLICIT`.

**Contexto histórico.** [BE13-11B inbox](reports/INFORME_BE13_11B_DURABLE_INBOX.md), [BE13-11C reconciliación](reports/INFORME_BE13_11C_INBOX_RECONCILIATION.md), [BE13-11N outbox](reports/INFORME_BE13_11N_PUBLISHER_OUTBOX.md), [BE13-08 retry y recovery](reports/INFORME_BE13_08_RETRY_RECOVERY.md).

## 10. Publisher

**Estado vigente.**

- Existe un **publisher de referencia** (`scripts/be14-01/`, `REFERENCE_IMPLEMENTATION_ONLY`) y un **kit de conformidad** (`scripts/be14-03/`, 38 pruebas L0–L5). **No existe firmware ni publisher real** y no se eligió plataforma.
- Veredicto BE14-05: **`READY_FOR_PLATFORM_DECISION`**. La especificación de lo que debe cumplir un publisher real tiene 77 requisitos: 50 MUST, 8 SHOULD, 14 `PENDING_PRODUCT_DECISION`, 5 `PLATFORM_SPECIFIC`. Los 50 MUST tienen verificación (48 por test del kit, 2 por `REVIEW`).
- Reglas fijas: retry con mismo `eventId` y bytes idénticos; backoff sin bucle agresivo; agotamiento explícito (`UNCONFIRMED_EXPLICIT`); 429 con `Retry-After`; éxito solo con confirmación durable; una conexión por identidad.
- **Los valores** de retry (rápido/lento), capacidad y saturación **no están aprobados** (siguen `PROPOSED`).
- Conformidad ≠ readiness: `CONFORMANCE PASS` no implica `productionReady`. El Modo B real (publisher externo) hoy da `CONFORMANCE INCOMPLETE`, correctamente.
- **Lo que bloquea iniciar firmware: D1 (plataforma) y D10 (almacenamiento).** Los demás bloquean producción, no el inicio (ver §19).

Documentos: [especificación de requisitos](contracts/ESPECIFICACION_BE14_FUTURE_PUBLISHER_REQUIREMENTS.md), [conformidad](contracts/CONTRATO_BE14_03_PUBLISHER_CONFORMANCE.md), [fault-control externo](contracts/CONTRATO_BE14_04_EXTERNAL_FAULT_CONTROL.md), [trazabilidad requisito→test](testing/MATRIZ_BE14_REQUIREMENT_TO_CONFORMANCE.md), [runbook de certificación](runbooks/RUNBOOK_BE14_03_CERTIFICAR_PUBLISHER.md), [plantilla de plataforma](templates/PLANTILLA_BE14_PUBLISHER_PLATFORM_INPUT.md), [plan de firmware](plans/PLAN_BE14_FIRMWARE_IMPLEMENTATION.md).

**Contexto histórico.** [BE14-02 alineación de eventId](reports/INFORME_BE14_02_EVENTID_CONTRACT_ALIGNMENT.md), [BE14-03 kit](reports/INFORME_BE14_03_PUBLISHER_CONFORMANCE_KIT.md), [BE14-04 observador MQTT](reports/INFORME_BE14_04_EXTERNAL_MQTT_OBSERVER.md), [BE14-05 readiness](reports/INFORME_BE14_05_PUBLISHER_INTEGRATION_READINESS.md). El gap analysis de BE14-05 encontró 3 brechas (QoS 1 sin test, reutilización de `eventId` con otros bytes, contradicción en el veredicto) corregidas, y una limitación abierta (L2-04 no inyectable contra un broker real, decisión D17).

## 11. Gateway

**Estado vigente** ([contrato B](contracts/CONTRATO_BE15_GATEWAY_BACKEND.md), [ADR de multiplexación](adr/ADR_BE15_GATEWAY_IDENTITY_MULTIPLEXING.md)).

```text
Sensor ─Modbus→ LILYGO ─LoRa (Contrato A)→ Gateway ─MQTT QoS1 (Contrato B)→ Broker → Trust boundary → Durable Inbox → Medición
                                            │ registro de nodos (senderId→nodeKey) · normalizador · 1 outbox + 1 conexión por nodo
                                            └ reconciliación HTTP por nodo (mismo principal) ← confirmación durable
```

- **Implementación de referencia `TEST_ONLY`** en `scripts/be15-01/` (`lora-contract.ts`, `registry.ts`, `normalizer.ts`, `gateway.ts`); no toca `src/`. Reutiliza íntegro el publisher de referencia BE14. **No existe gateway real.**
- **El gateway se adapta al backend actual**; no hay contrato nuevo hacia el backend.
- **Un gateway con una sola identidad MQTT no puede publicar como varios dispositivos** (el mapping es 1 principal ↔ 1 clave técnica y el boundary exige `mqttClientId == clave`). Política del código: **Opción 1, un publisher/outbox/conexión/principal por nodo**; nodo fuera del registro ⇒ `NODE_NOT_AUTHORIZED`. La delegación gateway→dispositivo (Opciones 2/3) requiere cambios de backend y diseño de seguridad: **documentada, no implementada**.
- El gateway nunca cambia el `clientid` por el suyo (atribuiría todo al gateway en silencio).
- `eventId = <nodeKey>:<seq>` (o `<nodeKey>:<boot>:<seq>`), estrategia de **referencia**. Duplicado de radio: mismas lecturas ⇒ `duplicate`; otras lecturas ⇒ `SEQUENCE_REUSED_WITH_OTHER_CONTENT`.
- `deviceTimestamp`: valor del nodo si existe; si no, receive-time del gateway **marcado** `gw_ts_source=gateway`. `gatewayReceivedAt` no se publica (rompería el determinismo de bytes). Las claves `gw_*` están reservadas.
- Sin Internet, el gateway sigue aceptando LoRa y deja los mensajes en el outbox del nodo; si se llena: `OUTBOX_FULL`, `ack=false`.
- Cada nodo consulta la reconciliación con **su propio** principal (N credenciales HTTP además de N MQTT; auth pendiente).
- Prerrequisito operativo: registrar cada nodo en el device registry; si no, la medición se cuarentena (`unresolved-device`).

Pruebas: 24 de gateway + 12 de mutación (6 mutantes, todos detectados). Ver [matriz BE15-01](testing/MATRIZ_BE15_01_PRUEBAS.md) y [garantías E2E](testing/MATRIZ_BE15_01_GARANTIAS_E2E.md).

**Contexto histórico.** [BE15-01](reports/INFORME_BE15_01_GATEWAY_BACKEND_INTEGRATION.md).

## 12. LILYGO / LoRa

**Estado vigente** ([Contrato A — LILYGO → Gateway](contracts/CONTRATO_BE15_LILYGO_GATEWAY.md)). **Estado del contrato: `RECOMMENDATION`, requiere acuerdo con el equipo de hardware. No hay firmware.**

- Mensaje propuesto: JSON UTF-8 ≤ 200 B por medición: `{"v":1,"t":"tel","s":<seq>,["b":<boot>,]["ts":<int>,]"r":{"<campo>":<número>}}`.
- Sin identidad en el mensaje (la toma el gateway del emisor de radio), sin unidades, formato cerrado; ante lectura fallida no se inventa un valor (`err` u omitir el campo).
- Recomendación: Opción A (la LILYGO envía lecturas escaladas) con campo de versión `v` para poder migrar a registros crudos (`v:2`) si el tamaño LoRa lo exige.
- Hardware conocido: LILYGO T3 V1.6.1 **sin RTC** (sin fuente horaria, `ts` sería un contador, no una hora).
- Riesgos nuevos entre LILYGO y gateway: pérdida de mensajes LoRa antes del gateway (sin ACK ni reintento hoy), emisor LoRa no autenticado (spoofing de `senderId`), duty-cycle. Mitigaciones recomendadas: ACK de aplicación + reenvío del mismo `s`, detección de huecos de secuencia, MIC/HMAC o LoRaWAN.

## 13. Modbus

**Estado vigente.** **No hay mapa de registros ni implementación Modbus.** El Contrato A incluye una plantilla que debe completar el equipo de hardware (dirección, función, variable, signed/unsigned y ancho, endianness, escala/offset, unidad cruda, rango válido, códigos de error, campo canónico BE-04, frecuencia). No se inventaron registros. Datos que faltan del equipo Modbus y de la LILYGO: ver [Contrato A §2](contracts/CONTRATO_BE15_LILYGO_GATEWAY.md) y §19.

## 14. Observabilidad

**Estado vigente.**

- **Request/errores:** UUID de request generado por el servidor (`X-Request-ID`); logs de error con DTO congelado, best-effort, sin garantía de flush serverless.
- **Pipeline (BE13-09/11P):** puerto de métricas con vocabularios cerrados (valor desconocido ⇒ `other`); jamás `eventId`, `sourceId`, hash ni principal como label. Logs por allowlist. Correlación por `(sourceId, eventId)`: `published → broker-accepted → delivered → inbox-persisted → processed → confirmed`. Puerto de alertas con hechos sin identificadores.
- Siete umbrales de alerta **candidatos** (`configured:false, approved:false`).
- **Sin backend de métricas, exportador, dashboards, SLO ni on-call.** El `authn_400` esporádico del arnés de 11J no reapareció ni se diagnosticó (INFO, sin impacto funcional).

Ver [11P observabilidad](reports/INFORME_BE13_11P_OBSERVABILITY.md), [contrato de observabilidad](contracts/CONTRATO_BE13_09_OBSERVABILITY.md), [BE-08 errores/logging](reports/INFORME_BE08_ERRORES_LOGGING_SEGURIDAD.md).

## 15. Testing

**Estado vigente.**

- Runner: `node:test` sobre el JavaScript compilado (Vitest y Supertest siguen planificados, no instalados). `npm test` compila primero. Los tests usan entradas sintéticas y puertos efímeros; no requieren Atlas ni credenciales.
- Gates de validación: `npm ci`, `npm run typecheck`, `npm run build`, `npm test`, `node scripts/verify-be10-http.mjs` (escenarios HTTP de regresión, 13/13 equivalentes) y `git diff --check`.
- Campañas con servicios reales locales descartables (MongoDB 8.0.38 replica set, EMQX en Docker), una por etapa. Los scripts `scripts/audit-*.ts` son manuales, con doble opt-in y **nunca** para Atlas/producción.
- Pruebas de mutación en BE13 (25/25 mutantes de 11J–11N muertos, cada uno con control sin mutar) y BE15-01 (6/6).
- Los tests de cierre leen documentos Markdown por ruta: `test/be13-final-closure.test.js` (contrato de reconciliación) y `test/be14-05-readiness.test.js` (especificación y matriz BE14). **Mover esos documentos exige actualizar los tests.**
- Matrices y vectores por etapa: [docs/testing/](testing/) (listado en [INDEX.md](INDEX.md)).

## 16. Deployment / Runtime

**Estado vigente.**

- Vercel con `framework: express`, `fluid: true`; entrada prevista `src/app.ts` (export default, sin `listen`). El listener local es `scripts/start.ts`. `dist/` no se versiona.
- **La compatibilidad Vercel está validada solo localmente.** Un Preview autorizado debe confirmar Node/build/install, detección de entrada y comportamiento HTTP/CORS. Publicar una rama puede disparar despliegues automáticos; revisar y autorizar ese efecto antes de cualquier push. Promoción a Production: fuera de alcance.
- Variables: `CORS_ORIGINS` (match exacto; sin `Origin` se permite), `MONGODB_URI`, `MONGODB_SERVER_SELECTION_TIMEOUT_MS`. Los secretos no se versionan; no existe aún un mecanismo de credenciales para Atlas/EMQX.
- Mongo: la reutilización del pool alcanza solo la instancia caliente del proceso. Sin readiness de DB.
- Procedimiento de desarrollo, CORS, tests y build: [README](../README.md).
- No hay worker, consumer ni montaje del pipeline de ingesta. No hay procedimiento de rollback productivo.

## 17. Decisiones arquitectónicas

Resumen de decisiones **vigentes** (el detalle y las alternativas están en cada ADR; ADRs completos en [docs/adr/](adr/)).

| Decisión | Resumen | ADR |
|---|---|---|
| Persistir antes de ingerir | El evento se guarda crudo en el Durable Inbox antes de procesarse | [11B](adr/ADR_BE13_11B_PERSIST_BEFORE_INGEST.md) |
| Persistir antes de ACK | El ACK MQTT diferido solo tras persistencia durable | [11D](adr/ADR_BE13_11D_PERSIST_BEFORE_ACK.md) |
| Procedencia / trust boundary | La procedencia la define el boundary, no el payload | [11A](adr/ADR_BE13_11A_PROVENANCE_TRUST_BOUNDARY.md) |
| Sin `duplicate`/ACK desde datos sin majority | Pre-check de idempotencia con `readConcern: majority`; el ACK MQTT solo sale de un recibo persistido (`w: majority, j: true`); fila 71 pendiente de confirmación humana | [11G](adr/ADR_BE13_11G_ACK_AFTER_MAJORITY.md) |
| Durabilidad de sesión del broker | Capacidad limitada del broker; mitigación a nivel sistema | [11F](adr/ADR_BE13_11F_BROKER_SESSION_DURABILITY.md) |
| Reconciliación E2E del publisher | **`RECOMMENDATION_READY`, no `DECIDED`** (filas 72/73 de la matriz) | [11K](adr/ADR_BE13_11K_RECONCILIATION_DECISION.md) |
| Cuarentena y retry | Máquina de estados con CAS y fencing | [08 cuarentena](adr/ADR_BE13_08_QUARANTINE.md), [08 retry](adr/ADR_BE13_08_RETRY_SEMANTICS.md) |
| Gateway: una identidad por nodo | Opción 1 vigente en código; delegación solo con diseño aprobado | [BE15](adr/ADR_BE15_GATEWAY_IDENTITY_MULTIPLEXING.md) (PROPUESTA) |
| Colecciones convencionales | No Time Series | [AGENTS.md](../AGENTS.md) |

**Pendientes por diseño** (ADR con estado pendiente): [selección de IdP](adr/ADR_BE13_10A_IDP_SELECTION_PENDING.md), [expiración de lease](adr/ADR_BE13_10A_LEASE_EXPIRY_PENDING.md), [retención](adr/ADR_BE13_10A_RETENTION_PENDING.md).

## 18. Limitaciones conocidas

- **No hay exactly-once.** Un publisher que no reconcilie no está a salvo.
- **F-E2 (broker)**: EMQX 5.8.6 CE puede no entregar tras restart con historial; la reconciliación lo detecta y repara, no lo evita.
- Autenticación productiva inexistente (MQTT, HTTP de reconciliación, sesiones de usuario).
- Cuarentenas anteriores a 11M sin `sourceId` no son reconciliables.
- Un `eventId` lo elige el publisher; `received-durable` cuenta como confirmado; una confirmación sin registro de inbox ⇒ `pending`.
- `deviceTimestamp` acepta `0`; el backend no define reloj sin sincronizar y no usa el valor declarado como autoridad temporal.
- Migración de BE13 *roll-forward only*.
- LoRa sin ACK: pérdida antes del gateway y spoofing del emisor.
- Catálogo de campos/unidades BE-04 sin aprobar: el set real de campos que acepta el backend depende de él.
- L2-04 no ejecutable contra un broker real con el observador actual (D17).
- La autoselfcheck de BE14-04 (EMQX) no se re-ejecutó tras los cambios de BE14-05 (se cubren con la suite y el mundo simulado).
- Inspección física de Atlas pendiente: tipos BSON y colecciones reales no verificados.
- Todo lo validado con MongoDB/EMQX fue en laboratorio local descartable; no se probó failover multinodo en BE-10, ni Atlas, ni la topología objetivo.

## 19. Decisiones pendientes

Ninguna está `DECIDED`. Fuente por decisión entre paréntesis.

**Bloquean iniciar firmware / publisher real** (BE14-05)

- **D1 — Plataforma del publisher/firmware** y **D10 — almacenamiento** (D7, capacidad, solo para dimensionar). Insumo: [plantilla de plataforma](templates/PLANTILLA_BE14_PUBLISHER_PLATFORM_INPUT.md).

**Bloquean producción** (BE13 cierre §8, BE14-05)

- Adoptar la reconciliación E2E obligatoria (filas 72/73 de la [matriz de decisiones humanas](MATRIZ_DECISIONES_HUMANAS_BE13.md)) y su canal (HTTP vs topic MQTT).
- Autenticación MQTT/HTTP (D2/D3) y credenciales (D11); proveedor de identidad de operadores, roles y SoD (filas 1–3).
- Valores de retry rápido/lento (D5/D6), política de saturación del outbox (D8), rate limits (D13).
- Ownership de `UNCONFIRMED` (D9), on-call y alertas.
- Broker productivo y topic productivo (D14); alternativa de broker (11O); HA/clúster, volumen y `sessionExpiryInterval` (filas 65–67).
- Reloj / autoridad temporal (D15; filas 8–11: clock, `declaredAt`, `missingReason`, `persistedAt`).
- Retención del inbox, retención del audit, WORM y legal hold (fila 5–6), expiración de leases de replay (fila 4).
- Ejecución de la migración real (validador, índice, backfill, upgrade de cuarentena).
- Topología objetivo de Mongo (Atlas u otra), gestión de secretos, composición productiva del endpoint, procedimiento de rollback.
- Aprobación del catálogo de magnitudes/unidades (BE-04), atestación de hardware, historial de estado de dispositivos.
- Sesión definitiva del backend y contrato de autenticación FE/BE (propuesto, no aprobado); contadores de `AreaResumen`.

**Pueden esperar** — D4 HTTP definitivo (`RECOMMENDATION_READY`), D12 OTA, D16 límites de payload. **D17**: estrategia para L2-04 contra un broker real (bloquea solo `PASS EXTERNAL`).

**Gateway / hardware (BE15-01)**

- Opción 1 vs delegación gateway→dispositivo (cuántos nodos por gateway define si alcanza la Opción 1).
- Contrato A: Opción A vs B, ACK de aplicación, autenticación del enlace LoRa (`RECOMMENDATION`).
- Registro de los nodos en el device registry y su ventana de asociación; quién lo hace.
- Modelo y SO del gateway, conectividad, almacenamiento y duración máxima offline; LoRa crudo o LoRaWAN, parámetros de radio y frecuencia de mensajes.
- Mapa de registros Modbus y modelo de sensor; RTC y almacenamiento de la LILYGO. Calculadora de capacidad: `scripts/be14-05/capacity.ts`.

## 20. Estado actual del proyecto

Estado al 02/12/2026, tomando solo lo registrado en el repositorio. `productionReady=false`.

| Área | Estado | Detalle |
|---|---|---|
| **Backend (app pública)** | Operativo: solo `/health` + CORS | Express 5 / TS / Node 24.x. Resto implementado y probado, **sin montar** |
| Backend (infra interna) | Implementado, deshabilitado | Mongoose/Zod, validación de requests, hardening HTTP opcional, sesiones, catálogo de identidad, BE-10/11/12 |
| **IoT / ingesta** | `CLOSED_LOCAL` (BE13 cerrado en modo `TEST_ONLY`) | At-least-once + idempotencia + inbox durable + reconciliación. No compuesto en la app; sin worker/consumer |
| **MQTT / EMQX** | Laboratorio local | EMQX 5.8.6 CE, QoS 1; durabilidad del broker `BLOCKED_BY_BROKER_CAPABILITY` (mitigada por reconciliación). Producción: sin broker, topic ni auth |
| **Reconciliation** | `CLOSED_LOCAL` | Contrato consolidado y API con auth `BLOCKED`; 60/60 `CONFIRMED` en la campaña 11N sobre la secuencia que perdía 59 de 60. Falta aprobación (filas 72/73) |
| **Publisher** | Referencia + kit de conformidad; sin firmware | `READY_FOR_PLATFORM_DECISION`; D1/D10 bloquean el inicio |
| **Gateway** | Referencia `TEST_ONLY` (`scripts/be15-01/`) | Contrato B cerrado a nivel de interfaz; un principal por nodo; sin gateway real |
| **LILYGO / LoRa** | Propuesta (`RECOMMENDATION`) | Contrato A pendiente de acuerdo con hardware; sin firmware; sin ACK LoRa |
| **Modbus** | Sin definir | Plantilla de mapeo pendiente del equipo de hardware |
| **Observabilidad** | Contrato `CLOSED_LOCAL` | Sin exportador, dashboards, SLO ni alertas aprobadas |
| **Production readiness** | **No listo** | Ver [checklist](CHECKLIST_BE13_PRODUCTION_READINESS.md): auth, EMQX, Atlas, deployment y rollback `BLOCKED/PENDING` |
| **Decisiones pendientes** | Abiertas | Ver §19 |

**Pruebas (02/12/2026, esta consolidación documental):** `npm ci --offline`, `typecheck` y `build` correctos; `npm test` **1298/1298**; `node scripts/verify-be10-http.mjs` **13/13** escenarios HTTP equivalentes. Historial: 1074 → 1144 pruebas en el ciclo BE13 final; +36 en BE15-01.

**Próximo paso técnico recomendado** (BE15-01 / BE14-05): completar la plantilla de plataforma y decidir D1/D10; compartir con hardware el Contrato A y la plantilla Modbus; decidir con producto el número de nodos por gateway y la auth MQTT/HTTP por nodo. Con eso se abre BE15-02 (gateway real), que ya tiene el núcleo listo.

## 21. Mapa de la documentación

| Carpeta | Contenido | Naturaleza |
|---|---|---|
| [docs/](.) (raíz) | [ESPECIFICACION](ESPECIFICACION.md), [IMPLEMENTATION_PLAN](IMPLEMENTATION_PLAN.md), [DEFINITION_OF_DONE](DEFINITION_OF_DONE.md), [matriz de decisiones humanas](MATRIZ_DECISIONES_HUMANAS_BE13.md), [checklist de production readiness](CHECKLIST_BE13_PRODUCTION_READINESS.md), catálogos/decisiones BE-03/04, OpenAPI | Vivos |
| [contracts/](contracts/) | Contratos entre capas, FE/BE, publisher, gateway, LILYGO; especificación BE14 | Vivos (los marcados "propuesto" no están aprobados) |
| [adr/](adr/) | Decisiones arquitectónicas | Históricos con decisiones vigentes |
| [architecture/](architecture/) | Modelo de datos y schema propuesto | Propuestas |
| [plans/](plans/) | Planes de implementación | Mixtos |
| [runbooks/](runbooks/) | Entorno local, certificación de publisher, reconciliación | Operativos |
| [templates/](templates/) | Plantilla de entrada de plataforma | Reutilizables |
| [testing/](testing/) | Matrices de pruebas, vectores, trazabilidad | Evidencia por etapa |
| [reports/](reports/) | Informes por etapa (BE00–BE15, DB01–DB03, consolidaciones) y el [historial del README](reports/HISTORIAL_README_BE05_BE10.md) | **Históricos**: describen su etapa, no el estado actual |

Los informes de `reports/` conservan el detalle de pruebas, SHA, hallazgos y logs de cada etapa; este documento solo recoge el estado final, las decisiones, las reglas vigentes y los riesgos abiertos.
