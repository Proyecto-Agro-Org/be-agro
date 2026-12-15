# be-agro API

API Express/TypeScript del proyecto Agro, preparada para Vercel. Hoy expone `GET /health`; el resto de la infraestructura (validación, sesiones, clientes/campos/áreas, sensores, mediciones, ingesta IoT) está implementada y probada de forma **aislada, sin montarse en la app pública**. `productionReady=false`.

## Documentación

La documentación técnica consolidada del proyecto se encuentra en:

- [Guía general del backend y la arquitectura](docs/GUIA_GENERAL_BACKEND_Y_ARQUITECTURA.md) — guía sencilla para entender la arquitectura general del proyecto.
- [Documentación técnica](docs/PROJECT_DOCUMENTATION.md) — estado vigente, arquitectura, contratos, decisiones y pendientes.
- [Matriz de alineación FE/BE/IoT](docs/architecture/MATRIZ_ALINEACION_FE_BE_IOT.md) — diferencias verificadas, contratos y decisiones pendientes.
- [Índice de documentos](docs/INDEX.md) — listado completo de contratos, ADR, matrices, runbooks, plantillas e informes históricos.
- [AGENTS.md](AGENTS.md) — reglas para agentes y contribuciones.

## Local development

```bash
npm ci
npm run dev
```

`npm run dev` builds the application and watches the generated JavaScript.
In a second terminal, run the TypeScript compiler in watch mode:

```bash
npm run dev:build
```

Both terminals are needed to rebuild and restart after editing TypeScript.
A compiler error can leave the last successful build running: a health response
does not prove the current source compiled. Restart explicitly after changing
`.env`. The API runs at `http://localhost:3000` by default. Check it with:

```bash
curl http://localhost:3000/health
```

Expected response:

```json
{"status":"ok"}
```

## CORS

Copy `.env.example` to `.env` and set the frontend origins that may call the
API from a browser:

```env
CORS_ORIGINS=http://localhost:5173,https://app.example.com
```

Origin matching is exact. Requests without an `Origin` header, such as curl or
server-to-server requests, remain allowed. You can use `CORS_ORIGINS=*` for a
fully public API, although explicit origins are safer for production.

CORS no autentica usuarios ni limita datos por cliente. El servidor actual no
configura `credentials`; su rechazo usa HTTP 403 con `{ "error": "Origin not
allowed by CORS" }`. El formato objetivo de errores y la sesión real requieren
el cambio coordinado previsto en la especificación.

On Vercel, add `CORS_ORIGINS` under **Project Settings → Environment
Variables** for Production, Preview, and Development as needed, then redeploy.

## Tests

```bash
npm run typecheck
npm test
```

`npm test` builds first and runs the existing five regression tests plus
HTTP/startup/environment cases against `dist/src/app.js`, using synthetic inputs
and ephemeral ports. Node discovers all test files automatically, including the
independent app/CORS configuration regression in `test/app-isolation.test.js`.
No Atlas or production credentials are required. Temporary
`.env` fixtures are created outside the project; the project's environment is
not edited by tests.

## Build and local production startup

```bash
npm run build
npm start
```

`tsc` emits `dist/src/app.js` and `dist/scripts/start.js`. `npm start` runs only
JavaScript and expects a successful build; TypeScript and its declarations are
development dependencies. `dist/` stays untracked. A clean acceptance build must
not rely on output left by an earlier build, because `noEmitOnError` does not
remove stale files.

`src/app.ts` exports the factory and default Express app without listening.
`scripts/start.ts` is the local listener, preserving PORT parsing and the optional
Node `.env` loader. Imports keep `.js` extensions for the compiled ESM layout.

## Vercel compatibility — Preview pending

The planned Express entry is now `src/app.ts`, with its default export and direct
Express import. The existing `vercel.json` remains unchanged (`framework: express`,
`fluid: true`). Keep the repository root and do not configure `dist/` as a static
output directory or assume Vercel starts the local listener via `npm start`.

Local compilation and tests do not validate the deployed platform. A separately
authorized Preview must confirm effective Node/build/install settings, source
entry detection and HTTP/CORS behavior before integration. No deploy or platform
configuration change was performed as part of the local migration. Publishing
a branch can trigger automatic Vercel deployments; review and authorize that
effect before a future push. Production promotion is outside this task.
