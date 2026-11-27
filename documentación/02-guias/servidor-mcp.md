---
title: "Servidor MCP"
description: "Fase 15: servidor MCP remoto en /api/mcp para que el agente de un cliente (Claude Code, Claude Desktop, Cursor) emita y consulte boletas con su API key; Streamable HTTP sin estado, autenticación Bearer sk_test_/sk_live_ antes del protocolo, herramientas con paridad a /api/v1 filtradas por alcance, structuredContent e isError con campos, idempotencia con clave_idempotencia, flujo ensayo → confirmación → emisión, descargas XML/PDF, OAuth fuera (D9) y Firewall."
keywords: [Fase 15, MCP, Model Context Protocol, servidor MCP, /api/mcp, Streamable HTTP, sin estado, stateless, 405, McpServer, WebStandardStreamableHTTPServerTransport, "@modelcontextprotocol/sdk", enableJsonResponse, sessionIdGenerator, Authorization, Bearer, sk_test_, sk_live_, WWW-Authenticate, tools/list, tools/call, inputSchema, structuredContent, isError, campos, readOnlyHint, destructiveHint, idempotentHint, documentos_listar, documentos_obtener, documentos_descargar, documentos_emitir, documentos_emitir_lote, folios_obtener, folios_solicitar, envios_obtener, clave_idempotencia, ensayo, idempotencia_en_curso, idempotencia_conflicto, 202 incierto, instructions, manejarApi, adaptador, server/mcp, api_publica_ruta, "MCP <herramienta>", origen api, api_key_id, claude mcp add, Claude Code, Claude Desktop, mcp-remote, Cursor, .mcp.json, OAuth 2.1, conectores de claude.ai, D9, D10, Firewall de Vercel]
related: ["02-guias/api-publica.md", "06-integraciones/overview.md", "06-integraciones/api-keys.md", "07-referencia/trampas-conocidas.md", "01-fundamentos/errores-y-resultados.md", "04-objetos/codigos-y-enumeraciones.md", "02-guias/emision-boletas.md", "02-guias/folios-caf.md"]
source: ["PLAN-SAAS.md Fase 15", "PLAN-SAAS.md D9 y D10", "apps/web/src/app/api/mcp/route.ts", "apps/web/src/server/mcp/", "apps/web/src/server/api-publica/", "apps/web/src/lib/api-publica.ts", "apps/web/src/app/docs/api/page.tsx"]
---

# Servidor MCP

> **Úsalo cuando:** tocas `/api/mcp` o `server/mcp/`, cambias una ruta de `/api/v1` que
> tiene herramienta MCP, o tienes que explicarle a un cliente cómo conectar su agente
> (Claude Code, Claude Desktop, Cursor…) a Boletéame.

**Estado (2026-11-27).** Fase 15 desplegada en *Production* (deploy `e76d85a`, `READY`),
sin migraciones. Humo, regla del Firewall y [criterio de aceptación](#criterio-de-aceptación)
cumplidos el mismo día. El recorrido se hizo con curl usando el mismo JSON-RPC que envía un
cliente MCP.

Después se probó desde Claude Code con `claude mcp add` y una clave de solo lectura.
Conectó, mostró las 5 herramientas de lectura con las `instructions`, y lecturas,
descargas y errores funcionaron. La prueba destapó dos fallas, ya corregidas y desplegadas
(`5fbca26` y `611e31a`, más la migración `0021`):
- los avisos y el XML no llegaban al modelo ([Avisos y
  clientes](#avisos-y-clientes-que-solo-leen-structuredcontent));
- sin clave, el error de conexión era ilegible ([Autenticación](#autenticación)).

Verificado en *Production* el 2026-11-27, con `611e31a` en `READY`: `claude mcp list`
muestra `boleteame-sin-clave` ✘ «Failed to connect — Dynamic Client Registration rejected
(HTTP 404): {"error":"not_found","error_description":"Boletéame no usa OAuth: … Bearer
sk_test_… o sk_live_…»». `boleteame` sigue ✔ Connected. Desde Claude Code,
`documentos_descargar` en formato `xml` del folio 44 le entrega al modelo la descripción, el
XML entero (5123 bytes, con las tildes bien) y el JSON `info`.

### Prueba desde Claude Code (2026-11-26)

- **Configuración:** `claude mcp add --transport http boleteame … --header "Authorization: Bearer
  sk_test_…"` (con una clave de solo lectura) y `boleteame-sin-clave` sin `--header`. La
  clave queda en texto plano en `~/.claude.json` (alcance local), no en `.mcp.json`.
- **`claude mcp list`:** `boleteame` ✔ Connected; `boleteame-sin-clave` ✘ «JSON Parse
  error: Unrecognized token '<'», que viene del descubrimiento de OAuth.
- **Llamadas desde Claude Code**, todas correctas:
  - `folios_obtener` (1 folio, el 45);
  - `documentos_listar` con `origen: api` (folios 44 y 43);
  - `documentos_obtener` y `envios_obtener` (EPR);
  - `documentos_descargar` `pdf_rollo`: Claude Code guarda el recurso embebido como
    archivo `.pdf` local;
  - id inválido → `Error no_encontrado: …` con el JSON.
- **Hallazgo:** en la descarga, Claude Code mostró el recurso y el `structuredContent`, pero
  no el bloque de texto «PDF de la boleta…». Por eso los avisos se pasaron a `avisos_mcp`.

La documentación para los clientes es la sección
[«Usar con agentes (MCP)»](https://boleteame.dev/docs/api#mcp) de la página pública
`/docs/api`; esta guía es la de quien mantiene el código.

## Qué es

Un servidor MCP **remoto** para los **clientes** de Boletéame: el agente del cliente emite y
consulta boletas con su API key, igual que su sistema lo hace con la API REST. No es un MCP
de operación interna (para eso están los MCP `sii`, `supabase` y `vercel` del repo).

**Principio:** el MCP es **otra puerta a la misma API `/api/v1`**, no otra lógica. Cada
herramienta arma un `Request` interno a la ruta equivalente y llama en proceso a
`manejarApi` (los mismos `manejarEmision`, `manejarListado`, `manejarDocumento`,
`manejarArchivo`, `manejarFolios`, `manejarSolicitudFolios`, `manejarEnvio` y `manejarLote`
de `server/api-publica/`). Hereda sin duplicar: autenticación por clave, plan con
`incluye_api`, alcances, idempotencia (`api_idempotencia`), aislamiento por organización,
empresa y ambiente, `CODIGOS_ERROR` y etiquetas de Sentry. Sin migraciones.

Consecuencias:

- Una regla de negocio nueva va en `server/api-publica/`, nunca en `server/mcp/`: así la
  ven las dos puertas.
- Lo emitido por el MCP queda con `origen = 'api'` y `api_key_id`, igual que por la API
  (D10). En Sentry se distingue por la etiqueta `api_publica_ruta` = `MCP <herramienta>`
  (por ejemplo, `MCP documentos_emitir`).
- Paridad: una ruta nueva en `/api/v1` que el agente deba usar necesita su herramienta (y
  una fila en la tabla de [herramientas](#herramientas)).

## Piezas

| Pieza | Dónde | Qué hace |
|---|---|---|
| Ruta | `app/api/mcp/route.ts` | `POST` → `manejarMcp`; `GET` y `DELETE` → 405. `runtime = 'nodejs'`, `dynamic = 'force-dynamic'`, `maxDuration = 300` |
| Entrada | `server/mcp/index.ts` | `manejarMcp`: autentica una vez (con `autenticar` memorizado), arma el servidor y el transporte, responde con `CABECERAS_BASE` (`Cache-Control: no-store`), sin CORS; `respuestaMetodoNoPermitido` |
| Servidor | `server/mcp/servidor.ts` | Un `McpServer` por petición, desde la `ClaveAutenticada`: `instructions`, solo las herramientas de los alcances de la clave, el recurso `boleteame://openapi` y el prompt `emitir_boleta` |
| Herramientas | `server/mcp/herramientas.ts` | Cada herramienta: nombre, descripción, anotaciones, alcance, `inputSchema` y la petición interna a `/api/v1` con su manejador |
| Adaptador | `server/mcp/adaptador.ts` | Herramienta → `Request` interno a `/api/v1` → `manejarApi` → resultado MCP (avisos, `structuredContent`, `isError`, archivos) |
| Esquemas | `server/api-publica/esquemas.ts` | Los `inputSchema` reutilizan los mismos esquemas zod estrictos de la API, más `clave_idempotencia` y `ensayo` |
| Pruebas | `app/api/mcp/route.test.ts`, `server/mcp/*.test.ts` | JSON-RPC al `POST` con `repositorio-memoria.test-util.ts`: autenticación, alcances, lectura, escritura, lote y descargas |
| Dependencia | `@modelcontextprotocol/sdk` `1.32.2` | Directa de `web`, ya en el lockfile con `zod@4.6.7` |

Todos los módulos de `server/mcp/` llevan `server-only`. `/api` ya es prefijo público en
`lib/rutas.ts`, así que `/api/mcp` no pasa por la sesión del panel.

## Endpoint y transporte

- **URL:** `https://boleteame.dev/api/mcp`.
- **Transporte:** *Streamable HTTP* **sin estado** (`WebStandardStreamableHTTPServerTransport`
  con `sessionIdGenerator: undefined` y `enableJsonResponse: true`). Cada `POST` trae un
  mensaje JSON-RPC y recibe la respuesta como JSON: sin sesiones (`Mcp-Session-Id`) ni SSE
  largo, que no calzan con Vercel Functions.
- `GET` (flujo SSE del servidor) y `DELETE` (cerrar sesión) → **405** con `Allow: POST` y un
  error JSON-RPC (`-32000`), como permite la especificación de MCP para un servidor sin
  estado.
- Los clientes que solo hablan el transporte antiguo *HTTP+SSE* (`--transport sse`) no
  funcionan: hay que configurar `http` / *Streamable HTTP*.
- **`maxDuration = 300`**, no 60: una sola ruta atiende todas las herramientas, y dos
  necesitan lo mismo que su ruta de `/api/v1`: `documentos_emitir_lote` (presupuesto de 200 s
  más la última emisión) y `folios_solicitar` (asistente `of_*` del SII, varias peticiones de
  hasta 45 s). Con 60 s el lote se cortaría a mitad y dejaría la clave en curso hasta que
  venza su arriendo. Las lecturas terminan en segundos igual.
- **Tope del cuerpo JSON-RPC: 512 KB** (`maxRequestBodySize` = 2 × `MAXIMO_CUERPO_BYTES`): el
  cuerpo de la API (256 KB, que el manejador vuelve a medir en la petición interna) más el
  sobre del protocolo.
- Un lote JSON-RPC (varios mensajes en un `POST`) autentica una sola vez.

## Autenticación

- `Authorization: Bearer sk_test_…` o `Authorization: Bearer sk_live_…`, con el mismo
  `autenticar()` de la Fase 11 ([API keys](../06-integraciones/api-keys.md)).
- **El ambiente lo fija la clave:** `sk_test_` = certificación, `sk_live_` = producción
  (boletas reales). No hay parámetro para cambiarlo; un `ambiente` distinto en los argumentos
  da `ambiente_no_coincide`, como en la API.
- El plan tiene que incluir API (`planes.incluye_api`); si no, `403 plan_sin_api`.
- Sin clave, o con una inválida, revocada o vencida → **HTTP 401** (`no_autenticado`,
  `clave_invalida`, `clave_revocada`, `clave_vencida`), y con un plan sin API → **403**
  `plan_sin_api`, **antes** de entrar al protocolo. El cuerpo es el JSON de error de la API
  (`{ "error": { "codigo", "mensaje" } }`), no JSON-RPC, y **siempre** lleva
  `WWW-Authenticate: Bearer realm="boleteame"`, también en el 403 `plan_sin_api` (en
  `/api/v1` esa cabecera solo va en los 401). El cliente lo ve como un fallo de conexión, no
  como un error de herramienta.
- Una falla inesperada al autenticar → 500 `error_interno`, a Sentry con
  `api_publica_ruta` = `MCP autenticación`.
- La ruta autentica **una vez** y pasa a `manejarApi` un `repo` con `autenticar` memorizado
  para esa petición (`dependencias.repo` es inyectable): sin una segunda RPC por cada
  `tools/call`.
- La clave nunca va a logs ni a Sentry (`lib/sentry/depurar.ts` ya depura `sk_…`).
- **OAuth 2.1 queda fuera de la fase (D9).** Sin OAuth, Boletéame no aparece como conector
  en claude.ai ni en la sección «Conectores» de Claude Desktop. Hacerlo exige su propio
  diseño: servidor de autorización (Supabase Auth o propio) y mapeo de usuario y
  organización a alcances.
- **Descubrimiento de OAuth → 404 en JSON.** Ante el 401 con `WWW-Authenticate: Bearer`,
  Claude Code busca OAuth en `/.well-known/oauth-protected-resource` (también con el sufijo
  `/api/mcp`, RFC 9728), en `/.well-known/oauth-authorization-server` y en
  `/.well-known/openid-configuration`. Antes recibía la página 404 de Next en HTML y
  `claude mcp list` mostraba «✘ Failed to connect — JSON Parse error: Unrecognized token
  '<'» (verificado el 2026-11-26).
  - Ahora esas rutas (`app/.well-known/<nombre>/[[...ruta]]/route.ts`) responden 404 con
    `{ error: 'not_found', error_description }`, y el texto explica que se usa una API key
    en `Authorization: Bearer` (`respuestaSinOAuth` en `server/mcp/index.ts`).
  - El resto de `/.well-known/*` sigue con la 404 normal.
  - **`/register` también.** Con los metadatos en 404 seguía el «JSON Parse error». El log
    de Claude Code (`claude --debug mcp list`, 2026-11-27) mostró por qué: sin metadatos,
    el SDK toma la raíz como servidor de autorización («authServer:
    https://boleteame.dev/») y hace `POST /register` (registro dinámico, RFC 7591). El
    proxy lo redirigía al login (HTML). Ahora `/register` es una ruta pública exacta
    (`app/register/route.ts`) con el mismo 404 en JSON. Su slug, junto con `authorize`,
    `token` y `oauth`, quedó reservado en `SLUGS_RESERVADOS` y en la base (migración
    `0021_slugs_oauth`).
  - Con eso, `claude mcp list` muestra el texto de `error_description` («Dynamic Client
    Registration rejected (HTTP 404): … Boletéame no usa OAuth…», verificado el
    2026-11-27). Claude Code tapa la clave del ejemplo y recorta la ruta de la URL dentro
    del texto. El JSON que devuelve el servidor viene completo.
  - `.well-known` está fuera de `SLUGS_RESERVADOS`, porque `PATRON_SLUG` no admite el punto
    inicial.

## Herramientas

Paridad con `/api/v1`. **`tools/list` solo muestra las herramientas que permiten los
alcances de la clave**: con una clave de solo `documentos:leer`, el agente ni siquiera ve
`documentos_emitir`. Los `inputSchema` salen de `server/api-publica/esquemas.ts` (mismos
nombres en snake_case que la API).

| Herramienta | Ruta equivalente | Alcance | Anotaciones |
|---|---|---|---|
| `documentos_listar` | `GET /documentos` | `documentos:leer` | `readOnlyHint` |
| `documentos_obtener` | `GET /documentos/{id}` | `documentos:leer` | `readOnlyHint` |
| `documentos_descargar` (`formato`: `xml`, `pdf_carta`, `pdf_rollo`) | `GET /documentos/{id}/xml` o `/pdf` | `documentos:leer` | `readOnlyHint` |
| `documentos_emitir` (`clave_idempotencia` obligatoria, `ensayo`) | `POST /documentos` | `documentos:emitir` | `destructiveHint`, `idempotentHint` |
| `documentos_emitir_lote` | `POST /documentos/lote` | `documentos:emitir` | `destructiveHint` |
| `folios_obtener` | `GET /folios` | `folios:leer` | `readOnlyHint` |
| `folios_solicitar` (`nivel`, `clave_idempotencia` con `timbrar`, `revision_id`) | `POST /folios/solicitudes` | `folios:solicitar` | `destructiveHint` (por `timbrar`) |
| `envios_obtener` | `GET /envios/{id}` | `envios:leer` | `readOnlyHint` |

- Las descripciones de las destructivas le dicen al modelo: primero `ensayo` (o
  `nivel: revision` en folios), mostrar el resumen y pedir confirmación al usuario; ante un
  incierto, reintentar con **la misma** `clave_idempotencia`, nunca con otra.
- `ensayo` en `documentos_emitir` equivale a `POST /documentos?ensayo=1`: valida y resume
  (empresa, totales, folio previsto, avisos) sin folio, red ni filas, y no ocupa la clave de
  idempotencia. Por eso se puede generar la clave antes del ensayo y usar la misma en la
  emisión.
- `documentos_emitir_lote` lleva también su `clave_idempotencia`, que la API exige en el
  lote; la boleta *n* usa `<clave>#<n>`.
- `documentos_listar` acepta el filtro `clave_idempotencia`: así el agente encuentra la
  boleta de una emisión incierta sin emitir otra.
- En las lecturas, un id de otra organización, otra empresa u **otro ambiente** que el de la
  clave responde `no_encontrado` (como error de la herramienta), igual que en la API.
- `certificacion:gestionar` sigue reservado: no hay herramientas de certificación.

### `instructions` del servidor

El servidor entrega en `initialize` unas `instructions` (`instrucciones(clave)`) que el
cliente le pasa al modelo, armadas para la clave de la petición:

- el ambiente lo fija la clave, y dice cuál es el de esta (con una `sk_live_`: boletas
  REALES, que consumen folios y cuota);
- si la clave es de una empresa (se puede omitir `empresa`) o de todas (hay que indicarla);
- montos en pesos chilenos enteros, precio unitario con IVA incluido;
- los estados de la boleta y qué es «Por verificar» (`incierto`, que no se vuelve a emitir);
- ensayar, mostrar el resumen y pedir confirmación antes de emitir; una
  `clave_idempotencia` por operación y, ante un error de red, un 409 o un incierto, repetir
  con la MISMA;
- el enlace a `https://boleteame.dev/docs/api` y al recurso `boleteame://openapi`.

### Recurso y prompt

- **Recurso `boleteame://openapi`** (siempre): la especificación OpenAPI 3.1 de `/api/v1`
  (`ESPECIFICACION_V1` de `lib/openapi-v1.ts`) como `application/json`.
- **Prompt `emitir_boleta`** (solo si la clave tiene `documentos:emitir`): recibe `detalle`
  (qué se vende) y guía al modelo por ensayo, resumen, confirmación y emisión con la misma
  `clave_idempotencia`. Sin ese alcance no se registra ningún prompt y el servidor ni
  declara la capacidad (`prompts/list` → `-32601`).

## Resultados y errores

El adaptador convierte la `Response` de `manejarApi`:

| Respuesta de la API | Resultado MCP |
|---|---|
| 2xx | `structuredContent` = el JSON de la API tal cual, más `avisos_mcp: string[]` si hay avisos; en `content`, los avisos como texto (si hay) y luego el JSON de la API como texto |
| 202 incierto | Resultado **no error** (sin `isError`) con un aviso delante: «Resultado INCIERTO (HTTP 202, «Por verificar»)… No es un error», que pide no reemitir con otra clave, repetir con la misma o consultar con `documentos_obtener` |
| 4xx / 5xx | `isError: true` con `structuredContent: { error: { codigo, mensaje, campos?, documento?, operacion_pendiente_id? } }` (el mismo cuerpo de error de la API) |
| 409 `idempotencia_en_curso` | `isError: true`; el mensaje pide esperar lo que diga `Retry-After` de la API (5 s en `documentos_emitir`, 30 s en el lote y en `folios_solicitar`) y repetir con la **misma** clave |

Los avisos que van como texto antes del JSON: respuesta repetida (`Idempotent-Replayed`:
mismo resultado, sin otro folio), ensayo (mostrar el resumen y pedir confirmación),
revisión de folios (el `revision_id` vale 30 minutos y un solo uso), incierto o sin
respuesta del SII (202, en emisión o en folios) y, en el lote, boletas pendientes,
inciertas o con error.

Los `codigo` son los de `CODIGOS_ERROR` / `MENSAJES_ERROR`
([códigos](../04-objetos/codigos-y-enumeraciones.md#errores-de-la-api-pública-fase-11)),
salvo `archivo_muy_grande`, que es **exclusivo del MCP** (ver [descargas](#descargas)). En los
mensajes, «Idempotency-Key» se reemplaza por «clave_idempotencia», y
`idempotencia_en_curso`, `idempotencia_requerida` e `idempotencia_invalida` tienen un
mensaje propio que habla del argumento. Con `datos_invalidos`, `campos` trae la ruta de cada
campo en snake_case (`lineas.0.precio`): el modelo corrige con eso y vuelve a llamar.

El `content` de un error tiene dos textos: `Error <codigo>: <mensaje>` con una línea
`- <campo>: <mensaje>` por cada campo, y el JSON `{ "error": … }`:

```json
{
  "isError": true,
  "content": [
    { "type": "text", "text": "Error datos_invalidos: …\n- lineas.0.precio: …" },
    { "type": "text", "text": "{\"error\":{\"codigo\":\"datos_invalidos\",…}}" }
  ],
  "structuredContent": {
    "error": {
      "codigo": "datos_invalidos",
      "mensaje": "…",
      "campos": { "lineas.0.precio": "…" }
    }
  }
}
```

### Avisos y clientes que solo leen `structuredContent`

Probando desde Claude Code el 2026-11-26 se vio que, cuando un resultado trae
`structuredContent`, Claude Code le pasa al modelo **solo ese JSON** y descarta los bloques
de texto. En los errores (`isError`) sí muestra el texto. Por eso:

- **Los avisos van también dentro de `structuredContent`**, en `avisos_mcp: string[]`. El
  campo solo aparece si hay avisos, así que una respuesta sin avisos es el JSON de la API sin
  cambios. Con el aviso solo en texto, el modelo no habría visto «Respuesta repetida» ni el
  aviso del 202 incierto de no reemitir con otra clave.
- **Las descargas no llevan `structuredContent`**: el contenido es el archivo (ver
  [Descargas](#descargas)).

Dos casos que **no** pasan por el adaptador y vienen del SDK, con `isError: true` y solo
texto, **sin `structuredContent`**:

- **Argumentos que no calzan con el `inputSchema`** (por ejemplo, `tipo_dte: 33`): el SDK los
  rechaza antes de llamar a la herramienta, con los mensajes de zod en el texto.
- **Una herramienta no registrada** (fuera de los alcances de la clave, o inexistente): el
  texto dice `Tool <nombre> not found`, sin llegar a `manejarApi`.

Una falla del propio adaptador (leer el cuerpo, convertir un archivo) responde
`error_interno` y va a Sentry con `MCP <herramienta>`.


## Idempotencia

La misma de la API ([algoritmo](api-publica.md#idempotencia)); la herramienta solo pasa
`clave_idempotencia` como cabecera `Idempotency-Key` al `Request` interno.

- **`clave_idempotencia` es obligatoria en `documentos_emitir`**: una por boleta (por
  ejemplo, el id de la venta), de 1 a 200 caracteres ASCII visibles.
- **Incierto (202):** no se sabe si el envío llegó al SII. Se reintenta con **la misma**
  clave (devuelve la misma respuesta guardada, sin otro folio) o se revisa con
  `documentos_obtener`. **Nunca con otra clave:** eso emite otra boleta.
- **409 `idempotencia_en_curso`:** otra llamada con la misma clave sigue en curso. Reintentar
  con la misma clave después de lo que diga `Retry-After`: 5 s en `documentos_emitir`
  (arriendo de 120 s), 30 s en `documentos_emitir_lote` y `folios_solicitar` (arriendo de
  330 s).
- **422 `idempotencia_conflicto`:** la misma clave con otra boleta (o con otra empresa o
  ambiente). Se usa una clave nueva para la boleta distinta.
- La respuesta guardada es una foto del momento de la emisión: repetir un 202 devuelve 202
  aunque la boleta ya esté aceptada. El estado actual sale de `documentos_obtener`.

## Flujo recomendado para el agente

1. Si la clave es para todas las empresas, identificar la empresa (RUT o id) y pasarla en
   `empresa`.
2. Generar una `clave_idempotencia` para la venta.
3. `documentos_emitir` con `ensayo: true`: mostrar al usuario empresa, ambiente, tipo,
   líneas, totales y folio previsto.
4. **Pedir confirmación explícita al usuario.**
5. `documentos_emitir` sin `ensayo` y con la **misma** clave.
6. Si responde incierto o se corta la conexión: repetir con la misma clave o consultar con
   `documentos_obtener`; nunca emitir con otra clave.
7. El estado final (aceptado, rechazado) llega con el seguimiento: `documentos_obtener` o
   `envios_obtener` más tarde (o el webhook del sistema del cliente).

Folios: `folios_obtener` para ver lo disponible; `folios_solicitar` con `nivel: ensayo`,
luego `revision` (obligatoria en producción) y `timbrar` con `clave_idempotencia` y el
`revision_id` (en producción, de menos de 30 minutos; si no, `422 revision_requerida`).

## Descargas

`documentos_descargar` con `formato`:

- `xml`: el XML de la API viene en ISO-8859-1 y se decodifica como `latin1` exacto (cada
  byte, un carácter; no con `TextDecoder`, que con esa etiqueta usaría windows-1252). Va como
  texto, precedido de un aviso: sirve para leerlo, pero al guardarlo desde el modelo se
  recodifica, y la firma depende de los bytes exactos. El archivo válido se descarga con
  `GET /documentos/{id}/xml`.
- `pdf_carta` / `pdf_rollo`: el PDF va como recurso embebido (`type: 'resource'`, URI
  `boleteame://documentos/<id>/<formato>`, `application/pdf`) en base64.
- **Sin `structuredContent`.** Los datos del archivo (`objeto: 'archivo'`, `documento_id`,
  `formato`, `nombre`, `tipo_contenido`, `bytes`) van como un bloque de texto JSON en
  `content`. Claude Code, cuando hay `structuredContent`, le pasa al modelo solo ese JSON, y
  el modelo no habría visto el XML. Se verificó el 2026-11-26 y se corrigió el mismo día
  (ver [Avisos y clientes](#avisos-y-clientes-que-solo-leen-structuredcontent)).
- **Tope: 512 KB** por archivo (`MAXIMO_ARCHIVO_BYTES`), medido mientras se lee el stream
  (corta en cuanto lo pasa, o antes si `Content-Length` ya lo pasa). El resultado entra
  entero al contexto del modelo y en base64 pesa un tercio más. Al pasarlo responde
  `isError` con el código **`archivo_muy_grande`**, que **no está en `CODIGOS_ERROR`** (es
  exclusivo del MCP: la API REST no tiene tope de descarga), y el mensaje da la ruta REST
  exacta (`GET /api/v1/documentos/<id>/pdf?formato=…` o `/xml`) para bajarlo con la misma
  API key.

## Lote

`documentos_emitir_lote` = `POST /documentos/lote`: hasta 25 boletas, cada una una emisión
independiente con la clave `<clave>#<n>`. La API no empieza una boleta después de los 200 s y
lo que no alcanza queda `pendiente` (se completa repitiendo el lote con la misma clave). El
presupuesto es el mismo por el MCP, porque `/api/mcp` tiene `maxDuration = 300` como
`/api/v1/documentos/lote`. El resultado avisa en texto cuántas boletas quedaron pendientes,
inciertas o con error, y qué hacer con cada grupo.

## Configurar un cliente

Se crea una API key en Configuración → API (administrador, plan con API). Para probar, una
`sk_test_`; para explorar sin riesgo, una clave solo con alcances de lectura.

**Claude Code:**

```bash
claude mcp add --transport http boleteame https://boleteame.dev/api/mcp \
  --header "Authorization: Bearer sk_test_…"
```

`/mcp` dentro de Claude Code muestra el estado y las herramientas. Con `--scope project` la
configuración va a `.mcp.json`, que se versiona: ahí la clave va por variable de entorno
(`"Authorization": "Bearer ${BOLETEAME_API_KEY}"`), nunca escrita.

**Claude Desktop:** su archivo de configuración no admite cabeceras para un servidor remoto, y
los conectores remotos de la app exigen OAuth (D9). Se usa el puente `mcp-remote` (necesita
Node.js) en `claude_desktop_config.json`, con la cabecera sin espacio después de los dos
puntos y el valor en una variable (los espacios en `args` fallan en algunos sistemas):

```json
{
  "mcpServers": {
    "boleteame": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "https://boleteame.dev/api/mcp",
               "--header", "Authorization:${BOLETEAME_AUTH}"],
      "env": { "BOLETEAME_AUTH": "Bearer sk_test_…" }
    }
  }
}
```

**Cursor:** `~/.cursor/mcp.json` (global) o `.cursor/mcp.json` (proyecto):

```json
{
  "mcpServers": {
    "boleteame": {
      "url": "https://boleteame.dev/api/mcp",
      "headers": { "Authorization": "Bearer ${env:BOLETEAME_API_KEY}" }
    }
  }
}
```

### Probar a mano

```bash
curl -s https://boleteame.dev/api/mcp \
  -H "Authorization: Bearer sk_test_…" \
  -H "Content-Type: application/json" \
  -H "Accept: application/json, text/event-stream" \
  -d '{"jsonrpc":"2.0","id":1,"method":"tools/list"}'
```

Con MCP Inspector en modo CLI:

```bash
npx @modelcontextprotocol/inspector@0.17.2 --cli https://boleteame.dev/api/mcp \
  --transport http --header "Authorization: Bearer sk_test_…" --method tools/list
```

Sin la cabecera `Authorization` responde 401 con el JSON de error de la API; con `GET`, 405.
Los dos comandos se verificaron contra `next start` (2026-11-26, el 401 sin clave). El
Inspector acepta tal cual `--transport http --header …`. Si se copia el ejemplo con el
carácter «…» en vez de la clave real, falla con «Cannot convert argument to a ByteString…
value of 8230». Sin
`--cli`, el Inspector abre su interfaz para recorrer las herramientas (transporte
*Streamable HTTP* y la cabecera `Authorization`).

## Producción

- **Firewall de Vercel:** la regla de la Fase 11 cubre solo `/api/v1/`; las herramientas
  llaman a los manejadores en proceso, sin pasar por `/api/v1`, así que el MCP necesita su
  regla propia para `/api/mcp`. **Configurada el 2026-11-26** con el CLI
  (`vercel firewall rules add` y `vercel firewall publish --confirm-name sii --effects-digest …`):
  «MCP: límite por IP» (`rule_mcp_limite_por_ip_K3V5qE`), ruta que empieza con `/api/mcp`,
  `fixed_window` de 60 s, **120 peticiones por IP**, acción `rate_limit` (429). El Firewall
  quedó con 3 reglas activas. Una petición MCP puede traer varios `tools/call` en un lote
  JSON-RPC y la regla la cuenta como una sola. Igual que en la API, el 429 lo responde Vercel
  antes de la app: no es una respuesta JSON-RPC y el cliente lo verá como un fallo de
  transporte.
- **Sentry:** ya depura `sk_…`; la etiqueta `api_publica_ruta` vale `MCP <herramienta>`.
- **Humo (M6):** `/api/mcp` sin clave → 401; `initialize` y `tools/list` con una clave de
  solo lectura (deben salir solo las herramientas de lectura); sin errores de runtime en
  Vercel.

## Criterio de aceptación

Desde Claude Code, con
`claude mcp add --transport http boleteame https://boleteame.dev/api/mcp --header "Authorization: Bearer sk_test_…"`,
el agente ve solo las herramientas de los alcances de la clave, emite por el MCP una boleta de
certificación que el SII acepta (EPR) y, al repetir con la misma `clave_idempotencia`, recibe
el mismo documento sin usar otro folio. En la base: un solo documento con esa clave,
`origen = 'api'` y la operación con `api_key_id`. Limpieza: revocar la clave.

### Recorrido (2026-11-26)

Cumplido en producción con el OK del usuario, contra la certificación del SII (sin folios de
producción). Deploy `e76d85a`. Organización `servicio`, empresa 20.630.500-2.

1. **Humo sin clave:** `POST /api/mcp` → 401 `no_autenticado` con `WWW-Authenticate: Bearer
   realm="boleteame"` y `no-store`; `GET` y `DELETE` → 405 con `Allow: POST`.
2. **Claves:** las creó el usuario en Configuración → API. Las dos son `sk_test_` de la
   empresa:
   - «API Key 1», de lectura: `documentos:leer`, `folios:leer` y `envios:leer`;
   - «API Key 2», para emitir: `documentos:leer`, `documentos:emitir` y `envios:leer`.

   Se leyeron desde archivos con `curl -H @archivo`, sin pasar por la salida de los comandos.
3. **Lectura (M6):**
   - `initialize` → 200, con las `instructions` de certificación y de una sola empresa;
   - `tools/list` → las 5 herramientas de lectura con `readOnlyHint`;
   - `prompts/list` → `-32601`, porque sin `documentos:emitir` no hay prompt;
   - `tools/call documentos_emitir` → `isError` con `Tool documentos_emitir not found`;
   - `folios_obtener` → CAF 39 de certificación 41–45 con `siguiente_folio` 44.

   Con la clave para emitir, `tools/list` → las 6 herramientas de sus alcances.
4. **Ensayo:** `documentos_emitir` con `ensayo: true` y la clave
   `criterio-fase15-20261126-01`. Devolvió el folio previsto 44 y un total de $1.190, sin
   usar el folio. El usuario confirmó el resumen.
5. **Emisión:** a las 22:09:54 UTC. Boleta 39, folio 44, `enviado`, Track ID 34510506, REC,
   en unos 16 s.
6. **Repetición:** con la misma clave y el mismo cuerpo devolvió el mismo documento y folio,
   con el aviso «Respuesta repetida…». La misma clave con otro cuerpo dio `isError` con
   `idempotencia_conflicto`.
7. **En la base:**
   - 1 documento con esa clave, con `origen = 'api'` y `creado_por` nulo;
   - 1 operación `emitir` `ok`, con `api_key_id` («API Key 2») y `usuario_id` nulo;
   - `api_idempotencia` `terminada` con 201;
   - CAF con `siguiente_folio = 45`, sin folios anulados.
8. **Más lecturas:**
   - `envios_obtener` → OK;
   - `documentos_descargar` `xml` → 5123 bytes de texto con la línea;
   - `pdf_carta` → recurso embebido `application/pdf` de 43.214 bytes, que empieza con `%PDF-`;
   - `documentos_listar` filtrado por `clave_idempotencia` → 1 resultado.
9. **Seguimiento:** la boleta quedó `aceptado` a las 22:15 UTC, con el envío en EPR
   (1 aceptado, 0 rechazos, 0 reparos). Se vio por `documentos_obtener`.
10. Sin errores de runtime en Vercel.
11. **Limpieza:** se borraron los archivos con las claves. Las dos claves las revoca el
    usuario en Configuración → API. Queda 1 folio 39 de certificación (el 45).

Trampas de la fase en [trampas conocidas](../07-referencia/trampas-conocidas.md#servidor-mcp-fase-15).
