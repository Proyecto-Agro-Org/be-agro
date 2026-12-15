# BE15-02 — Evidencia del ingress neutral

`test/be15-02-lorawan.test.js` y simulador `test-support/be15-02-network-server-rig.js`. Fixtures `lorawan-uplink-{valid,duplicate,conflict,multigateway,unknown-device}.json`: envelope neutral **sintético**, no formato de proveedor. No hay gateway/NS/broker/Mongo real en esta campaña. Stores de memoria y autoridades sintéticas no acreditan durabilidad física ni verificación de hardware.

| Test | Comportamiento verificado |
|---|---|
| LW01 | JSON LILYGO existente → normalizador/outbox BE15/BE14; admisión nunca confirma backend |
| LW02 | Retry, otro gateway, RF y FCnt distintos conservan ID/bytes/hash |
| LW03 | Mismo seq con otras lecturas ⇒ conflicto, original intacto |
| LW04 | Nodo desconocido o NS no autenticado ⇒ ningún publisher creado |
| LW05 | Envelope/payload/identidad/base64/campos secretos o tenant inválidos rechazados |
| LW06 | Seq/boot gobiernan eventId; FCnt fuera de orden/reset no lo reemplaza |
| LW07 | Funciones reales boundary→inbox→proceso→reconciliación sobre stores sintéticos; una medición |
| LW08 | PUBACK sin delivery nunca confirma; retries con bytes idénticos, timeout observable |
| LW09 | Reinicio del componente con mismo store simulado conserva bytes/dedup y reanuda |
| LW10 | Suscripción MQTT explícita, retained/topic bloqueados, lifecycle start/stop |
| LW11 | HTTP real local: 202/200/400-series seguros y límite del body, factory aislada |
| LW12 | App pública no monta webhook; body verified=true no autoriza |
| LW13 | Verifier/mapping con realm/principal/fingerprint equivocados fallan cerrados |
| LW14 | Timeout sin cupos infinitos: dependencia colgada conserva cupo hasta terminar |
| LW15 | Métricas diferencian durable/processed/quarantine/pending |
| LW16 | Fingerprint de autenticación liga bytes/contexto/transporte |
| LW17 | Timestamp declarado cambiado ⇒ conflicto; receive-time/RF no cambian bytes |
| LW18 | Fallos de dependencia seguros; fallo de métrica no altera aceptación |
| LW19 | Outbox heredado lleno ⇒ rechazo explícito sin promesa durable |
| LW20 | HTTP y MQTT convergen en el mismo evento canónico |
| LW21 | Mapping NS no evita cuarentena si falta device registry backend |
| LW22 | Límites de envelope/payload/metadata y NPK no mapeado antes de publicar |
| LW23 | Observaciones concurrentes del mismo evento ⇒ una entrada |

Se ejecutan también regresión BE15-01 y mutantes existentes por el cambio de comparación del timestamp declarado, además de la suite completa y HTTP BE10. No se añaden dependencias ni se modifica la app pública. OpenAPI de la factory es referencia TEST_ONLY, no certificación de compatibilidad con un NS real.

Pendientes de validación física/productiva: signed Modbus exacto, RF/cobertura/aire/región/data rate, join/rejoin/reset MAC, identidad/provisión, auth real, subscriber MQTT real/ACK/redelivery, storage durable/múltiples instancias, cortes/offline/buffer, downlink y política de liberar flash. No se marca ninguna de estas pruebas como ejecutada.
