# Proyecto Agro — Guía simple del Backend y la Arquitectura

> Esta guía explica, sin tecnicismos innecesarios, cómo está pensado el sistema del Proyecto Agro: qué partes existen, cómo viaja una medición desde el sensor hasta la pantalla, qué ya está construido y qué falta definir entre todos.
>
> Está escrita para cualquier integrante del equipo, aunque no programe. Si necesitás el detalle técnico, está en [PROJECT_DOCUMENTATION.md](PROJECT_DOCUMENTATION.md) y en el [índice de documentos](INDEX.md).

**Revisada el 15/12/2026.** Base backend: `dev` tras integrar el PR #59. Hardware confirmado por el equipo; código FE/BE/ingesta revisado en lectura. Una función implementada o un test exitoso no prueban que esté activada en producción.

| Marca | Cómo leerla |
|---|---|
| **Desplegado / observable** | Respuesta HTTP pública comprobada; el alcance se indica |
| **Implementado, sin desplegar** | Código aislado que la app pública no monta |
| **Laboratorio / TEST_ONLY** | Prueba o referencia, sin garantía productiva |
| **Diseñado / contrato** | Objetivo documentado; se aclara si falta aprobar su integración |
| **Pendiente de decisión** | El equipo todavía debe elegir o autorizar |

El detalle técnico, fuentes y clasificación de las diferencias está en la [matriz FE/BE/IoT](architecture/MATRIZ_ALINEACION_FE_BE_IOT.md). Esta guía puede compartirse para revisión; no activa servicios ni aprueba decisiones pendientes.

## Índice

1. [¿Qué estamos construyendo?](#1-qué-estamos-construyendo)
2. [Los tres repositorios](#2-los-tres-repositorios)
3. [¿Qué hace hoy el backend?](#3-qué-hace-hoy-el-backend)
4. [Conceptos clave, explicados simple](#4-conceptos-clave-explicados-simple)
5. [El camino completo de una medición](#5-el-camino-completo-de-una-medición)
6. [Cada tramo en detalle](#6-cada-tramo-en-detalle)
7. [Cómo se organizan los datos](#7-cómo-se-organizan-los-datos)
8. [Frontend e iot-ingest](#8-frontend-e-iot-ingest)
9. [Qué está desplegado en Vercel](#9-qué-está-desplegado-en-vercel)
10. [Qué ya está decidido](#10-qué-ya-está-decidido)
11. [Qué está implementado y qué no](#11-qué-está-implementado-y-qué-no)
12. [Qué falta, por equipo](#12-qué-falta-por-equipo)
13. [Próximos pasos](#13-próximos-pasos)
14. [Qué necesitamos del equipo (para la reunión)](#14-qué-necesitamos-del-equipo-para-la-reunión)
15. [Puntos todavía por alinear](#15-puntos-todavía-por-alinear)
16. [Glosario](#16-glosario)

---

## 1. ¿Qué estamos construyendo?

Un sistema que **recibe mediciones de sensores ubicados en el campo** (por ejemplo, temperatura y humedad del suelo), **las lleva hasta un servidor, las guarda** y **permite que los usuarios las vean** en una aplicación web.

```text
Sensor CWT-SOIL-NPKPHCTH-S
  ↓ Modbus
LILYGO LoRa ESP32 T3 V1.6.1
  ↓ LoRaWAN
Gateway LoRaWAN → Internet → Network / Application Server
  ↓ integración de aplicación (ubicación pendiente)
MQTT o HTTP (integración pendiente) → be-agro → MongoDB → fe-agro
```

| Bloque | Qué es, en una frase |
|---|---|
| **Sensor** | CWT-SOIL-NPKPHCTH-S, sensor de suelo confirmado |
| **LILYGO** | LoRa ESP32 T3 V1.6.1 confirmada; lee Modbus y envía por LoRaWAN |
| **Gateway** | Gateway LoRaWAN; modelo pendiente, puede limitarse a reenviar al Network Server |
| **Network / Application Server** | Funciones de red y aplicación antes de integrar los datos; proveedor pendiente |
| **Internet / MQTT o HTTP** | Conectividad e integración después del Network Server; elección pendiente |
| **Backend** | El servidor: revisa los mensajes, evita errores y duplicados, y los guarda |
| **Base de datos** | Donde quedan guardadas las mediciones (MongoDB) |
| **Frontend** | La pantalla web que ve el usuario |

> Importante: hoy **no existe todavía** el recorrido completo funcionando con hardware real. Lo que sí existe son las piezas del lado del software, probadas con simulaciones. Más abajo vemos exactamente cuáles.

```mermaid
flowchart LR
  S[CWT-SOIL-NPKPHCTH-S] -->|Modbus| L[LILYGO T3 V1.6.1]
  L -->|LoRaWAN| G[Gateway LoRaWAN]
  G -->|Internet| N[Network / Application Server]
  N --> A[Adaptador de aplicación<br/>ubicación pendiente]
  A -->|MQTT o HTTP<br/>integración pendiente| B[Backend be-agro]
  B --> M[(MongoDB)]
  M --> F[Frontend fe-agro]
```

---

## 2. Los tres repositorios

Un repositorio es una carpeta de código en GitHub. El proyecto tiene tres:

| Repositorio | Para qué sirve | Estado |
|---|---|---|
| `fe-agro` | La interfaz web: dashboard, áreas, sensores, históricos, mapa y alertas | Modo demo con MSW implementado; también hace fetch sin mocks, pero falta integración completa. Variables del deploy no verificadas |
| `be-agro` | Es el **backend principal**: validaciones, identidad de dispositivos, ingesta robusta, reconciliación y contratos con el gateway | Hoy **solo `/health` está publicado**. Mucha lógica está construida y probada, pero todavía sin conectar a la app pública |
| `iot-ingest` | PoC previa de ingesta HTTP hacia MongoDB | Raíz HTTP disponible; composición legacy sin auth y otra protegida aislada en el checkout. No se verificó cuál commit está desplegado |

Cómo se relacionan `iot-ingest` y `be-agro` hoy:

```text
iot-ingest:   ESP32 → MQTT → EMQX → HTTP → iot-ingest → MongoDB
```

`iot-ingest` sirvió para demostrar que el camino completo es posible. `be-agro` busca resolver lo mismo **con más controles**. **Pendiente de definición:** si `iot-ingest` se mantiene separado o si su función se migra a `be-agro`. **PENDING_ARCHITECTURE_DECISION**: mantener, reutilizar o migrar su función; no se decide eliminarla.

---

## 3. ¿Qué hace hoy el backend?

Hay que distinguir dos cosas: **lo que está publicado** y **lo que está construido**.

**Observable hoy:** `GET /health` responde 200 con `{"status":"ok"}` y la raíz responde 404. **Código público actual:** app de health/CORS; no monta login ni negocio, consumidor MQTT o reconciliación.

**Construido y probado, pero todavía sin conectar a la app pública:**

| Capacidad | Qué significa en simple |
|---|---|
| Recibe información | Acepta mensajes que llegan desde el broker MQTT |
| Valida mensajes | Rechaza los que están mal armados o traen campos que no corresponden |
| Identifica dispositivos | Sabe de qué dispositivo viene cada mensaje (y no confía en lo que el mensaje diga de sí mismo) |
| Evita duplicados | Si el mismo mensaje llega dos veces, guarda una sola medición |
| Guarda antes de procesar | Deja una copia del mensaje antes de procesarlo, para no perderlo si algo falla |
| Confirma recepción real | Puede responder "sí, este mensaje quedó guardado" |
| Maneja errores y conflictos | Aparta los mensajes problemáticos (cuarentena) en vez de perderlos o mezclarlos |
| Prepara datos para MongoDB | Convierte los mensajes en mediciones ordenadas |
| Expone una API HTTP | Sesiones, clientes, campos, áreas, sensores y mediciones están implementados y probados, **deshabilitados** en la app pública |

> Lo que el backend **no** hace hoy: la app pública no monta login, worker ni consumidor MQTT; no se inspeccionó infraestructura externa, y el proyecto está marcado como **`productionReady=false`** (todavía no está listo para producción).

---

## 4. Conceptos clave, explicados simple

### MQTT

MQTT es **el mecanismo para enviar mensajes desde los dispositivos hacia el sistema**. Funciona así:

1. Un dispositivo **publica** un mensaje en un "tema" (como dejar una carta en un buzón con etiqueta).
2. Un **broker** recibe el mensaje.
3. El backend (que está atento a esos temas) **lo retira y lo procesa**.

El dispositivo y el backend no necesitan conocerse: los dos hablan solamente con el broker.

### EMQX

EMQX es el broker de referencia del proyecto: una **central de mensajes** que recibe publicaciones y las entrega a quien corresponde. Las campañas de laboratorio usaron 5.8.6 Community; eso no certifica la versión o configuración productiva actual.

```mermaid
flowchart LR
  D[Dispositivo] -->|publica| E[EMQX<br/>central de mensajes]
  E -->|entrega| B[Backend]
```

### Por qué "el broker lo recibió" NO alcanza

En MQTT, cuando el dispositivo manda un mensaje con la opción que usamos (**QoS 1**, "al menos una vez"), el broker contesta con un aviso llamado **PUBACK**. Eso significa:

> "El broker recibió el mensaje."

Pero **no significa**:

> "El backend ya lo guardó."

Entre una cosa y la otra pueden pasar cosas: el broker se reinicia, el backend se cae, el mensaje queda a medio camino. De hecho, en nuestras pruebas con EMQX encontramos un caso en el que el broker confirmaba recibo y después **no entregaba** el mensaje tras un reinicio. Esa limitación del broker no la podemos arreglar desde nuestro lado.

Por eso el sistema suma un segundo paso: la **reconciliación**.

### Reconciliación

Es **preguntarle al backend, después de enviar, si el dato realmente quedó guardado**. Recién con esa respuesta se considera confirmado.

```text
Gateway manda el dato
        ↓
MQTT confirma recepción (el broker lo recibió)
        ↓
Backend procesa y guarda
        ↓
Gateway consulta: "¿quedó guardado el dato X?"
        ↓
Backend confirma que quedó guardado
        ↓
Recién ahí el dato se considera confirmado
```

Las campañas documentadas probaron recuperación, duplicados y eventos que quedan explícitamente sin confirmar. Son **evidencia de laboratorio**, no prueba de que producción esté reconciliando. La adopción productiva sigue pendiente de aprobación.

### Duplicados y `eventId`

En IoT es normal que **un mensaje se mande más de una vez** (por ejemplo, porque no llegó la confirmación y se reintenta). Eso **no debe crear dos mediciones**.

```text
Evento sensor01:123   →  se guarda
Evento sensor01:123   →  (llega de nuevo)  →  se reconoce como el mismo

Resultado: una sola medición.
```

Para lograrlo, cada medición lleva un **`eventId`**: un identificador estable que no cambia en los reintentos. Ejemplo:

```text
sensor01:123
```

Reglas:

- Si el mensaje se reintenta, **usa el mismo `eventId` y el mismo contenido exacto**.
- El backend también calcula una **huella (hash)** del contenido. Una huella es como un "sello" del mensaje: si el contenido cambia aunque sea un poco, el sello cambia.
- Si llega **el mismo `eventId` con contenido distinto**, el backend lo trata como **conflicto** (no lo pisa ni lo mezcla): queda para revisión.

### Durable Inbox (buzón durable del backend)

> Antes de procesar un mensaje, el backend puede dejar una copia guardada de forma segura para no perderlo si ocurre un error o un reinicio.

Eso se llama **Durable Inbox**. Primero se guarda, después se procesa.

### Outbox (bandeja de salida del gateway)

> El gateway conserva los mensajes pendientes hasta recibir confirmación de que llegaron correctamente.

Eso se llama **Outbox**. Si no hay Internet, los mensajes esperan ahí; si la bandeja se llena, el gateway lo dice explícitamente (`OUTBOX_FULL`) en lugar de descartar datos en silencio.

### Resumen de la garantía

| Pieza | Qué garantiza |
|---|---|
| Outbox de aplicación | Conserva pendientes según capacidad y almacenamiento durable; si se llena, rechazo explícito |
| Reintentos con mismo `eventId` | Se puede reenviar sin duplicar |
| Durable Inbox (backend) | Lo recibido queda guardado antes de procesarse |
| Reconciliación | Se confirma de verdad que quedó guardado |

El nombre técnico del modelo es **"al menos una vez + sin duplicados"**. **No prometemos "exactamente una vez"** a nivel de red: lo que logramos es que, aunque llegue más de una vez, quede **una sola medición**.

---

## 5. El camino completo de una medición

Este es el recorrido objetivo con **LoRaWAN decidido**. El sensor, la placa y el mapa Modbus están confirmados; firmware, gateway/NS e integración real aún no están certificados.

```text
CWT → Modbus → LILYGO → LoRaWAN → Gateway → Network/Application Server
  → MQTT o HTTP (integración pendiente) → adaptador de aplicación
  → contrato canónico / backend / Durable Inbox → MongoDB → frontend
```

La ubicación del adaptador/outbox se define cuando existan gateway y plataforma concretos. La referencia BE15-01 conserva el contrato canónico MQTT y la reconciliación; no demuestra que el gateway físico pueda ejecutarlos.

| Confirmación | Qué demuestra | Pendiente |
|---|---|---|
| LoRaWAN MAC ACK | Acuse de red para un confirmed uplink | No prueba almacenamiento durable de aplicación |
| Aceptación Network Server | El servidor de red recibió/procesó según plataforma | No equivale a persistencia del outbox/backend |
| ACK de aplicación, GATEWAY_DURABLY_ACCEPTED | El outbox durable aceptó la responsabilidad | Ubicación, formato y downlink por acordar; ack interno TEST_ONLY no es radio |
| PUBACK MQTT | Broker aceptó el mensaje | No prueba persistencia backend |
| Reconciliación backend | Evidencia durable según BE13/14 | No confundir inbox recibido con procesamiento terminado |

---

## 6. Cada tramo en detalle

### 6.1 Sensor → LILYGO (Modbus)

Sensor confirmado: **CWT-SOIL-NPKPHCTH-S**. El mapa ya fue aportado por hardware:

| Registro | Variable | Conversión | Unidad |
|---|---|---|---|
| 0x0000 | Humedad reportada | raw / 10 | % RH |
| 0x0001 | Temperatura | raw / 10 | °C |
| 0x0002 | EC | raw × 1 | µS/cm |
| 0x0003 | pH | raw / 10 | pH |
| 0x0004 | N | raw × 1 | mg/kg |
| 0x0005 | P | raw × 1 | mg/kg |
| 0x0006 | K | raw × 1 | mg/kg |

Todos uint16 excepto temperatura signed; **Big-Endian confirmado**. Complemento a dos para temperatura es interpretación estándar por validar, no confirmación adicional. Función/baudrate/paridad/sentinelas siguen pendientes. Tabla de rangos y mapping en el [contrato CWT](contracts/SENSOR_CWT_SOIL_NPKPHCTH_S_MODBUS.md), ya integrado en `dev` mediante #59; no es firmware ni captura real.

**Frecuencia:** pruebas cada **5 segundos (TEST/LAB)**; objetivo de campo **15 o 30 minutos**, sin elegir aún.

### 6.2 LILYGO → Gateway (LoRaWAN)

Placa confirmada: **LILYGO LoRa ESP32 T3 V1.6.1**. **LoRaWAN está decidido.** P2P con otra LILYGO queda como antecedente de prueba, no arquitectura objetivo. Región/banda/frecuencia/channel plan siguen pendientes; no asumir US915/AU915/AS923/EU868. Tampoco se presume fuente horaria confiable.

### 6.3 Qué debería mandar la LILYGO

El formato de aplicación sigue **RECOMMENDATION**: `v`, `t`, `s`, `r`, opcionales `b` (boot) y `ts` (hora válida). Ejemplo semántico candidato con nombres del catálogo existente:

```json
{"v":1,"t":"tel","s":15,"r":{"soil_moisture_reported_pct":42.3,"soil_temperature_c":21.7,"conductivity_ds_m":0.86,"soil_ph":6.4}}
```

Catálogo BE04 todavía parcial: estos nombres no aprueban producción. EC de 860 µS/cm equivale a 0.86 dS/m; no se cambia el normalizador para convertir. **N/P/K: PENDING_FIELD_MAPPING**; los campos de nitrato/fósforo disponible/potasio intercambiable existentes no prueban equivalencia con el CWT. Se omiten hasta acordar especie/método/mapping, sin inventar nombres. Humedad reportada no se convierte en VWC por identidad. 200 bytes es límite del parser de laboratorio, no capacidad LoRaWAN confirmada.

Se mantiene **seq de aplicación independiente del Frame Counter**: `nodeKey:seq` o `nodeKey:boot:seq`. Un join puede cambiar sesión/contadores, el contador es finito y un retry de aplicación puede usar otro uplink; persistir Frame Counter no demuestra identidad estable de medición. Retries conservan secuencia/contenido/bytes. Node ID y Frame Counter no volátiles confirmados; tipo de contador MAC/aplicación/ambos: **FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION**. Persistencia de seq/boot y atomicidad ante cortes por validar.

### 6.4 Identidad y unidades

No mandar unidades en Gateway → Backend: el backend resuelve magnitud/unidad por campo desde catálogo. Tampoco IDs de Mongo, tenant ni identidad libre en el JSON. En LoRaWAN el futuro adaptador debe obtener identidad de metadata NS/AS autenticada y registro explícito. **DevEUI → nodeKey** es candidato recomendado, no decisión. JoinEUI/AppEUI no identifica por sí solo al nodo; DevAddr depende de sesión y device name es una etiqueta. Node ID persistente no decide su relación con DevEUI.

### 6.5 Gateway, Network Server e integración

**GATEWAY_MODEL_PENDING**. Multicanal es recomendación; ocho canales no está decidido. El gateway normalmente reenvía al Network Server, que es una pieza explícita de LoRaWAN. ChirpStack, The Things Stack, servidor del fabricante u otro: ninguno elegido.

Opciones pendientes: integración NS/AS por MQTT, webhook HTTP a un adaptador, o plataforma que integre NS/AS/aplicación en el gateway. Todas deben normalizar al Contrato B y respetar identidad, outbox y reconciliación; el sobre del proveedor no cumple automáticamente el contrato backend. No existe endpoint webhook productivo nuevo. El código `scripts/be15-01/` es referencia **TEST_ONLY**, no stack LoRaWAN ni prueba de operación offline del packet forwarder.

### 6.6 Flash y ACK

Hardware confirmó que puede **guardar una lectura en flash mientras falta ACK**: **SUPPORTED_BY_HARDWARE**. Implementación concreta: **PENDING_FIRMWARE_IMPLEMENTATION**. No se conocen buffer, cantidad de eventos, duración, desgaste ni estrategia/atomicidad de persistencia.

LoRaWAN confirmed uplink puede obtener MAC ACK; unconfirmed no lo solicita. Ninguno acredita `GATEWAY_DURABLY_ACCEPTED`. Un ACK de aplicación podría viajar por downlink, con correlación/autenticidad/retry/tiempo de aire por diseñar. No liberar lectura solo por MAC ACK ni por PUBACK. Internet caído puede impedir llegar al NS; no asumir buffering del gateway. Prueba real y transferencia durable de responsabilidad siguen pendientes.

### 6.7 Un gateway con varios sensores

El backend hoy **identifica cada dispositivo por separado**: una conexión MQTT corresponde a un único dispositivo. Por eso, si un gateway atiende varios nodos, **cada nodo necesita su propia identidad lógica MQTT**.

```text
Gateway
├── Nodo A → identidad A
├── Nodo B → identidad B
└── Nodo C → identidad C
```

Esto se llama "Opción 1" en la documentación y **es lo que implementa el código de referencia**. Existe una alternativa de "delegación" (el gateway se identifica con una sola credencial y declara a nombre de quién publica), pero **requiere cambios en el backend y un diseño de seguridad: está documentada y no implementada.**

Consecuencia práctica: **cada nodo debe estar dado de alta en el registro de dispositivos** del backend. Si no, su medición se aparta en cuarentena (`unresolved-device`) en lugar de perderse. La cantidad de nodos por gateway define si la Opción 1 alcanza: **pendiente de definición.**

### 6.8 Datos y unidades

El gateway manda **valores**. El backend tiene un **catálogo** que sabe qué significa cada campo:

```text
soil_temperature_c
   → temperatura de suelo
   → °C
```

Por eso **el gateway no inventa unidades**. Y por eso la lista de campos del catálogo es una pieza importante que hay que aprobar.

Algunas reglas ya fijadas:

- **Nunca se rellena un dato faltante con cero.** Si no hay medición, se indica que falta.
- Se distingue entre medición directa del sensor, estimación del dispositivo, valor calculado y análisis de laboratorio.
- El sensor real CWT tiene registros N/P/K/pH confirmados; método, calibración y equivalencia con laboratorio siguen pendientes. S8 es otra referencia histórica: no mide NPK/pH. Ninguna humedad reportada equivale automáticamente a VWC.

---

## 7. Cómo se organizan los datos

La relación principal:

```text
Cliente
   ↓
Campo
   ↓
Área
   ↓
Dispositivo
   ↓
Mediciones
```

| Nivel | Qué representa |
|---|---|
| **Cliente** | La organización dueña de los datos. Cada usuario pertenece a **un** cliente y solo ve lo suyo |
| **Campo** | Un establecimiento o terreno del cliente |
| **Área** | Una zona dentro de un campo |
| **Dispositivo** | Un sensor/nodo instalado en un área |
| **Mediciones** | Los valores que ese dispositivo fue registrando en el tiempo |

Reglas que conviene conocer:

- Se usan **colecciones normales de MongoDB** (no el formato especial "Time Series") y se **conserva el historial**.
- El backend decide a qué cliente pertenece un dato **con sus propios registros**, nunca con lo que diga el mensaje.
- No se asume que "lote", "campo" y "área" sean lo mismo sin evidencia física y acuerdo.
- Los nombres exactos de tablas y tipos de datos son **propuestas**: la inspección de la base real de Atlas **no pudo hacerse** por falta de acceso autorizado.

---

## 8. Frontend e iot-ingest

### Frontend (`fe-agro`)

La interfaz tiene login, dashboard, áreas, sensores, históricos, mapa, alertas y selector de campo. **Con mocks:** MSW responde con datos de demostración, no mediciones reales. El archivo `.env.example` propone `VITE_USE_MOCKS=true`; solo se activa con ese texto exacto. Si la variable falta, los mocks no se encienden.

**Sin mocks:** el cliente hace pedidos HTTP reales a `VITE_API_BASE_URL` (o `/api/v1`), pero eso todavía no constituye una integración completa. El login manda email/password; Google-demo deja de estar disponible, no se recupera la identidad demo ni se carga el catálogo demo de campos. El backend tiene otro flujo de login implementado, aún sin publicar. El login simulado no prueba autenticación real.

La alerta visual por falta de mediciones corresponde al frontend. Que la web pública responda HTML no demuestra qué datos o variables usa: **DEPLOYMENT_ENV_UNKNOWN**.

### ¿Qué pasa con `iot-ingest`?

Es una PoC previa: puede recibir por HTTP mensajes reenviados desde EMQX y guardarlos en MongoDB. La composición legacy conserva las claves recibidas y agrega fecha de recepción; no normaliza unidades ni autentica la identidad declarada del dispositivo. El checkout auditado también tiene una composición protegida separada, que la app legacy no habilita. No se presupone que ese código local esté publicado.

`ESP32 → EMQX → regla HTTP → iot-ingest → MongoDB` describe ese recorrido previo, no sustituye la arquitectura LoRaWAN objetivo.

**PENDING_ARCHITECTURE_DECISION:** decidir si se mantiene, reutiliza o migra su función. Esta guía no elimina la PoC ni cambia las reglas de EMQX.

---

## 9. Qué está desplegado en Vercel

Disponibilidad pública comprobada por GET el 15/12/2026:

| Parte | URL | Lo que se comprobó |
|---|---|---|
| Frontend | https://fe-agro.vercel.app | 200 HTML; no revela si usa mocks o API real |
| IoT ingest | https://iot-ingest.vercel.app | Raíz 200 con identificación del servicio; no prueba escrituras ni auth |
| Backend | https://be-agro-seven.vercel.app/health | 200, `{"status":"ok"}`; raíz 404 HTML |

No se leyeron variables privadas ni se inspeccionó Mongo o MQTT productivos. El checkout backend público no monta las rutas privadas; sus pruebas aisladas y los previews automáticos no equivalen a activación de negocio.

### API HTTP y procesos MQTT

Un consumidor MQTT necesita gestionar una conexión y su recuperación. Dónde alojar y operar ese proceso, si se autoriza, sigue pendiente. La configuración Vercel del repo no pone en marcha un consumidor. No se presenta una división de hosting como decisión tomada. La PoC recibe HTTP desde EMQX, sin necesitar su propia suscripción MQTT.

---

## 10. Qué ya está decidido

**Acuerdos:** sensor CWT, placa LILYGO T3 V1.6.1 y LoRaWAN; mapa/escala/unidad/tipos/Big-Endian; capacidad de flash, Node ID y Frame Counter persistentes. También capas separadas, aislamiento por cliente, históricos en colecciones normales y ausencia distinta de cero. El formato objetivo de error `{error:{code,message}}` **ya está acordado**; falta migrar runtime y frontend coordinadamente.

**Reglas del código y contratos técnicos:** QoS 1, PUBACK distinto de persistencia backend, identidad verificada por nodo, eventId estable, bytes iguales en retries, inbox/outbox y confirmaciones. Estas reglas se prueban en las composiciones aisladas. **No aprueban por sí solas** la adopción productiva de MQTT o reconciliación, auth, hosting, capacidades y tiempos. Las filas 72/73 de reconciliación siguen como recomendación, sin `DECIDED`.

---

## 11. Qué está implementado y qué no

| Estado | Qué incluye |
|---|---|
| **Desplegado / observable** | Health backend, HTML frontend y raíz de la PoC. Alcance comprobado en la sección 9 |
| **Implementado, sin montar en la app pública** | Google/challenge/sesiones; clientes/campos/áreas/sensores/mediciones; boundary MQTT, inbox y reconciliación |
| **Laboratorio / TEST_ONLY** | Publishers BE14, gateway BE15-01 y campañas Mongo/EMQX locales. No son firmware ni red LoRaWAN reales |
| **Diseñado / contrato** | Integración FE/BE, montaje público de rutas, adaptación de nombres/DTO y formato semántico del nodo; aprobación indicada por cada contrato |
| **Pendiente de decisión** | Gateway/región/NS, transporte e integración, auth/operación, catálogo/métodos, ACK/buffer y adopción productiva de reconciliación |

**Regresión backend del 15/12/2026:** 1299/1299 pruebas y 13/13 escenarios HTTP aprobados, además de build y typecheck. Esas pruebas no certifican una base productiva, un login Google real o el recorrido físico completo.

El hardware está confirmado como capacidad; implementación firmware, cortes de energía, recepción/ACK real y políticas de almacenamiento siguen pendientes. El kit de conformidad sirve para evaluar publishers; no certifica por sí solo el firmware ni la radio.

**Preparación BE15-02:** se agregan puertos y adapters neutrales para Network Server por HTTP/MQTT, sin montarlos en la app pública. La composición de referencia reutiliza el pipeline anterior; ver [arquitectura LoRaWAN](architecture/LORAWAN_INTEGRATION_ARCHITECTURE.md). Gateway, región/channel plan, NS, auth y operación real siguen pendientes.

---

## 12. Qué falta, por equipo

### Hardware

Confirmados sensor/placa/mapa/escalas/unidades/tipos/Big-Endian, LoRaWAN, flash de una lectura, Node ID y Frame Counter persistentes. Falta confirmar región/banda/channel plan, parámetros Modbus/sentinelas y representación signed, intervalo 15 vs 30 min, fuente horaria, tipo de Frame Counter y persistencia propia de seq/boot, buffer/desgaste/cortes y ACK de aplicación.

### Gateway

- Modelo LoRaWAN, NS/AS y su integración MQTT/HTTP.
- Runtime y ubicación del adaptador/outbox, almacenamiento y comportamiento offline/cortes.
- Conectividad, cantidad de nodos, duración offline y provisión de credenciales.
- Prueba LoRaWAN real de recepción, pérdida, join/reinicio, duplicados y ACK.

### Backend

- Revisar contratos y condiciones de activación de login, negocio y mediciones.
- Validar la composición productiva de MongoDB cuando se autorice su integración.
- Acordar la integración FE/BE del login, provisión y activación del flujo implementado.
- Resolver dónde corre el **servicio MQTT persistente** y la reconciliación.
- Credenciales, **límites de uso (rate limits)** y observabilidad.
- Aprobar el catálogo de variables y unidades.
- Decidir qué pasa con `iot-ingest`.

### Frontend

- Completar la integración real antes de desactivar la dependencia de mocks.
- Configurar la dirección real de la API.
- Integrar el **login real** (ver [sección 15](#15-puntos-todavía-por-alinear)).
- Conectar campos, áreas, sensores e históricos al backend.
- Mostrar la alerta por falta de mediciones.

---

## 13. Próximos pasos

Orden sugerido: **definir gateway LoRaWAN real + región/frecuencia/channel plan + Network Server**. Luego elegir ubicación/runtime del adaptador/outbox, auth e identidad, cerrar campos/método, ACK/contadores/buffer y 15 vs 30 min, y ejecutar prueba LoRaWAN real para BE15-02. El mapa Modbus y la placa ya están confirmados. Integración frontend, operación y despliegue siguen sus acuerdos independientes.

---

## 14. Qué necesitamos del equipo (para la reunión)

### Hardware — necesitamos confirmar

- Región/banda/frecuencia/channel plan y versión/clase/activación LoRaWAN.
- Tipo del Frame Counter y relación Node ID/DevEUI; persistencia seq/boot.
- 15 vs 30 min, fuente horaria y parámetros Modbus/sentinelas/signed exacto.
- Buffer/desgaste/atomicidad ante corte, ACK/downlink/reintentos y cantidad/distancia de nodos.

### Gateway — necesitamos definir

- Modelo multicanal (recomendado, sin decidir ocho canales), runtime/conectividad/storage.
- Network/Application Server, integración y ubicación outbox/adaptador.
- Política offline, auth y prueba real.

### Frontend — necesitamos definir

- ¿Cuándo se deja de usar mocks y se apunta a la API real?
- ¿Cómo será el login real? (hoy el frontend y el backend no coinciden; ver sección 15).
- ¿Qué pasa en pantalla cuando un sensor deja de enviar datos?

### Backend — nosotros vamos a

- Publicar la API real por etapas, con autenticación.
- Resolver el servicio persistente para MQTT y reconciliación.
- Dar de alta los nodos en el registro de dispositivos cuando hardware nos pase la lista.
- Cerrar el catálogo de variables junto con hardware.
- Proponer qué hacer con `iot-ingest`.

### Decisiones que son de todo el equipo

- Implementación LoRaWAN y almacenamiento (D1/D10): la placa ya está confirmada; runtime del integrador y storage todavía pendientes.
- Tecnología de autenticación para dispositivos y para usuarios.
- Dónde se aloja el broker y el servicio persistente.
- Cómo se maneja la hora (los dispositivos no tienen reloj propio).

---

## 15. Puntos todavía por alinear

1. **Login.** El frontend manda email/password; el backend implementó Google con challenge, pero no lo publica. El contrato propone cómo integrarlos; el acuerdo final FE/BE y la activación siguen pendientes.
2. **Dirección de la API.** Frontend y contratos apuntan a `/api/v1`. Los tests ya montan auth con ese prefijo; la app pública solo monta health. El montaje de prueba está comprobado y falta componer y habilitar las rutas reales.
3. **Transición de errores.** El objetivo `{error:{code,message}}` está acordado. Hoy el código usa errores legacy (texto en JSON y 404 HTML), y el frontend espera texto. Falta migrarlos juntos; **no queda pendiente aprobar otra vez el formato**.
4. **Datos y nombres.** Catálogo y campos CWT son candidatos; N/P/K siguen sin mapping y pH no está en el tipo de variables del frontend. El DTO genérico implementado de mediciones tampoco es todavía el snapshot de pantalla. La ingesta legacy conserva claves, sin convertirlas en nombres canónicos.
5. **MQTT productivo.** El repo contiene componentes y herramientas probados. La app pública no monta un consumidor. Falta acordar alcance, runtime/operador e integración tras el Network Server.
6. **Reconciliación.** El mecanismo técnico está implementado y probado; la adopción productiva sigue recomendada y pendiente de aprobación. PUBACK no demuestra persistencia backend.
7. **Frontend publicado.** Hay HTML accesible, pero no se conocen las variables de ese build. `.env.example` no prueba configuración de Vercel: `DEPLOYMENT_ENV_UNKNOWN`.

La [matriz de alineación](architecture/MATRIZ_ALINEACION_FE_BE_IOT.md) guarda evidencia y decisiones por tema, separando lo existente, lo diseñado y lo que aún debe decidir el equipo.

---

## 16. Glosario

| Término | En una línea |
|---|---|
| **Backend** | El servidor que valida, guarda y entrega los datos |
| **Frontend** | La pantalla web que ve el usuario |
| **MQTT** | El sistema de mensajes con el que los dispositivos envían datos |
| **EMQX** | El broker MQTT: la central que recibe y entrega mensajes |
| **Broker** | Intermediario que recibe mensajes de quien publica y los entrega a quien está suscripto |
| **QoS 1** | Opción de MQTT: "entregar al menos una vez" |
| **PUBACK** | Aviso del broker: "recibí tu mensaje" (no prueba que el backend lo guardó) |
| **Gateway** | El puente entre las placas del campo e Internet |
| **LoRa** | Radio de largo alcance y bajo consumo |
| **LoRaWAN** | Protocolo de red decidido sobre LoRa; agrega funciones de red/sesión |
| **Network Server** | Gestiona la red LoRaWAN; proveedor pendiente |
| **Frame Counter** | Contador de trama; no se equipara a eventId |
| **Modbus** | Protocolo para leer valores de un sensor industrial |
| **API** | La puerta por la que un programa le pide cosas a otro |
| **MongoDB** | La base de datos donde se guardan las mediciones |
| **EventId** | El identificador estable de una medición, igual en cada reintento |
| **Hash / huella** | Un "sello" calculado del contenido, que cambia si el contenido cambia |
| **ACK** | Confirmación de recibo entre dos partes |
| **Outbox** | La bandeja de salida: guarda lo pendiente hasta que se confirme |
| **Durable Inbox** | El buzón durable del backend: guarda el mensaje antes de procesarlo |
| **Reconciliación** | Preguntar al backend si el dato realmente quedó guardado |
| **Idempotencia** | Repetir una operación no cambia el resultado: dos mensajes iguales dan una medición |
| **Cuarentena** | Lugar donde se aparta un mensaje problemático para revisarlo, sin perderlo |
| **Mock** | Datos simulados para desarrollar sin un backend real |
| **PoC** | Prueba de concepto: una versión temprana para demostrar que una idea funciona |
| **Serverless** | Modelo en el que el código corre solo cuando llega un pedido (como en Vercel) |
| **`TEST_ONLY`** | Marca de código que existe solo para pruebas, no para producción |

---

**Para profundizar:** [Documentación técnica](PROJECT_DOCUMENTATION.md) · [Índice completo](INDEX.md) · [Contrato LILYGO → Gateway](contracts/CONTRATO_BE15_LILYGO_GATEWAY.md) · [Contrato Gateway → Backend](contracts/CONTRATO_BE15_GATEWAY_BACKEND.md) · [Reconciliación E2E](contracts/CONTRATO_BE13_RECONCILIACION_E2E.md) · [Catálogo de variables](CATALOGO_VARIABLES_BE04.md) · [Decisiones humanas pendientes](MATRIZ_DECISIONES_HUMANAS_BE13.md)
