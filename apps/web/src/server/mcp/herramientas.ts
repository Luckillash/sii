import 'server-only';
import type { ToolAnnotations } from '@modelcontextprotocol/sdk/types.js';
import { z } from 'zod';
import {
  type Alcance,
  type EstadoDocumento,
  FORMATO_IDEMPOTENCIA,
  LIMITE_LOTE,
  LIMITE_PAGINA_MAXIMO,
} from '@/lib/api-publica';
import {
  type ContextoApi,
  manejarArchivo,
  manejarDocumento,
  manejarEmision,
  manejarEnvio,
  manejarFolios,
  manejarListado,
  manejarLote,
  manejarSolicitudFolios,
} from '../api-publica';
import type { FormatoArchivo } from '../api-publica/archivos';
import { esquemaEmisionApi, esquemaSolicitudFoliosApi } from '../api-publica/esquemas';

// Herramientas del servidor MCP (PLAN-SAAS Fase 15, punto 4): una por operación de
// `/api/v1`, con paridad exacta. Cada herramienta dice qué petición interna arma (método,
// ruta, consulta, cuerpo e `Idempotency-Key`) y qué manejador de `server/api-publica/` la
// atiende; el adaptador (`adaptador.ts`) la ejecuta por `manejarApi`. Aquí no hay lógica
// de negocio: validar a fondo, resolver la empresa, la idempotencia y los errores son de
// la API.
//
// Los `inputSchema` salen de `server/api-publica/esquemas.ts` (la boleta y la solicitud de
// folios son los MISMOS esquemas estrictos de la API, más `clave_idempotencia` y `ensayo`).
// El SDK valida los tipos con ellos antes de llamar; las reglas de fondo (RUT, totales,
// ISO-8859-1, empresa) las valida la API y vuelven en `campos`.

/** Lo que el adaptador necesita para llamar a la ruta equivalente de `/api/v1`. */
export interface PeticionInterna {
  metodo: 'GET' | 'POST';
  /** Ruta bajo `/api/v1` (`/documentos/<id>`), ya codificada. */
  ruta: string;
  consulta?: Record<string, string | undefined>;
  cuerpo?: unknown;
  claveIdempotencia?: string;
  manejador: (ctx: ContextoApi) => Promise<Response>;
  /** La respuesta es un archivo (XML o PDF), no JSON. */
  archivo?: { documentoId: string; formato: FormatoArchivo };
}

export interface DefinicionHerramienta<E extends z.ZodObject = z.ZodObject> {
  nombre: string;
  titulo: string;
  descripcion: string;
  alcance: Alcance;
  anotaciones: ToolAnnotations;
  entrada: E;
  peticion: (args: z.output<E>) => PeticionInterna;
}

function definir<E extends z.ZodObject>(d: DefinicionHerramienta<E>): DefinicionHerramienta {
  return d as unknown as DefinicionHerramienta;
}

const id = (de: string) =>
  z.string().min(1, `Indica el id ${de}.`).describe(`Id ${de} (UUID que devuelve la API).`);

const empresa = z
  .string('empresa tiene que ser el RUT o el id de la empresa.')
  .optional()
  .describe(
    'RUT (76123456-0) o id de la empresa emisora. Obligatoria si la API key sirve para todas las empresas de la organización; si la clave es de una sola empresa, se puede omitir.',
  );

const tipoDte = z
  .union([z.literal(39), z.literal(41)], 'Usa 39 (boleta) o 41 (boleta exenta).')
  .describe('39 = boleta electrónica, 41 = boleta exenta electrónica.');

const claveIdempotencia = z
  .string('clave_idempotencia tiene que ser texto.')
  .regex(
    FORMATO_IDEMPOTENCIA,
    'Usa entre 1 y 200 caracteres ASCII visibles, sin espacios (por ejemplo, un UUID).',
  )
  .describe(
    'Clave única de esta operación (por ejemplo, un UUID nuevo). Si tienes que repetir la llamada (error de red, 409, resultado incierto), repítela con la MISMA clave: así no se duplica. Nunca uses otra clave para la misma operación.',
  );

const ESTADOS: readonly [EstadoDocumento, ...EstadoDocumento[]] = [
  'borrador',
  'firmado',
  'enviado',
  'aceptado',
  'aceptado_con_reparos',
  'rechazado',
  'anulado',
  'incierto',
];

const ATENCION_EMISION =
  'Antes de emitir de verdad: llama primero con ensayo: true (valida y muestra el folio previsto y los totales, sin usar folio ni enviar nada al SII), muestra ese resumen al usuario y pídele confirmación explícita. Ante un resultado incierto (HTTP 202, estado incierto o firmado), un 409 o un error de red, reintenta con la MISMA clave_idempotencia, nunca con otra: con otra clave emitirías una boleta duplicada.';

const DOCUMENTOS_LISTAR = definir({
  nombre: 'documentos_listar',
  titulo: 'Listar boletas',
  descripcion:
    'Lista las boletas del ambiente de la API key, de la más nueva a la más antigua y sin líneas (para el detalle usa documentos_obtener). Filtra por empresa, tipo, estado, fechas, folio, RUT del receptor, origen o clave_idempotencia (sirve para encontrar la boleta de una emisión incierta). Pagina con cursor: si tiene_mas es true, llama otra vez con cursor = siguiente_cursor. Equivale a GET /api/v1/documentos.',
  alcance: 'documentos:leer',
  anotaciones: { readOnlyHint: true, openWorldHint: false },
  entrada: z.strictObject({
    empresa,
    tipo_dte: tipoDte.optional(),
    estado: z
      .array(z.enum(ESTADOS))
      .min(1)
      .optional()
      .describe('Uno o más estados. Sin este filtro se listan todos menos los borradores.'),
    desde: z.string().optional().describe('Fecha de emisión desde (AAAA-MM-DD), inclusive.'),
    hasta: z.string().optional().describe('Fecha de emisión hasta (AAAA-MM-DD), inclusive.'),
    folio: z.number().int().min(1).optional(),
    receptor_rut: z.string().optional().describe('RUT del receptor (12345678-5).'),
    clave_idempotencia: z
      .string()
      .optional()
      .describe('La clave con que se emitió: devuelve esa boleta, si existe.'),
    origen: z.enum(['panel', 'api']).optional().describe('panel = emitida a mano; api = por API.'),
    limite: z
      .number()
      .int()
      .min(1)
      .max(LIMITE_PAGINA_MAXIMO)
      .optional()
      .describe(`Boletas por página (1 a ${LIMITE_PAGINA_MAXIMO}; 20 por defecto).`),
    cursor: z
      .string()
      .optional()
      .describe('siguiente_cursor de la página anterior, sin cambiarlo.'),
  }),
  peticion: (a) => ({
    metodo: 'GET',
    ruta: '/documentos',
    consulta: {
      empresa: a.empresa,
      tipo_dte: a.tipo_dte?.toString(),
      estado: a.estado?.join(','),
      desde: a.desde,
      hasta: a.hasta,
      folio: a.folio?.toString(),
      receptor_rut: a.receptor_rut,
      clave_idempotencia: a.clave_idempotencia,
      origen: a.origen,
      limite: a.limite?.toString(),
      cursor: a.cursor,
    },
    manejador: manejarListado,
  }),
});

const DOCUMENTOS_OBTENER = definir({
  nombre: 'documentos_obtener',
  titulo: 'Ver una boleta',
  descripcion:
    'Una boleta con sus líneas, totales (CLP), estado y envío al SII (Track ID y estado). Úsala para seguir una boleta recién emitida hasta que el SII la acepte o rechace. Una boleta de otra empresa, ambiente u organización que la de la API key responde no_encontrado. Equivale a GET /api/v1/documentos/{id}.',
  alcance: 'documentos:leer',
  anotaciones: { readOnlyHint: true, openWorldHint: false },
  entrada: z.strictObject({ id: id('de la boleta') }),
  peticion: (a) => ({
    metodo: 'GET',
    ruta: `/documentos/${encodeURIComponent(a.id)}`,
    manejador: (ctx) => manejarDocumento(ctx, a.id),
  }),
});

const FORMATOS = ['xml', 'pdf_carta', 'pdf_rollo'] as const satisfies readonly FormatoArchivo[];

const DOCUMENTOS_DESCARGAR = definir({
  nombre: 'documentos_descargar',
  titulo: 'Descargar XML o PDF de una boleta',
  descripcion:
    'El XML firmado de la boleta (formato xml, convertido de ISO-8859-1 a texto) o su representación impresa con el timbre PDF417 (pdf_carta: hoja carta; pdf_rollo: impresora térmica de 80 mm), como recurso PDF embebido en base64. Solo boletas con folio; una anulada no tiene PDF. Para el archivo exacto byte a byte (la firma depende de los bytes) usa la API REST. Equivale a GET /api/v1/documentos/{id}/xml o /pdf.',
  alcance: 'documentos:leer',
  anotaciones: { readOnlyHint: true, openWorldHint: false },
  entrada: z.strictObject({
    id: id('de la boleta'),
    formato: z.enum(FORMATOS, 'Usa xml, pdf_carta o pdf_rollo.'),
  }),
  peticion: (a) => ({
    metodo: 'GET',
    ruta:
      a.formato === 'xml'
        ? `/documentos/${encodeURIComponent(a.id)}/xml`
        : `/documentos/${encodeURIComponent(a.id)}/pdf`,
    consulta: a.formato === 'xml' ? {} : { formato: a.formato === 'pdf_rollo' ? 'rollo' : 'carta' },
    manejador: (ctx) => manejarArchivo(ctx, a.id, a.formato),
    archivo: { documentoId: a.id, formato: a.formato },
  }),
});

const DOCUMENTOS_EMITIR = definir({
  nombre: 'documentos_emitir',
  titulo: 'Emitir una boleta',
  descripcion: `Emite una boleta electrónica (39) o exenta (41) ante el SII, en el ambiente de la API key (sk_test_ = certificación, sk_live_ = producción: boletas reales). Precios unitarios en pesos chilenos (CLP) enteros, con IVA incluido. Sin receptor, la boleta va a Cliente General. Usa un folio y envía al SII. ${ATENCION_EMISION} Repetir con la misma clave y los mismos datos devuelve la misma boleta sin usar otro folio; la misma clave con otros datos es idempotencia_conflicto. Equivale a POST /api/v1/documentos.`,
  alcance: 'documentos:emitir',
  anotaciones: {
    readOnlyHint: false,
    destructiveHint: true,
    idempotentHint: true,
    openWorldHint: true,
  },
  entrada: esquemaEmisionApi.extend({
    clave_idempotencia: claveIdempotencia,
    ensayo: z
      .boolean('ensayo tiene que ser true o false.')
      .optional()
      .describe(
        'true: solo valida y resume (folio previsto, totales y avisos), sin usar folio ni enviar nada al SII.',
      ),
  }),
  peticion: ({ clave_idempotencia, ensayo, ...boleta }) => ({
    metodo: 'POST',
    ruta: '/documentos',
    consulta: ensayo ? { ensayo: '1' } : {},
    cuerpo: boleta,
    claveIdempotencia: clave_idempotencia,
    manejador: manejarEmision,
  }),
});

const DOCUMENTOS_EMITIR_LOTE = definir({
  nombre: 'documentos_emitir_lote',
  titulo: 'Emitir varias boletas',
  descripcion: `Emite hasta ${LIMITE_LOTE} boletas como emisiones independientes, en orden (cada una con su folio y su envío al SII; puede tardar varios minutos). Si una boleta tiene datos inválidos no se emite ninguna. Cada boleta usa la clave <clave_idempotencia>#<n> (n desde 1), que sirve para buscarla con documentos_listar. Si quedan pendientes (no alcanzaron por tiempo) o alguna falló sin documento, repite el lote con la MISMA clave_idempotencia y los mismos datos: las ya emitidas vuelven repetidas sin duplicarse. Antes de emitir, muestra al usuario la lista de boletas con sus totales y pídele confirmación explícita (puedes ensayar cada una con documentos_emitir y ensayo: true). Equivale a POST /api/v1/documentos/lote.`,
  alcance: 'documentos:emitir',
  anotaciones: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  entrada: z.strictObject({
    documentos: z
      .array(esquemaEmisionApi, 'documentos tiene que ser una lista de boletas.')
      .min(1, 'Envía al menos una boleta.')
      .max(LIMITE_LOTE, `Un lote admite hasta ${LIMITE_LOTE} boletas.`),
    clave_idempotencia: claveIdempotencia,
  }),
  peticion: ({ clave_idempotencia, documentos }) => ({
    metodo: 'POST',
    ruta: '/documentos/lote',
    cuerpo: { documentos },
    claveIdempotencia: clave_idempotencia,
    manejador: manejarLote,
  }),
});

const FOLIOS_OBTENER = definir({
  nombre: 'folios_obtener',
  titulo: 'Ver folios disponibles',
  descripcion:
    'Folios disponibles por tipo de boleta en el ambiente de la API key, con sus CAF y el siguiente folio que se usará. estado: ok, por_agotarse, agotado o sin_folios. Equivale a GET /api/v1/folios.',
  alcance: 'folios:leer',
  anotaciones: { readOnlyHint: true, openWorldHint: false },
  entrada: z.strictObject({ empresa, tipo_dte: tipoDte.optional() }),
  peticion: (a) => ({
    metodo: 'GET',
    ruta: '/folios',
    consulta: { empresa: a.empresa, tipo_dte: a.tipo_dte?.toString() },
    manejador: manejarFolios,
  }),
});

const FOLIOS_SOLICITAR = definir({
  nombre: 'folios_solicitar',
  titulo: 'Pedir folios al SII',
  descripcion:
    'Pide folios (CAF) al SII en tres niveles: ensayo (valida sin red ni cambios), revision (consulta al SII sin timbrar y devuelve el rango y un revision_id que vale 30 minutos y un solo uso) y timbrar (pide los folios de verdad: obligatoria clave_idempotencia). En producción hay que revisar antes de timbrar y enviar ese revision_id. Antes de timbrar: pide primero nivel revision, muestra el rango al usuario y pídele confirmación explícita. Ante un resultado incierto (HTTP 202) o un 409, reintenta con la MISMA clave_idempotencia, nunca con otra. Equivale a POST /api/v1/folios/solicitudes.',
  alcance: 'folios:solicitar',
  anotaciones: { readOnlyHint: false, destructiveHint: true, openWorldHint: true },
  entrada: esquemaSolicitudFoliosApi.extend({
    clave_idempotencia: claveIdempotencia
      .optional()
      .describe(
        'Obligatoria con nivel timbrar: clave única de la solicitud. Si hay que repetirla, usa la MISMA clave.',
      ),
  }),
  peticion: ({ clave_idempotencia, ...solicitud }) => ({
    metodo: 'POST',
    ruta: '/folios/solicitudes',
    cuerpo: solicitud,
    ...(clave_idempotencia !== undefined ? { claveIdempotencia: clave_idempotencia } : {}),
    manejador: manejarSolicitudFolios,
  }),
});

const ENVIOS_OBTENER = definir({
  nombre: 'envios_obtener',
  titulo: 'Ver un envío al SII',
  descripcion:
    'Estado de un envío al SII: Track ID, estado y glosa del SII, clasificación (incierto = «Por verificar»), conteos, sus boletas y los rechazos o reparos con los errores del SII. El id del envío está en documento.envio.id. Equivale a GET /api/v1/envios/{id}.',
  alcance: 'envios:leer',
  anotaciones: { readOnlyHint: true, openWorldHint: false },
  entrada: z.strictObject({ id: id('del envío') }),
  peticion: (a) => ({
    metodo: 'GET',
    ruta: `/envios/${encodeURIComponent(a.id)}`,
    manejador: (ctx) => manejarEnvio(ctx, a.id),
  }),
});

/** Todas las herramientas, en el orden en que se listan. */
export const HERRAMIENTAS: readonly DefinicionHerramienta[] = [
  DOCUMENTOS_LISTAR,
  DOCUMENTOS_OBTENER,
  DOCUMENTOS_DESCARGAR,
  DOCUMENTOS_EMITIR,
  DOCUMENTOS_EMITIR_LOTE,
  FOLIOS_OBTENER,
  FOLIOS_SOLICITAR,
  ENVIOS_OBTENER,
];

/** Las herramientas que permiten los alcances de una clave. */
export function herramientasDe(alcances: readonly Alcance[]): DefinicionHerramienta[] {
  return HERRAMIENTAS.filter((h) => alcances.includes(h.alcance));
}
