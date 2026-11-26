import 'server-only';
import { LATEST_PROTOCOL_VERSION } from '@modelcontextprotocol/sdk/types.js';
import type { DependenciasApi } from '../api-publica/dependencias';
import { CLAVE_TEST } from '../api-publica/repositorio-memoria.test-util';
import { manejarMcp } from './index';

// Cliente JSON-RPC mínimo para las pruebas del servidor MCP (PLAN-SAAS Fase 15): arma el
// POST que mandaría un cliente MCP por Streamable HTTP y lo pasa a `manejarMcp` con las
// dependencias en memoria (`repositorio-memoria.test-util.ts`). Nada sale a la red.

export interface RespuestaRpc {
  status: number;
  cabeceras: Headers;
  // biome-ignore lint/suspicious/noExplicitAny: el JSON de la respuesta se revisa en cada prueba.
  cuerpo: any;
}

export function peticionMcp(
  mensaje: unknown,
  opciones: { clave?: string | null; cabeceras?: Record<string, string> } = {},
): Request {
  const clave = opciones.clave === undefined ? CLAVE_TEST : opciones.clave;
  return new Request('https://boleteame.dev/api/mcp', {
    method: 'POST',
    headers: {
      'content-type': 'application/json',
      accept: 'application/json, text/event-stream',
      'mcp-protocol-version': LATEST_PROTOCOL_VERSION,
      ...(clave !== null ? { authorization: `Bearer ${clave}` } : {}),
      ...opciones.cabeceras,
    },
    body: JSON.stringify(mensaje),
  });
}

let siguienteId = 1;

/** Envía un método JSON-RPC y devuelve la respuesta HTTP con su cuerpo. */
export async function rpc(
  deps: Partial<DependenciasApi>,
  metodo: string,
  params: Record<string, unknown> = {},
  opciones: { clave?: string | null } = {},
): Promise<RespuestaRpc> {
  const r = await manejarMcp(
    peticionMcp({ jsonrpc: '2.0', id: siguienteId++, method: metodo, params }, opciones),
    deps,
  );
  const texto = await r.text();
  return { status: r.status, cabeceras: r.headers, cuerpo: texto ? JSON.parse(texto) : null };
}

/** `tools/call` y su `result` (falla si la respuesta JSON-RPC es un error del protocolo). */
export async function llamar(
  deps: Partial<DependenciasApi>,
  nombre: string,
  args: Record<string, unknown>,
  opciones: { clave?: string | null } = {},
  // biome-ignore lint/suspicious/noExplicitAny: el resultado se revisa en cada prueba.
): Promise<any> {
  const r = await rpc(deps, 'tools/call', { name: nombre, arguments: args }, opciones);
  if (r.status !== 200 || !r.cuerpo?.result) {
    throw new Error(`tools/call ${nombre}: HTTP ${r.status} ${JSON.stringify(r.cuerpo)}`);
  }
  return r.cuerpo.result;
}

/** El texto de todos los bloques `text` de un resultado. */
// biome-ignore lint/suspicious/noExplicitAny: resultado de una herramienta.
export function textoDe(resultado: any): string {
  return (resultado.content as { type: string; text?: string }[])
    .filter((c) => c.type === 'text')
    .map((c) => c.text)
    .join('\n');
}
