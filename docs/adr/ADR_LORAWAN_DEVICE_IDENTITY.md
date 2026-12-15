# ADR — Identidad LoRaWAN para BE15-02

15/12/2026. Estado: **RECOMMENDED_DEVICE_IDENTITY**, sujeto a aprobación. Complementa el [ADR de alineación](ADR_BE15_LORAWAN_ALIGNMENT.md) y el [ADR de multiplexación](ADR_BE15_GATEWAY_IDENTITY_MULTIPLEXING.md); no altera el principal→clave técnica→sourceId del backend.

| Candidato | Estabilidad/unicidad | Reset/rejoin | Portabilidad | Seguridad / conclusión |
|---|---|---|---|---|
| DevEUI | Identificador persistente de dispositivo; verificar provisión/duplicados | Normalmente independiente de sesión; comprobar firmware | Buena clave para registro entre proveedores; formato/versiones a normalizar | **Recomendado como entrada del registro**, no como prueba de autenticidad ni igualdad literal con nodeKey |
| JoinEUI/AppEUI | Contexto de join/aplicación, compartible | No identifica por sí solo al nodo | Semántica/versionado por comprobar | No usar como clave única de dispositivo |
| DevAddr | Dirección de sesión, no unicidad global persistente | Puede cambiar/reutilizarse | Débil como identidad de larga duración | No usar como identidad de evento/nodo persistente |
| Device name | Etiqueta administrable | Puede renombrarse | No garantiza estabilidad/unicidad | No autoriza identidad |
| Node ID confirmado persistente | Existe NVM, formato/namespace por confirmar | Falta prueba de cortes/restauración | Requiere provisión/mapping explícito | Alternativa interna soportada sin aprobarla para hardware real |

Conclusión propuesta: `NS principal autenticado + realm + DevEUI → registro autorizado → nodeKey`. Sin coincidencia exacta, `UNKNOWN_DEVICE`; sin verificación, `AUTH_UNVERIFIED`. No inferir identidad desde topic, payload LILYGO, gatewayId o etiqueta. El decoder proveedor deberá normalizar formato EUI antes del DTO (hex minúsculas de 16 caracteres); cambiar solo mayúsculas en transporte no debe crear otro dispositivo por inferencia silenciosa.

La referencia incluye `dev-eui` y `node-id` como tipos internos y bindings sintéticos explícitos. Eso no decide cuál produce hardware ni autoriza delegación MQTT productiva. Un NS compartido no recibe las credenciales de cada nodo por este PR; se conservan las restricciones de Contrato B y reconciliación por principal. Las relaciones cliente/campo/área/dispositivo se validan más abajo con el registry BE13; un mapping de NS no las inventa.

Hardware confirmó Frame Counter persistente, no si es FCntUp MAC, contador de aplicación o ambos: **FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION**. Mantener `seq` de aplicación: `<nodeKey>:<seq>` o `<nodeKey>:<boot>:<seq>`. Rejoin/sesión, restablecimiento de estado, agotamiento y retry de aplicación rompen la equivalencia simple FCnt→eventId. No aceptar wraparound MAC como válido por probar independencia del contador. Persistencia atómica de seq/boot y política de agotamiento siguen pendientes.

Fuentes primarias del protocolo y semánticas de confirmed uplinks están enlazadas en el [ADR previo](ADR_BE15_LORAWAN_ALIGNMENT.md). Estas son recomendaciones técnicas; hace falta evidencia de provisión/firmware y decisión humana antes de activar.
