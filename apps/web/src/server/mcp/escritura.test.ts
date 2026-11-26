import { describe, expect, it, vi } from 'vitest';
import type { ResultadoEmision } from '@/lib/emision';
import type { ResultadoFolios } from '@/lib/folios';
import {
  BOLETA,
  CLAVE_LIVE,
  dependenciasPrueba,
  emisorFalso,
  ORG,
  RUT_EMPRESA,
  repositorioMemoria,
} from '../api-publica/repositorio-memoria.test-util';
import { llamar, textoDe } from './pruebas.test-util';

// M2 del servidor MCP (PLAN-SAAS Fase 15): `documentos_emitir` y `folios_solicitar` pasan
// por la MISMA emisión idempotente de `POST /documentos` y `POST /folios/solicitudes`:
// misma clave → mismo documento; otra boleta con la misma clave → conflicto; en curso →
// error con el aviso de reintentar con la misma clave; incierto → resultado (no error).

describe('documentos_emitir', () => {
  it('emite con la clave como Idempotency-Key y devuelve el documento', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_emitir', { ...BOLETA, clave_idempotencia: 'k-1' });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({
      objeto: 'documento',
      estado: 'enviado',
      folio: 43,
      clave_idempotencia: 'k-1',
      origen: 'api',
    });
    expect(deps.emitir).toHaveBeenCalledWith(
      expect.objectContaining({ organizacionId: ORG, usuarioId: null }),
      expect.objectContaining({ nivel: 'emitir', claveIdempotencia: 'k-1' }),
    );
    expect(m.idempotencia.get(`${ORG}:k-1`)?.estado).toBe('terminada');
  });

  it('misma clave y misma boleta: el mismo documento, repetido, sin emitir otra vez', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const primera = await llamar(deps, 'documentos_emitir', {
      ...BOLETA,
      clave_idempotencia: 'k-1',
    });
    const segunda = await llamar(deps, 'documentos_emitir', {
      ...BOLETA,
      clave_idempotencia: 'k-1',
    });
    expect(segunda.isError).toBeUndefined();
    expect(segunda.structuredContent.id).toBe(primera.structuredContent.id);
    expect(segunda.structuredContent.folio).toBe(primera.structuredContent.folio);
    expect(textoDe(segunda)).toContain('Respuesta repetida');
    expect(textoDe(primera)).not.toContain('Respuesta repetida');
    // También en `structuredContent`: Claude Code le pasa al modelo solo ese JSON.
    expect(segunda.structuredContent.avisos_mcp).toEqual([
      expect.stringContaining('Respuesta repetida'),
    ]);
    expect(primera.structuredContent.avisos_mcp).toBeUndefined();
    expect(deps.emitir).toHaveBeenCalledTimes(1);
    expect(m.documentos).toHaveLength(1);
  });

  it('misma clave y otra boleta: idempotencia_conflicto', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    await llamar(deps, 'documentos_emitir', { ...BOLETA, clave_idempotencia: 'k-1' });
    const r = await llamar(deps, 'documentos_emitir', {
      ...BOLETA,
      lineas: [{ nombre: 'Té', cantidad: 2, precio: 990 }],
      clave_idempotencia: 'k-1',
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('idempotencia_conflicto');
    expect(r.structuredContent.error.mensaje).toContain('clave_idempotencia');
    expect(r.structuredContent.error.mensaje).not.toContain('Idempotency-Key');
    expect(deps.emitir).toHaveBeenCalledTimes(1);
  });

  it('en curso: error idempotencia_en_curso que pide reintentar en 5 s con la misma clave', async () => {
    const m = repositorioMemoria();
    let soltar: (r: ResultadoEmision) => void = () => undefined;
    const emisor = emisorFalso(m);
    const emitir = vi.fn(async (ctx, entrada) => {
      const r = await emisor(ctx, entrada);
      return new Promise<ResultadoEmision>((resolve) => {
        soltar = () => resolve(r);
      });
    });
    const deps = dependenciasPrueba(m, { emitir });
    const primera = llamar(deps, 'documentos_emitir', { ...BOLETA, clave_idempotencia: 'k-1' });
    await vi.waitFor(() => expect(emitir).toHaveBeenCalled());
    const segunda = await llamar(deps, 'documentos_emitir', {
      ...BOLETA,
      clave_idempotencia: 'k-1',
    });
    expect(segunda.isError).toBe(true);
    expect(segunda.structuredContent.error.codigo).toBe('idempotencia_en_curso');
    expect(segunda.structuredContent.error.mensaje).toContain('Espera 5 segundos');
    expect(segunda.structuredContent.error.mensaje).toContain('MISMA clave_idempotencia');
    soltar({} as ResultadoEmision);
    expect((await primera).structuredContent.estado).toBe('enviado');
    expect(emitir).toHaveBeenCalledTimes(1);
  });

  it('incierto: HTTP 202 como resultado, no como error, con el aviso explícito', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m, { emitir: emisorFalso(m, 'incierto') });
    const r = await llamar(deps, 'documentos_emitir', { ...BOLETA, clave_idempotencia: 'k-1' });
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ objeto: 'documento', estado: 'incierto' });
    expect(r.structuredContent.avisos_mcp.join('\n')).toContain(
      'NO la emitas de nuevo con otra clave_idempotencia',
    );
    const texto = textoDe(r);
    expect(texto).toContain('INCIERTO');
    expect(texto).toContain('«Por verificar»');
    expect(texto).toContain('NO la emitas de nuevo con otra clave_idempotencia');
    expect(texto).toContain('MISMA clave');
  });

  it('rechazada por el SII: error con el documento anulado', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m, { emitir: emisorFalso(m, 'anulado') });
    const r = await llamar(deps, 'documentos_emitir', { ...BOLETA, clave_idempotencia: 'k-1' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error).toMatchObject({
      codigo: 'rechazado_por_sii',
      documento: { estado: 'anulado' },
    });
  });

  it('ensayo: resumen sin folio ni documento, con el aviso de confirmar', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_emitir', {
      ...BOLETA,
      clave_idempotencia: 'k-1',
      ensayo: true,
    });
    expect(r.structuredContent).toMatchObject({
      objeto: 'ensayo',
      folio_previsto: 43,
      totales: { total: 1190 },
    });
    expect(textoDe(r)).toContain('misma clave_idempotencia');
    expect(deps.emitir).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ nivel: 'ensayo' }),
    );
    expect(m.documentos).toHaveLength(0);
    expect(m.idempotencia.size).toBe(0);
  });

  it('datos que la API rechaza: datos_invalidos con campos en snake_case', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_emitir', {
      ...BOLETA,
      receptor: { rut: '11111111-2' },
      clave_idempotencia: 'k-1',
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('datos_invalidos');
    expect(Object.keys(r.structuredContent.error.campos)).toContain('receptor.rut');
    expect(textoDe(r)).toMatch(/- receptor\.rut: /);
    expect(deps.emitir).not.toHaveBeenCalled();
  });

  it('otro ambiente que el de la clave: ambiente_no_coincide', async () => {
    const m = repositorioMemoria();
    const r = await llamar(dependenciasPrueba(m), 'documentos_emitir', {
      ...BOLETA,
      ambiente: 'produccion',
      clave_idempotencia: 'k-1',
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('ambiente_no_coincide');
  });

  it('una falla inesperada de la emisión va a Sentry con la ruta MCP', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m, {
      emitir: vi.fn(async () => {
        throw new Error('se cayó');
      }),
    });
    const r = await llamar(deps, 'documentos_emitir', { ...BOLETA, clave_idempotencia: 'k-1' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('error_interno');
    expect(deps.capturar).toHaveBeenCalledWith(expect.any(Error), {
      api_publica_ruta: 'MCP documentos_emitir',
    });
  });
});

describe('folios_solicitar', () => {
  const base = { empresa: RUT_EMPRESA, tipo_dte: 39, cantidad: 5 };

  it('revisión: el rango y el revision_id, con el aviso de timbrar con confirmación', async () => {
    const m = repositorioMemoria();
    const solicitarFolios = vi.fn(
      async (): Promise<ResultadoFolios> =>
        ({
          tipo: 'revision',
          mensaje: { titulo: 'Revisión', detalle: 'x' },
          revision: {
            revisionId: '88888888-8888-4888-8888-888888888888',
            desde: 46,
            hasta: 50,
          },
          operacionId: 'op-r',
        }) as ResultadoFolios,
    );
    const r = await llamar(dependenciasPrueba(m, { solicitarFolios }), 'folios_solicitar', {
      ...base,
      nivel: 'revision',
    });
    expect(r.structuredContent).toMatchObject({
      objeto: 'solicitud_folios',
      nivel: 'revision',
      desde: 46,
      hasta: 50,
      revision_id: '88888888-8888-4888-8888-888888888888',
    });
    expect(textoDe(r)).toContain('nivel timbrar');
  });

  it('timbrar sin clave_idempotencia: idempotencia_requerida con el mensaje del MCP', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'folios_solicitar', { ...base, nivel: 'timbrar' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('idempotencia_requerida');
    expect(r.structuredContent.error.mensaje).toContain('Falta clave_idempotencia');
    expect(deps.solicitarFolios).not.toHaveBeenCalled();
  });

  it('revision_requerida en producción', async () => {
    const m = repositorioMemoria({ claves: { [CLAVE_LIVE]: { ambiente: 'produccion' } } });
    const solicitarFolios = vi.fn(
      async (): Promise<ResultadoFolios> => ({
        tipo: 'error',
        motivo: 'revision_requerida',
        mensaje: { titulo: 'Revisa primero', detalle: 'Revisa con el SII antes de timbrar.' },
        operacionId: null,
      }),
    );
    const deps = dependenciasPrueba(m, { solicitarFolios });
    const r = await llamar(
      deps,
      'folios_solicitar',
      { ...base, nivel: 'timbrar', clave_idempotencia: 'f-1' },
      { clave: CLAVE_LIVE },
    );
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error).toMatchObject({
      codigo: 'revision_requerida',
      mensaje: 'Revisa con el SII antes de timbrar.',
    });
    expect(solicitarFolios).toHaveBeenCalledWith(
      expect.objectContaining({ usuarioId: null }),
      expect.objectContaining({ nivel: 'timbrar', ambiente: 'produccion' }),
    );
  });

  it('timbraje incierto: 202 sin isError; repetir con la misma clave no pide otra vez', async () => {
    const m = repositorioMemoria();
    const solicitarFolios = vi.fn(
      async (): Promise<ResultadoFolios> => ({
        tipo: 'error',
        resultado: 'incierto',
        mensaje: { titulo: 'No sabemos si el SII timbró', detalle: 'Revisa en el SII.' },
        operacionId: 'op-i',
      }),
    );
    const deps = dependenciasPrueba(m, { solicitarFolios });
    const args = { ...base, nivel: 'timbrar', clave_idempotencia: 'f-1' };
    const r = await llamar(deps, 'folios_solicitar', args);
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ operacion_id: 'op-i' });
    expect(textoDe(r)).toContain('INCIERTO');
    expect(textoDe(r)).toContain('MISMA clave');
    const otra = await llamar(deps, 'folios_solicitar', args);
    expect(textoDe(otra)).toContain('Respuesta repetida');
    expect(solicitarFolios).toHaveBeenCalledTimes(1);
  });

  it('otro ambiente que el de la clave: ambiente_no_coincide', async () => {
    const m = repositorioMemoria();
    const r = await llamar(dependenciasPrueba(m), 'folios_solicitar', {
      ...base,
      ambiente: 'produccion',
      nivel: 'ensayo',
    });
    expect(r.structuredContent.error.codigo).toBe('ambiente_no_coincide');
  });
});
