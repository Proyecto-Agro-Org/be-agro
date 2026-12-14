# ADR BE15 — Alineación con hardware real y LoRaWAN

14/12/2026. **LoRaWAN DECIDED** por confirmación del equipo transmitida en la consigna. Sensor CWT-SOIL-NPKPHCTH-S y placa LILYGO LoRa ESP32 T3 V1.6.1 confirmados. Resto de decisiones indicado individualmente; BE15-02 no implementado, `productionReady=false`.

## Arquitectura objetivo y límite de BE15-01

```text
CWT-SOIL-NPKPHCTH-S → Modbus → LILYGO T3 V1.6.1
  → LoRaWAN → Gateway LoRaWAN → Internet → Network Server
  → integración de aplicación / adaptador → MQTT / backend → MongoDB → frontend
```

El gateway LoRaWAN normalmente reenvía paquetes al Network Server; no se presupone que decodifique JSON ni publique eventos del backend. La capa de aplicación puede incluir un Application Server que descifre/decodifique el payload antes del adaptador. La ubicación del normalizador y del outbox de BE15-01 **está pendiente**: gateway con capacidad de aplicación, servidor de integración o componente backend aislado. Un packet forwarder por sí solo no implementa esas funciones.

La ruta `LILYGO → Gateway → MQTT → be-agro` solo encaja si una plataforma integra también las funciones de Network/Application Server y el adaptador; no elimina sus responsabilidades. P2P con otra LILYGO queda como alternativa histórica/de prueba, descartada como objetivo. El parser/normalizador de `scripts/be15-01/` sigue siendo una referencia `TEST_ONLY` independiente de transporte; no es un gateway LoRaWAN operativo.

## LoRaWAN transport integration options

| Opción | Qué falta acordar | Compatibilidad BE15-01 |
|---|---|---|
| Network/Application Server → MQTT → adaptador → MQTT canónico | Broker/sobre/decoder, identidad autenticada y lugar de outbox | Puede conservar Contrato B después de normalizar; el sobre del proveedor no es el evento canónico |
| Network/Application Server → webhook HTTP → adaptador → MQTT canónico | Auth webhook, replay/dedup, ACK durable HTTP, runtime | No existe endpoint productivo nuevo autorizado; preserva Contrato B aguas abajo |
| Plataforma integrada en gateway → adaptador → MQTT canónico | Evidencia de funciones NS/AS, storage y runtime reales | Viable solo si hardware/plataforma lo soportan; no se presume |

ChirpStack, The Things Stack, servidor del fabricante u otra opción: **ninguno elegido**. Tampoco se aprueba ingesta HTTP directa en be-agro: requeriría contrato, trust boundary y pruebas propios. No reenviar ciegamente un sobre proveedor al parser actual. Un NS compartido con una única identidad MQTT no satisface automáticamente el mapping 1:1 del backend; siguen vigentes el [ADR de identidad](ADR_BE15_GATEWAY_IDENTITY_MULTIPLEXING.md) y la reconciliación por principal. No se modifican BE13/BE14 ni BE15-01.

## Identidad LoRaWAN → nodeKey

| Identificador | Evaluación |
|---|---|
| DevEUI | Candidato recomendado a clave de un registro explícito `DevEUI → nodeKey`; verificar provisión, unicidad y formato. No se decide igualdad literal |
| JoinEUI / AppEUI | Identifica contexto de join/aplicación; no identifica individualmente una medición ni sustituye nodeKey |
| DevAddr | Dirección de sesión; puede cambiar/reutilizarse. No usar como identidad persistente de dispositivo |
| Device name | Etiqueta administrable; no autoridad de identidad |
| Node ID persistente confirmado | Relación con DevEUI y nodeKey pendiente; persistencia no demuestra autenticidad |

La identidad del futuro adaptador debe venir de metadata validada de una integración autenticada NS/AS y de un registro autorizado, nunca de un campo libre del JSON, del topic ni del emisor de radio sin verificar. No se presume que el `senderId` sintético de BE15-01 ya sea DevEUI. El mapping backend principal ↔ nodeKey ↔ sourceId y el device registry siguen siendo necesarios; tenant/relaciones se resuelven en backend.

## eventId vs Frame Counter

**Conclusión: mantener `seq` de aplicación independiente**, sin cambiar el contrato `<nodeKey>:<seq>` / `<nodeKey>:<boot>:<seq>`. Persistir Node ID y Frame Counter está confirmado; su tipo sigue `FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION`. No demuestra persistencia de `s` ni de `b`.

| Situación | Riesgo de usar solo FCnt como eventId |
|---|---|
| Reset/reinicio | Verificar restauración atómica de sesión/contador; no basta saber que existe flash |
| Join/reset de sesión | Un join puede reiniciar contadores; `(nodeKey, FCntUp)` puede repetirse entre sesiones |
| Persistencia | La persistencia MAC evita reutilización dentro de sesión, pero no define identidad del evento de aplicación |
| Wraparound | Contador finito; no permitir wrap/reutilización bajo las mismas claves de sesión; debe acordarse transición antes de agotamiento |
| Retransmisión MAC | Puede reutilizar FCnt para la misma trama; deduplicación de red no equivale a confirmación durable de aplicación |
| Retry de aplicación | La misma medición puede reenviarse en un uplink nuevo con otro FCnt; cambiar eventId crearía otra medición |
| Uplinks distintos | Tramas MAC/control y mediciones no tienen relación 1:1 garantizada |

Usar FCnt requeriría evidencia de versión/semántica de uplink y sesión, namespace persistente entre joins, correlación de retries de aplicación y agotamiento; no está disponible. Puede ser metadata técnica local futura, no se agrega al sobre cerrado del backend. Para `s` propio se necesita persistencia que impida reutilización o `b` persistente monotónico con secuencia por arranque; ambos deben sobrevivir cortes/rollback y no agotarse silenciosamente. Un retry conserva `(b,s)` y contenido, incluso si cambia sesión/FCnt. El outbox conserva bytes/hash exactos. Esta recomendación no implementa firmware ni aprueba política de flash.

## Cuatro confirmaciones diferentes

| Evidencia | Qué demuestra | ¿Libera la lectura pendiente? |
|---|---|---|
| LoRaWAN MAC ACK de confirmed uplink | Acuse de la capa de red mediante downlink; comportamiento según versión | No demuestra outbox/inbox durable |
| Aceptación NS/AS / entrega a integración | Red recibió/procesó o entregó un evento según proveedor | No, salvo contrato durable de aplicación explícito aún pendiente |
| `GATEWAY_DURABLY_ACCEPTED` | En BE15-01, outbox de aplicación persistido (`ack=true` interno) | Solo bajo acuerdo de transferencia de responsabilidad y mecanismo de ACK de aplicación |
| Reconciliación backend | `received-durable`, `processed` o `duplicate-confirmed` según BE13/14 | Confirma al publisher según contrato vigente; no confundir persistencia inbox con procesamiento terminado |

Unconfirmed uplink no solicita MAC ACK; confirmed uplink sí, pero **no sustituye `GATEWAY_DURABLY_ACCEPTED`**. Downlink es el canal posible para un ACK de aplicación, cuyo formato/correlación/autenticidad/reintentos/costo de aire deben diseñarse. No se elige confirmed/unconfirmed ni clase del nodo. El significado histórico de `GATEWAY_DURABLY_ACCEPTED` debe conservarse o renegociarse si el outbox reside fuera del gateway; no renombrarlo como éxito del NS.

Si el gateway es solo forwarder y pierde Internet, no asumir que acumula uplinks ni que el nodo recibió un ACK durable. La flash de la LILYGO soporta retener una lectura, pero buffer/implementación y prueba de corte siguen pendientes. No hay garantía E2E física certificada.

## Evidencia técnica externa y alcance

Consultada el 14/12/2026; describe protocolo, no confirma configuración del equipo. La elección de mantener secuencia propia y ubicar un adaptador es análisis de esta entrega.

- [Arquitectura The Things Stack](https://www.thethingsindustries.com/docs/concepts/architecture/): separación gateway/red/aplicación.
- [LoRaWAN 1.1, LoRa Alliance](https://lora-alliance.org/wp-content/uploads/2020/11/lorawantm_specification_-v1.1.pdf): contadores por sesión, retransmisión y no reutilización con mismas claves; no implica que hardware use 1.1.
- [Confirmed uplinks, The Things Stack](https://www.thethingsindustries.com/docs/hardware/devices/concepts/confirmed-uplinks-behavior/): variaciones según versión y reuso del contador en retransmisiones.
- [Addressing and activation, The Things Network](https://www.thethingsnetwork.org/docs/lorawan/addressing/index.html): DevEUI, AppEUI y DevAddr.

Siguiente bloqueo: `GATEWAY_MODEL_PENDING` + región/frecuencia/channel plan + Network Server. Luego auth, runtime/outbox/identidad/ACK, mapping de campos y prueba LoRaWAN real. No se instala ni configura infraestructura.
