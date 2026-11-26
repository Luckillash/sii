import 'server-only';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  CABECERA_IDEMPOTENCIA,
  CABECERA_REPETIDA,
  type CuerpoError,
  RUTA_API,
} from '@/lib/api-publica';
import { manejarApi } from '../api-publica';
import type { DependenciasApi } from '../api-publica/dependencias';
import type { DefinicionHerramienta, PeticionInterna } from './herramientas';

// Adaptador del servidor MCP (PLAN-SAAS Fase 15, punto 3): convierte una llamada de
// herramienta en un `Request` interno a la ruta equivalente de `/api/v1` (método, consulta,
// cuerpo JSON, `Idempotency-Key` y la cabecera `Authorization` ORIGINAL), lo pasa por
// `manejarApi` con la ruta `MCP <herramienta>` (etiqueta `api_publica_ruta` de Sentry) y
// convierte la `Response` en el resultado de la herramienta:
//
//   2xx      → `structuredContent` = el JSON de la API, tal cual, y el mismo JSON como texto.
//              Delante, avisos en texto cuando importan: respuesta repetida
//              (`Idempotent-Replayed`), ensayo, revisión de folios, lote con pendientes y,
//              sobre todo, el 202 INCIERTO, que NO es un error: es un resultado con el aviso
//              explícito de no reemitir con otra clave. Los avisos van TAMBIÉN en
//              `structuredContent.avisos_mcp`: hay clientes (Claude Code, verificado el
//              2026-11-26) que, si hay `structuredContent`, le pasan al modelo solo ese JSON y
//              descartan los bloques de texto.
//   error    → `isError: true` con `structuredContent: { error: { codigo, mensaje, campos?,
//              documento?, operacion_pendiente_id? } }` (el modelo corrige con `campos`). Los
//              mensajes que hablan de la cabecera `Idempotency-Key` se dicen con el
//              parámetro `clave_idempotencia`; el 409 `idempotencia_en_curso` pide reintentar
//              en 5 s (o lo que diga `Retry-After`) con la MISMA clave.
//   archivo  → `documentos_descargar`: el XML (ISO-8859-1) como texto y el PDF como recurso
//              embebido en base64, con un tope de bytes (`MAXIMO_ARCHIVO_BYTES`). SIN
//              `structuredContent`, por lo mismo: el contenido ES el archivo, y con
//              `structuredContent` esos clientes mostrarían solo los metadatos (sin el XML).
//
// La autenticación ya la hizo el route una vez: `ctx.deps.repo` trae `autenticar`
// memorizado, así que `manejarApi` no repite la RPC en cada llamada.

export interface ContextoHerramienta {
  /** `Authorization` de la petición MCP (ya autenticada), reenviada tal cual. */
  autorizacion: string;
  /** Origen de la petición MCP (`https://boleteame.dev`), para armar la URL interna. */
  origen: string;
  deps: DependenciasApi;
}

/**
 * Tope de un archivo entregado por MCP: va entero al contexto del modelo (el PDF en base64
 * pesa un tercio más). Una boleta típica pesa decenas de KB; si se excede, se dice cómo
 * bajarlo por la API REST.
 */
export const MAXIMO_ARCHIVO_BYTES = 512 * 1024;

/** El `Request` a `/api/v1` que atendería la misma operación. */
export function peticionInterna(p: PeticionInterna, ctx: ContextoHerramienta): Request {
  const url = new URL(`${RUTA_API}${p.ruta}`, ctx.origen);
  for (const [k, v] of Object.entries(p.consulta ?? {})) {
    if (v !== undefined) url.searchParams.set(k, v);
  }
  const cabeceras = new Headers({ authorization: ctx.autorizacion });
  if (p.claveIdempotencia !== undefined) cabeceras.set(CABECERA_IDEMPOTENCIA, p.claveIdempotencia);
  if (p.cuerpo !== undefined) cabeceras.set('content-type', 'application/json');
  return new Request(url, {
    method: p.metodo,
    headers: cabeceras,
    ...(p.cuerpo !== undefined ? { body: JSON.stringify(p.cuerpo) } : {}),
  });
}

/** Ejecuta una herramienta contra su manejador de `/api/v1`. */
export async function ejecutarHerramienta(
  definicion: DefinicionHerramienta,
  args: unknown,
  ctx: ContextoHerramienta,
): Promise<CallToolResult> {
  const ruta = `MCP ${definicion.nombre}`;
  try {
    const p = definicion.peticion(args as never);
    const respuesta = await manejarApi(
      peticionInterna(p, ctx),
      { ruta, alcance: definicion.alcance },
      p.manejador,
      ctx.deps,
    );
    if (p.archivo && respuesta.ok) return await resultadoArchivo(respuesta, p.archivo);
    return await resultadoJson(respuesta);
  } catch (error) {
    // `manejarApi` ya traduce todo lo del manejador; esto es una falla del propio adaptador
    // (leer el cuerpo, convertir un archivo).
    ctx.deps.capturar(error, { api_publica_ruta: ruta });
    return resultadoError({
      codigo: 'error_interno',
      mensaje:
        'Tuvimos un problema al procesar la llamada. Repítela en unos minutos (con la misma clave_idempotencia, si la lleva).',
    });
  }
}

// --- JSON ------------------------------------------------------------------------------

type ErrorMcp = Omit<CuerpoError['error'], 'codigo'> & { codigo: string };

function texto(t: string): { type: 'text'; text: string } {
  return { type: 'text', text: t };
}

function resultadoError(error: ErrorMcp): CallToolResult {
  const lineas = [`Error ${error.codigo}: ${error.mensaje}`];
  for (const [campo, mensaje] of Object.entries(error.campos ?? {})) {
    lineas.push(`- ${campo}: ${mensaje}`);
  }
  return {
    isError: true,
    content: [texto(lineas.join('\n')), texto(JSON.stringify({ error }))],
    structuredContent: { error },
  };
}

const MENSAJE_MCP: Partial<Record<string, (r: Response) => string>> = {
  idempotencia_en_curso: (r) =>
    `Otra llamada con esta clave_idempotencia se está procesando. Espera ${segundosReintento(r)} segundos y repite la llamada con la MISMA clave_idempotencia y los mismos datos. No uses otra clave: duplicarías la operación.`,
  idempotencia_requerida: () =>
    'Falta clave_idempotencia. Genera una clave única para esta operación (por ejemplo, un UUID) y, si tienes que repetir la llamada, repítela con esa misma clave.',
  idempotencia_invalida: () =>
    'clave_idempotencia no es válida. Usa entre 1 y 200 caracteres ASCII visibles, sin espacios (por ejemplo, un UUID).',
};

function segundosReintento(r: Response): number {
  const n = Number(r.headers.get('retry-after'));
  return Number.isInteger(n) && n > 0 ? n : 5;
}

async function leerJson(r: Response): Promise<unknown> {
  const t = await r.text();
  if (t === '') return null;
  return JSON.parse(t);
}

function esObjeto(v: unknown): v is Record<string, unknown> {
  return typeof v === 'object' && v !== null && !Array.isArray(v);
}

async function resultadoJson(r: Response): Promise<CallToolResult> {
  const cuerpo = await leerJson(r);
  if (!r.ok) {
    const e = esObjeto(cuerpo) && esObjeto(cuerpo.error) ? cuerpo.error : {};
    const codigo = typeof e.codigo === 'string' ? e.codigo : 'error_interno';
    const original = typeof e.mensaje === 'string' ? e.mensaje : `HTTP ${r.status}`;
    const mensaje =
      MENSAJE_MCP[codigo]?.(r) ?? original.replaceAll('Idempotency-Key', 'clave_idempotencia');
    return resultadoError({ ...(e as Partial<ErrorMcp>), codigo, mensaje });
  }
  const datos = esObjeto(cuerpo) ? cuerpo : { datos: cuerpo };
  const lista = avisos(r, datos);
  return {
    content: [...lista.map(texto), texto(JSON.stringify(datos))],
    structuredContent: lista.length > 0 ? { ...datos, avisos_mcp: lista } : datos,
  };
}

const NO_REEMITIR =
  'NO la emitas de nuevo con otra clave_idempotencia: repite la llamada con la MISMA clave (devuelve esta misma boleta) o consulta su estado con documentos_obtener más tarde.';

/** Los avisos que el modelo tiene que ver antes del JSON. */
function avisos(r: Response, cuerpo: Record<string, unknown>): string[] {
  const salida: string[] = [];
  if (r.headers.get(CABECERA_REPETIDA) === 'true') {
    salida.push(
      'Respuesta repetida: esta clave_idempotencia ya se había usado con los mismos datos. Es el mismo resultado de antes; no se emitió ni se pidió nada nuevo, ni se usó otro folio.',
    );
  }
  const objeto = cuerpo.objeto;
  if (r.status === 202 && objeto === 'documento') {
    salida.push(
      cuerpo.estado === 'incierto'
        ? `Resultado INCIERTO (HTTP 202, «Por verificar»): la boleta tiene folio, pero no sabemos si el SII la recibió. No es un error. ${NO_REEMITIR} Si sigue incierta, el usuario tiene que revisarla en el panel.`
        : `Resultado no definitivo (HTTP 202, estado ${String(cuerpo.estado)}): la boleta tiene folio, pero todavía no hay respuesta del SII. No es un error. ${NO_REEMITIR}`,
    );
  } else if (r.status === 202 && objeto === 'solicitud_folios') {
    salida.push(
      'Resultado INCIERTO (HTTP 202): no sabemos si el SII timbró los folios. No es un error. NO pidas folios de nuevo con otra clave_idempotencia: repite con la MISMA clave o revisa la operación en el panel.',
    );
  } else if (objeto === 'ensayo') {
    salida.push(
      'Ensayo: no se usó folio ni se envió nada al SII. Muestra este resumen al usuario y, si confirma, llama otra vez a documentos_emitir sin ensayo, con los mismos datos y la misma clave_idempotencia.',
    );
  } else if (objeto === 'solicitud_folios' && cuerpo.nivel === 'ensayo') {
    salida.push('Ensayo: no se consultó al SII ni se pidió ningún folio.');
  } else if (objeto === 'solicitud_folios' && cuerpo.nivel === 'revision') {
    salida.push(
      'Revisión: el SII respondió sin timbrar nada. Muestra el rango al usuario y, si confirma, llama con nivel timbrar, este revision_id (vale 30 minutos y un solo uso) y una clave_idempotencia nueva.',
    );
  } else if (objeto === 'lote' && Array.isArray(cuerpo.resultados)) {
    const resultados = cuerpo.resultados as { status?: number | null }[];
    const pendientes = resultados.filter((x) => x.status === null).length;
    const inciertas = resultados.filter((x) => x.status === 202).length;
    const fallidas = resultados.filter((x) => typeof x.status === 'number' && x.status >= 400);
    if (pendientes > 0) {
      salida.push(
        `Quedaron ${pendientes} boletas pendientes (no alcanzaron a emitirse). Repite documentos_emitir_lote con la MISMA clave_idempotencia y los mismos datos: las ya emitidas vuelven repetidas sin duplicarse.`,
      );
    }
    if (inciertas > 0) {
      salida.push(
        `${inciertas} boletas quedaron con resultado incierto o sin respuesta del SII (status 202): no las emitas de nuevo con otra clave.`,
      );
    }
    if (fallidas.length > 0) {
      salida.push(
        `${fallidas.length} boletas tienen error: revisa error en cada resultado. Las que no tienen documento se reintentan repitiendo el lote con la MISMA clave.`,
      );
    }
  }
  return salida;
}

// --- Archivos ----------------------------------------------------------------------------

/** Los bytes del cuerpo, o `null` si pasan del tope (sin terminar de leerlo). */
async function leerConTope(r: Response, tope: number): Promise<Uint8Array | null> {
  const largo = Number(r.headers.get('content-length'));
  if (Number.isFinite(largo) && largo > tope) {
    await r.body?.cancel().catch(() => undefined);
    return null;
  }
  if (!r.body) return new Uint8Array();
  const lector = r.body.getReader();
  const partes: Uint8Array[] = [];
  let total = 0;
  for (;;) {
    const { done, value } = await lector.read();
    if (done) break;
    total += value.byteLength;
    if (total > tope) {
      await lector.cancel().catch(() => undefined);
      return null;
    }
    partes.push(value);
  }
  const bytes = new Uint8Array(total);
  let i = 0;
  for (const p of partes) {
    bytes.set(p, i);
    i += p.byteLength;
  }
  return bytes;
}

function nombreDe(r: Response): string | null {
  return /filename="([^"]+)"/.exec(r.headers.get('content-disposition') ?? '')?.[1] ?? null;
}

async function resultadoArchivo(
  r: Response,
  { documentoId, formato }: NonNullable<PeticionInterna['archivo']>,
): Promise<CallToolResult> {
  const bytes = await leerConTope(r, MAXIMO_ARCHIVO_BYTES);
  const ruta = `${RUTA_API}/documentos/${documentoId}/${formato === 'xml' ? 'xml' : `pdf?formato=${formato === 'pdf_rollo' ? 'rollo' : 'carta'}`}`;
  if (bytes === null) {
    return resultadoError({
      codigo: 'archivo_muy_grande',
      mensaje: `El archivo pesa más de ${MAXIMO_ARCHIVO_BYTES / 1024} KB, el máximo que entrega el servidor MCP. Descárgalo con la API REST: GET ${ruta} con la misma API key.`,
    });
  }
  const nombre = nombreDe(r);
  const tipo =
    r.headers.get('content-type') ?? (formato === 'xml' ? 'application/xml' : 'application/pdf');
  const info = {
    objeto: 'archivo',
    documento_id: documentoId,
    formato,
    nombre,
    tipo_contenido: tipo,
    bytes: bytes.byteLength,
  };
  if (formato === 'xml') {
    // ISO-8859-1 exacto (Node 'latin1'): cada byte es un carácter. `TextDecoder` con esa
    // etiqueta decodificaría windows-1252, que difiere en 0x80–0x9F.
    const xml = Buffer.from(bytes).toString('latin1');
    return {
      content: [
        texto(
          `XML firmado de la boleta (${nombre ?? 'DTE'}, ${bytes.byteLength} bytes), convertido de ISO-8859-1 a texto. La firma depende de los bytes exactos: para guardar el archivo válido, descárgalo con GET ${ruta}.`,
        ),
        texto(xml),
        texto(JSON.stringify(info)),
      ],
    };
  }
  return {
    content: [
      texto(
        `PDF de la boleta (${nombre ?? 'boleta.pdf'}, ${formato === 'pdf_rollo' ? 'rollo de 80 mm' : 'hoja carta'}, ${bytes.byteLength} bytes), como recurso embebido en base64.`,
      ),
      texto(JSON.stringify(info)),
      {
        type: 'resource',
        resource: {
          uri: `boleteame://documentos/${documentoId}/${formato}`,
          mimeType: 'application/pdf',
          blob: Buffer.from(bytes).toString('base64'),
        },
      },
    ],
  };
}
