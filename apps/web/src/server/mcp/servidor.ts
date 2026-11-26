import 'server-only';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import { RUTA_DOCS_API } from '@/lib/api-publica';
import { ESPECIFICACION_V1 } from '@/lib/openapi-v1';
import { URL_PRODUCCION } from '@/lib/sitio';
import type { ClaveAutenticada } from '../api-publica/repositorio';
import { type ContextoHerramienta, ejecutarHerramienta } from './adaptador';
import { herramientasDe } from './herramientas';

// El servidor MCP de una petición (PLAN-SAAS Fase 15). Sin estado: el route arma un
// `McpServer` nuevo por cada POST, desde la `ClaveAutenticada`, y lo descarta al
// responder. Por eso `tools/list` muestra solo las herramientas de los alcances de esa
// clave (las demás ni se registran) y las `instructions` dicen el ambiente y la empresa
// que fija la clave.
//
// Además de las herramientas (punto 4): el recurso `boleteame://openapi` (la especificación
// de `/api/v1`, `lib/openapi-v1.ts`) y, si la clave puede emitir, el prompt
// `emitir_boleta` (punto 6).

export const NOMBRE_SERVIDOR = 'boleteame';
export const VERSION_SERVIDOR = '1.0.0';
export const URI_OPENAPI = 'boleteame://openapi';

/** Las `instructions` del servidor (punto 5), para la clave de la petición. */
export function instrucciones(clave: ClaveAutenticada): string {
  const ambiente =
    clave.ambiente === 'produccion'
      ? 'Esta API key es de PRODUCCIÓN (sk_live_): las boletas que emitas son REALES, con validez tributaria ante el SII, y consumen folios y la cuota del plan.'
      : 'Esta API key es de CERTIFICACIÓN (sk_test_): las boletas van al ambiente de certificación del SII, sin validez tributaria.';
  const empresa = clave.empresaId
    ? 'La clave sirve para una sola empresa: puedes omitir el parámetro empresa.'
    : 'La clave sirve para todas las empresas de la organización: indica empresa (RUT o id) al emitir y al consultar o pedir folios.';
  return `Boletéame: emite y consulta boletas electrónicas (39) y boletas exentas (41) ante el SII de Chile, con la API key del usuario.

Ambiente: lo fija la clave, no un parámetro (sk_test_ = certificación, sk_live_ = producción). ${ambiente} ${empresa}

Montos: pesos chilenos (CLP) enteros. El precio de cada línea es el precio unitario con IVA incluido; la API calcula neto, IVA y total.

Estados de una boleta: borrador (sin folio), firmado (con folio, todavía sin respuesta del SII), enviado (el SII la recibió y la está revisando), aceptado, aceptado_con_reparos, rechazado, anulado (el SII no la recibió y su folio quedó anulado) e incierto. Incierto es lo que el panel muestra como «Por verificar»: no sabemos si el SII recibió la boleta. Una boleta incierta NO se vuelve a emitir: se repite la llamada con la misma clave_idempotencia o el usuario la revisa en el panel.

Emitir (documentos_emitir, documentos_emitir_lote, folios_solicitar con timbrar) tiene efecto real ante el SII. Antes: ensaya (ensayo: true, o nivel: revision para folios), muestra el resumen al usuario y pide su confirmación explícita. Cada operación lleva su propia clave_idempotencia (por ejemplo, un UUID nuevo). Ante un error de red, un 409, un resultado incierto o una respuesta que no llegó, repite con la MISMA clave: nunca reintentes una emisión con otra clave, porque duplicarías la boleta.

Errores: vienen con codigo, mensaje y, si los datos no son válidos, campos (la ruta del dato y qué corregir).

Documentación de la API: ${URL_PRODUCCION}${RUTA_DOCS_API} (el recurso ${URI_OPENAPI} tiene la especificación OpenAPI).`;
}

/** El servidor MCP de una petición autenticada (sin conectar). */
export function crearServidorMcp(clave: ClaveAutenticada, ctx: ContextoHerramienta): McpServer {
  const servidor = new McpServer(
    { name: NOMBRE_SERVIDOR, title: 'Boletéame', version: VERSION_SERVIDOR },
    { instructions: instrucciones(clave) },
  );

  const herramientas = herramientasDe(clave.alcances);
  for (const h of herramientas) {
    servidor.registerTool(
      h.nombre,
      {
        title: h.titulo,
        description: h.descripcion,
        inputSchema: h.entrada,
        annotations: { title: h.titulo, ...h.anotaciones },
      },
      (args) => ejecutarHerramienta(h, args, ctx),
    );
  }

  servidor.registerResource(
    'openapi',
    URI_OPENAPI,
    {
      title: 'Especificación OpenAPI de /api/v1',
      description:
        'La especificación OpenAPI 3.1 de la API REST de Boletéame: rutas, esquemas, errores y webhooks.',
      mimeType: 'application/json',
    },
    (uri) => ({
      contents: [
        { uri: uri.href, mimeType: 'application/json', text: JSON.stringify(ESPECIFICACION_V1) },
      ],
    }),
  );

  if (herramientas.some((h) => h.nombre === 'documentos_emitir')) {
    servidor.registerPrompt(
      'emitir_boleta',
      {
        title: 'Emitir una boleta',
        description:
          'Guía para emitir una boleta con confirmación: ensayo, resumen, confirmación y emisión idempotente.',
        argsSchema: {
          detalle: z
            .string()
            .describe('Qué se vende: productos o servicios, cantidades, precios y receptor.'),
        },
      },
      ({ detalle }) => ({
        messages: [
          {
            role: 'user',
            content: {
              type: 'text',
              text: `Quiero emitir una boleta con Boletéame: ${detalle}

Sigue estos pasos:
1. Arma la boleta (tipo_dte 39, o 41 si todo es exento; precios unitarios en CLP con IVA incluido; sin receptor va a Cliente General). Si la API key sirve para varias empresas, pregúntame cuál.
2. Genera una clave_idempotencia nueva (un UUID) y llama a documentos_emitir con ensayo: true.
3. Muéstrame el resumen (folio previsto, totales y avisos) y espera mi confirmación explícita.
4. Si confirmo, llama a documentos_emitir sin ensayo, con los mismos datos y la MISMA clave_idempotencia.
5. Si el resultado es incierto (HTTP 202), hay un 409 o falla la red, repite con la MISMA clave; nunca con otra. Luego sigue el estado con documentos_obtener.`,
            },
          },
        ],
      }),
    );
  }

  return servidor;
}
