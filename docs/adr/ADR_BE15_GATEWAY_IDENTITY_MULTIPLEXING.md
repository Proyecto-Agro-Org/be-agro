# ADR — ¿Puede un gateway publicar eventos de múltiples dispositivos? (BE15-01)

Estado: **PROPUESTA (no `DECIDED`)**. Decisión tomada solo en lo que la evidencia fuerza; la elección entre opciones futuras queda para humanos. `productionReady=false`.

## Actualización LoRaWAN — 14/12/2026

LoRaWAN está **DECIDED**; ver [ADR de alineación](ADR_BE15_LORAWAN_ALIGNMENT.md). El límite 1:1 se mantiene si publica una integración NS/AS. Una conexión compartida del proveedor no autoriza múltiples claves. DevEUI → nodeKey es candidato de registro explícito. Ubicación de publisher/outbox y delegación siguen pendientes; este ADR no obliga al packet forwarder a ejecutar la aplicación.

## 1. Respuesta corta
**Hoy, con el backend actual, NO: un gateway con una única identidad MQTT no puede publicar como varios dispositivos.** La única forma que funciona **sin tocar el backend** es la **Opción 1: una conexión MQTT y un principal por nodo lógico**, que el gateway puede multiplexar *físicamente* (un proceso, N conexiones). Esto corresponde a la variante **A** del enunciado; **B** (un clientId para todo) no funciona y **C** (requiere adaptación) aplica solo si se quiere evitar N conexiones.

## 2. Evidencia (código real, `src/services/mqtt-ingestion-boundary.service.ts`, `verifyDelivery`)
1. El **principal** autenticado por el broker (`authenticatedPrincipalReference`) se verifica (`brokerProvenanceVerifier`).
2. `brokerIdentityMapping.resolve({realm, principalReference})` devuelve **un** `{ sourceId, technicalDeviceKey }`: relación **1 principal ↔ 1 clave técnica ↔ 1 sourceId**.
3. Paso 6: `observed.mqttClientId !== key || !claimsMatch(declared, key)` ⇒ `technical-identity-mismatch` (CRITICAL). La conexión debe usar exactamente la clave que el mapping autoriza, y cualquier `clientid` declarado en el sobre o en el payload (`clientid|clientId|client_id`) debe ser esa clave.
4. `sourceId` sale del mapping, **nunca** del payload ni del topic (el topic es solo ruteo por prefijo).
5. La reconciliación está acotada al principal autenticado `(realm, sourceId, principalReference)`: un principal solo ve sus eventos.
6. Atribución: aguas abajo la medición se resuelve contra el **registro de dispositivos** por `(sourceId, technicalKey)`; si no existe ⇒ cuarentena `unresolved-device` (probado en G23b con nodos sintéticos no registrados: el boundary admite, la atribución cuarentena — no hay pérdida, pero el nodo debe registrarse).
Pruebas: `test/be15-01-gateway.test.js` G23a (un publisher por nodo, solo bajo su clave; un nodo fuera del registro no obtiene publisher) y **G23b contra el boundary real**: con un principal por nodo ambos pasan, cada uno con su propio `sourceId`; con un principal de gateway, publicar el evento del nodo A (`clientid=AGRO-NODE-001`) por la conexión del gateway ⇒ `technical-identity-mismatch`, y tomar prestado el clientId del nodo ⇒ también `technical-identity-mismatch`. Además existe el riesgo opuesto (publicar con el `clientid` del gateway): el evento se **atribuiría al gateway**, colapsando a todos los nodos en un solo dispositivo (mala atribución silenciosa); por eso el gateway **nunca** cambia el `clientid` por el suyo.

## 3. Opciones
| | Opción 1 — una conexión/principal por nodo | Opción 2 — identidad `gateway` + `deviceId` con delegación | Opción 3 — topic por dispositivo + delegación validada por el backend |
|---|---|---|---|
| Cambio de backend | **ninguno** (funciona hoy, probado) | sí: mapping `principal → conjunto autorizado de claves` y verificación `clientid ∈ conjunto`; `sourceId` por dispositivo; reconciliación con ámbito delegado | sí: igual a la 2 más validación topic↔dispositivo (el topic no es autoridad hoy) |
| Conexiones MQTT | N (una por nodo) | 1 | 1 |
| Credenciales | N principales (auth **PENDING**) | 1 credencial de gateway + lista autorizada | 1 + lista |
| Seguridad | aislamiento máximo (un nodo comprometido ⇒ solo ese) | el compromiso del gateway permite suplantar a **todos** sus nodos autorizados | ídem 2; el topic es manipulable |
| Costo en el gateway | memoria/sockets/keep-alive ×N | mínimo | mínimo |
| Riesgo | N pequeño (decenas) es razonable; cientos no | requiere diseño de seguridad y migración | el más frágil |
| Estado | **recomendada para empezar** (RECOMMENDATION) | solo con diseño aprobado | no recomendada |

## 4. Requisitos de seguridad (independientes de la opción)
El gateway **no puede** publicar como un dispositivo arbitrario: necesita una lista `gateway → nodos autorizados` (`NodeRegistry`, implementada) y, en la Opción 2/3, el backend debe imponer la misma lista (hoy no existe). La autenticación (MQTT y HTTP) sigue `BLOCKED_BY_POLICY`: **no se eligió**.

## 5. Decisión de BE15-01
- Se documenta la incompatibilidad con la multiplexación de una sola identidad y **no se modifica el backend**.
- La implementación del gateway adopta la **Opción 1** como política del código (`createGatewayPublishers`: un publisher/outbox/conexión por nodo autorizado; `NODE_NOT_AUTHORIZED` para el resto).
- La Opción 2 queda como diseño futuro **condicionado** a: número real de nodos por gateway, capacidad del modelo de gateway elegido y aprobación de seguridad.

## 6. Preguntas abiertas para decidir
1) cuántos nodos por gateway (si son pocos, la Opción 1 alcanza); 2) límites de conexiones/credenciales del broker y del gateway; 3) auth MQTT elegida (determina el costo de N credenciales); 4) quién registra cada nodo en el device registry y su ventana de asociación.
