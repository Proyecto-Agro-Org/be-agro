# BE15-02 — Gateway requerido y matriz de pendientes

No es una selección de producto. **Gateway + región/channel plan + Network Server** son las primeras decisiones para pasar del harness a evidencia real. El resto de las condiciones no se da por resuelto al elegir esos tres.

## Datos a entregar por hardware/plataforma

- [ ] Marca/modelo y revisión del gateway LoRaWAN; ficha técnica sanitizada.
- [ ] Chipset/concentrator, cantidad de canales y capacidades simultáneas. Multicanal recomendado; ocho canales no decidido.
- [ ] Firmware/OS/runtime, versión y capacidad para aplicación local si se propone alojar outbox ahí.
- [ ] Packet forwarder / Basics Station / protocolo IP y compatibilidad con Network Server.
- [ ] Conectividad Ethernet/WiFi/4G, comportamiento ante desconexión y cortes de energía.
- [ ] Región, banda/frecuencia y channel plan, compatibles con placa/gateway/antena y normativa aplicable. No hay default regional.
- [ ] Network/Application Server compatible, versión, modo local/cloud y propietario operativo.
- [ ] Versión LoRaWAN, activación/clase/FPort, payload máximo por data rate, fuente horaria y cadence 15 vs 30 min.
- [ ] Formato/namespace Node ID, DevEUI y Frame Counter; confirmar si es FCntUp, secuencia de aplicación o ambos.
- [ ] Muestras sanitizadas de uplink/join/retry/multi-gateway y errores, sin claves ni credenciales.
- [ ] Buffer flash (una lectura confirmada como capacidad), máximo, atomicidad, desgaste, duración offline y saturación.
- [ ] Alcance, distancias/cantidad de nodos, pérdida, retry y downlink/ACK medidos.

## Matriz de decisiones

| ID / estado | Qué falta | Evidencia para cerrar |
|---|---|---|
| GATEWAY_MODEL_PENDING | Modelo, canales, runtime/concentrator/forwarder | Ficha y compatibilidad real; no recomendación convertida en compra |
| LORAWAN_REGION_PENDING | Región/banda/frecuencia/channel plan | Confirmación hardware; no US915/AU915/AS923/EU868 inferidos |
| NETWORK_SERVER_PENDING | Proveedor/plataforma/versión | Selección humana y prueba con gateway elegido |
| NETWORK_SERVER_TRANSPORT_PENDING | MQTT o HTTP; decoder de proveedor | Envelope y encoding, schema/versiones/FPort, reintentos y metadata observada |
| PERSISTENT_IOT_RUNTIME | Hosting/operador y ciclo de vida MQTT/worker/reconciliación | Composición persistente supervisada, recovery y backlog/capacidad; no loop de laboratorio |
| NETWORK_SERVER_AUTH_PENDING | API key/Bearer/mTLS/signed webhook, confianza broker/ACL | Verifier real ligado a bytes/contexto, replay y rotación/provisión; sin compartir credenciales de nodo |
| RECOMMENDED_DEVICE_IDENTITY | DevEUI→nodeKey candidato; Node ID/formato | Provisión, unicidad, namespace, registry y aprobación. No `DECIDED` |
| FRAME_COUNTER_TYPE_NEEDS_CONFIRMATION | FCntUp MAC, app o ambos | Firmware/stack y prueba reinicio/rejoin; secuencia propia/boot no reutilizados |
| APPLICATION_ACK_POLICY_PENDING | Confirmación que permite borrar flash | Semántica durable, correlación/auth del downlink, retry y prueba de corte; no MAC ACK=backend |
| PENDING_FIELD_MAPPING | Catálogo/método N/P/K; demás campos candidatos | IoT/Agronomía/BE; mantener especie/fracción/calibración; sin aliases inventados |
| OUTBOX_STORAGE_POLICY_PENDING | Ubicación/storage/retención/buffer/retry | Prueba de energía/offline/recuperación, concurrencia/escalado/atomicidad; los parámetros del harness no son productivos |
| PENDING_ARCHITECTURE_DECISION | Mantener/reutilizar/migrar iot-ingest | Acuerdo separado; no mover código ni cambiar EMQX aquí |
| PHYSICAL_LORAWAN_TEST_PENDING | Recorrido real y pertenencia a entidad | Uplink→inbox→proceso→reconciliación, errores/cruces/retries/multi-gateway; no inferir del harness |

## Condición de activación

Antes de un endpoint público o consumidor real: resolver decisiones aplicables, proveer verifier/decoder/mapping/storage reales, preservar scope por entidad en backend, aprobar auth de publishers/reconciliación, verificar límites y prácticas operativas, y repetir campaña con hardware. `productionReady=false`; no se completa BE15-02 ni casillas del plan por abrir un PR de preparación.
