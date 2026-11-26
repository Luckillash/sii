import 'server-only';
import { WebStandardStreamableHTTPServerTransport } from '@modelcontextprotocol/sdk/server/webStandardStreamableHttp.js';
import { MAXIMO_CUERPO_BYTES, RUTA_DOCS_API } from '@/lib/api-publica';
import { URL_PRODUCCION } from '@/lib/sitio';
import { autenticar } from '../api-publica/autenticacion';
import {
  capturarEnSentry,
  type DependenciasApi,
  resolverDependenciasApi,
} from '../api-publica/dependencias';
import type { ClaveAutenticada, RepositorioApi } from '../api-publica/repositorio';
import { CABECERAS_BASE, esErrorApi, respuestaError } from '../api-publica/respuestas';
import { crearServidorMcp } from './servidor';

// Servidor MCP remoto de Boletéame (PLAN-SAAS Fase 15): otra puerta a la MISMA API
// `/api/v1`, para el agente de un cliente (Claude Code, Claude Desktop, Cursor…) con su
// API key. No es un MCP de operación interna.
//
//   index.ts        el POST de `app/api/mcp/route.ts`: autentica, arma el servidor y responde
//   servidor.ts     `McpServer` de la petición: instrucciones, herramientas según alcances,
//                   recurso `boleteame://openapi` y prompt `emitir_boleta`
//   herramientas.ts cada herramienta → la petición interna a `/api/v1` y su manejador
//   adaptador.ts    `Request` interno → `manejarApi` → resultado de la herramienta
//
// Transporte: Streamable HTTP SIN ESTADO (`sessionIdGenerator: undefined`) y respuestas
// JSON (`enableJsonResponse: true`): ni sesiones ni SSE largo, que no calzan con Vercel
// Functions. Cada POST trae su `Authorization: Bearer sk_…`, que se valida ANTES de entrar
// al protocolo con el mismo `autenticar()` de la Fase 11: sin clave, inválida, revocada,
// vencida o con plan sin API → 401/403 con `WWW-Authenticate: Bearer`. Se autentica UNA vez
// por petición: el `repo` que reciben los manejadores trae `autenticar` memorizado, así
// que `manejarApi` no repite la RPC en cada `tools/call` (ni en un lote JSON-RPC).

const WWW_AUTHENTICATE = 'Bearer realm="boleteame"';

/**
 * Tope del cuerpo JSON-RPC: el de la API (256 KB, que vuelve a medir el cuerpo interno) más
 * el sobre del protocolo.
 */
const MAXIMO_CUERPO_MCP = 2 * MAXIMO_CUERPO_BYTES;

/** El repositorio con `autenticar` memorizado: una sola RPC por petición. */
export function memorizarAutenticacion(repo: RepositorioApi): RepositorioApi {
  const memoria = new Map<string, ReturnType<RepositorioApi['autenticar']>>();
  return new Proxy(repo, {
    get(objetivo, propiedad, receptor) {
      if (propiedad !== 'autenticar') return Reflect.get(objetivo, propiedad, receptor);
      return (hash: string) => {
        let r = memoria.get(hash);
        if (!r) {
          r = objetivo.autenticar(hash);
          memoria.set(hash, r);
        }
        return r;
      };
    },
  });
}

function conCabeceras(r: Response, cabeceras: Record<string, string>): Response {
  const h = new Headers(r.headers);
  for (const [k, v] of Object.entries(cabeceras)) h.set(k, v);
  return new Response(r.body, { status: r.status, statusText: r.statusText, headers: h });
}

function errorJsonRpc(status: number, codigo: number, mensaje: string, cabeceras = {}): Response {
  return Response.json(
    { jsonrpc: '2.0', error: { code: codigo, message: mensaje }, id: null },
    { status, headers: { ...CABECERAS_BASE, ...cabeceras } },
  );
}

/** `GET` y `DELETE`: sin SSE ni sesiones que cerrar en un servidor sin estado. */
export function respuestaMetodoNoPermitido(): Response {
  return errorJsonRpc(
    405,
    -32000,
    'Método no permitido: este servidor MCP es sin estado y solo acepta POST.',
    {
      Allow: 'POST',
    },
  );
}

/**
 * `/.well-known/oauth-protected-resource`, `oauth-authorization-server` y
 * `openid-configuration` (con o sin sufijo de ruta, RFC 9728 y RFC 8414): 404 en JSON.
 * Ante el 401 con `WWW-Authenticate: Bearer`, Claude Code intenta descubrir OAuth en esas
 * rutas. Con la página 404 de Next (HTML) mostraba «JSON Parse error: Unrecognized token
 * '<'» (verificado el 2026-11-26), un error que no dice nada al cliente que olvidó la
 * cabecera. Boletéame no usa OAuth (D9): la respuesta dice cómo autenticarse.
 */
export function respuestaSinOAuth(): Response {
  return Response.json(
    {
      error: 'not_found',
      error_description: `Boletéame no usa OAuth: el servidor MCP (${URL_PRODUCCION}/api/mcp) se autentica con una API key en la cabecera Authorization: Bearer sk_test_… o sk_live_…. Crea la clave en Configuración → API y mira ${URL_PRODUCCION}${RUTA_DOCS_API}#mcp.`,
    },
    { status: 404, headers: { ...CABECERAS_BASE } },
  );
}

/** `POST /api/mcp`. */
export async function manejarMcp(
  request: Request,
  dependencias?: Partial<DependenciasApi>,
): Promise<Response> {
  const capturar = dependencias?.capturar ?? capturarEnSentry;
  let deps: DependenciasApi;
  let clave: ClaveAutenticada;
  try {
    const base = resolverDependenciasApi(dependencias);
    deps = { ...base, repo: memorizarAutenticacion(base.repo) };
    clave = await autenticar(request.headers, deps.repo);
  } catch (error) {
    if (esErrorApi(error)) {
      return respuestaError(error.codigo, {
        ...error.opciones,
        cabeceras: { ...error.opciones.cabeceras, 'WWW-Authenticate': WWW_AUTHENTICATE },
      });
    }
    capturar(error, { api_publica_ruta: 'MCP autenticación' });
    return respuestaError('error_interno');
  }

  const servidor = crearServidorMcp(clave, {
    // `autenticar` ya verificó que viene y tiene la forma de una clave.
    autorizacion: request.headers.get('authorization') ?? '',
    origen: new URL(request.url).origin,
    deps,
  });
  const transporte = new WebStandardStreamableHTTPServerTransport({
    sessionIdGenerator: undefined,
    enableJsonResponse: true,
    maxRequestBodySize: MAXIMO_CUERPO_MCP,
  });
  try {
    await servidor.connect(transporte);
    // En modo JSON, `handleRequest` resuelve cuando todas las respuestas están listas.
    const respuesta = await transporte.handleRequest(request);
    return conCabeceras(respuesta, CABECERAS_BASE);
  } catch (error) {
    capturar(error, { api_publica_ruta: 'MCP transporte' });
    return errorJsonRpc(500, -32603, 'Error interno del servidor MCP.');
  } finally {
    await servidor.close().catch(() => undefined);
  }
}
