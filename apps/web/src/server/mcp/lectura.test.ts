import { describe, expect, it } from 'vitest';
import {
  CLAVE_TEST,
  dependenciasPrueba,
  EMPRESA,
  EMPRESA_2,
  filaDocumento,
  filaEnvio,
  OTRA_ORG,
  RUT_EMPRESA,
  RUT_EMPRESA_2,
  repositorioMemoria,
} from '../api-publica/repositorio-memoria.test-util';
import { llamar, textoDe } from './pruebas.test-util';

// M1 del servidor MCP (PLAN-SAAS Fase 15): las herramientas de lectura son la MISMA API
// `GET /documentos`, `/documentos/{id}`, `/folios` y `/envios/{id}`: aislamiento por
// organización, empresa y ambiente, filtros y errores con su código.

const CAF = {
  id: '77777777-0000-4000-8000-000000000001',
  ambiente: 'certificacion' as const,
  tipo_dte: 39,
  folio_desde: 41,
  folio_hasta: 45,
  siguiente_folio: 43,
  estado: 'activo' as const,
  fecha_autorizacion: '2026-11-15',
};

describe('documentos_listar', () => {
  it('lista las boletas de la organización y el ambiente de la clave', async () => {
    const propia = filaDocumento({ folio: 1 });
    const m = repositorioMemoria({
      documentos: [
        propia,
        filaDocumento({ organizacion_id: OTRA_ORG, folio: 2 }),
        filaDocumento({ ambiente: 'produccion', folio: 3 }),
      ],
    });
    const r = await llamar(dependenciasPrueba(m), 'documentos_listar', {});
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ objeto: 'lista', tiene_mas: false });
    expect(r.structuredContent.datos.map((d: { id: string }) => d.id)).toEqual([propia.id]);
    // El mismo JSON va como texto, para los clientes que no leen structuredContent.
    expect(JSON.parse(r.content.at(-1).text)).toEqual(r.structuredContent);
  });

  it('filtra por empresa (RUT), estado y pagina con cursor', async () => {
    const m = repositorioMemoria({
      documentos: [
        filaDocumento({ empresa_id: EMPRESA, creado_en: '2026-11-18T12:00:01+00:00' }),
        filaDocumento({ empresa_id: EMPRESA_2, creado_en: '2026-11-18T12:00:02+00:00' }),
        filaDocumento({
          empresa_id: EMPRESA_2,
          estado: 'aceptado',
          creado_en: '2026-11-18T12:00:03+00:00',
        }),
      ],
    });
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_listar', { empresa: RUT_EMPRESA_2, limite: 1 });
    expect(r.structuredContent.datos).toHaveLength(1);
    expect(r.structuredContent.datos[0].empresa.rut).toBe(RUT_EMPRESA_2);
    expect(r.structuredContent.tiene_mas).toBe(true);
    const siguiente = await llamar(deps, 'documentos_listar', {
      empresa: RUT_EMPRESA_2,
      cursor: r.structuredContent.siguiente_cursor,
    });
    expect(siguiente.structuredContent.datos).toHaveLength(1);
    expect(siguiente.structuredContent.datos[0].id).not.toBe(r.structuredContent.datos[0].id);

    const aceptadas = await llamar(deps, 'documentos_listar', {
      estado: ['aceptado', 'rechazado'],
    });
    expect(aceptadas.structuredContent.datos.map((d: { estado: string }) => d.estado)).toEqual([
      'aceptado',
    ]);
  });

  it('una clave de una sola empresa no ve las boletas de otra', async () => {
    const m = repositorioMemoria({
      claves: { [CLAVE_TEST]: { empresaId: EMPRESA } },
      documentos: [
        filaDocumento({ empresa_id: EMPRESA }),
        filaDocumento({ empresa_id: EMPRESA_2 }),
      ],
    });
    const r = await llamar(dependenciasPrueba(m), 'documentos_listar', {});
    expect(r.structuredContent.datos).toHaveLength(1);
    expect(r.structuredContent.datos[0].empresa.id).toBe(EMPRESA);
    const otra = await llamar(dependenciasPrueba(m), 'documentos_listar', {
      empresa: RUT_EMPRESA_2,
    });
    expect(otra.isError).toBe(true);
    expect(otra.structuredContent.error.codigo).toBe('empresa_no_permitida');
  });

  it('un filtro inválido vuelve con campos', async () => {
    const m = repositorioMemoria();
    const r = await llamar(dependenciasPrueba(m), 'documentos_listar', { desde: '18-11-2026' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error).toMatchObject({
      codigo: 'parametro_invalido',
      campos: { desde: 'Usa una fecha AAAA-MM-DD.' },
    });
    expect(textoDe(r)).toContain('- desde: Usa una fecha AAAA-MM-DD.');
  });
});

describe('documentos_obtener', () => {
  it('la boleta con sus líneas', async () => {
    const doc = filaDocumento();
    const m = repositorioMemoria({ documentos: [doc] });
    const r = await llamar(dependenciasPrueba(m), 'documentos_obtener', { id: doc.id });
    expect(r.structuredContent).toMatchObject({
      objeto: 'documento',
      id: doc.id,
      folio: 43,
      totales: { total: 1190 },
      lineas: [{ nombre: 'Café' }],
    });
  });

  it('de otra organización: no_encontrado, como error de la herramienta', async () => {
    const ajena = filaDocumento({ organizacion_id: OTRA_ORG });
    const m = repositorioMemoria({ documentos: [ajena] });
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_obtener', { id: ajena.id });
    expect(r.isError).toBe(true);
    expect(r.structuredContent).toEqual({
      error: {
        codigo: 'no_encontrado',
        mensaje:
          'No encontramos ese recurso. Revisa el id y que pertenezca a la empresa y al ambiente de tu API key.',
      },
    });
    expect(deps.capturar).not.toHaveBeenCalled();
  });

  it('de otro ambiente que el de la clave: no_encontrado', async () => {
    const produccion = filaDocumento({ ambiente: 'produccion' });
    const m = repositorioMemoria({ documentos: [produccion] });
    const r = await llamar(dependenciasPrueba(m), 'documentos_obtener', { id: produccion.id });
    expect(r.structuredContent.error.codigo).toBe('no_encontrado');
  });

  it('un id que no es UUID: no_encontrado (como la API)', async () => {
    const m = repositorioMemoria();
    const r = await llamar(dependenciasPrueba(m), 'documentos_obtener', { id: '../folios' });
    expect(r.structuredContent.error.codigo).toBe('no_encontrado');
  });
});

describe('folios_obtener', () => {
  it('disponibles por tipo con sus CAF', async () => {
    const m = repositorioMemoria({ cafs: [CAF] });
    const r = await llamar(dependenciasPrueba(m), 'folios_obtener', {
      empresa: RUT_EMPRESA,
      tipo_dte: 39,
    });
    expect(r.structuredContent).toMatchObject({
      objeto: 'folios',
      ambiente: 'certificacion',
      tipos: [{ tipo_dte: 39, disponibles: 3, siguiente_folio: 43, estado: 'ok' }],
    });
  });

  it('sin empresa, con una clave para todas: empresa_requerida', async () => {
    const m = repositorioMemoria({ cafs: [CAF] });
    const r = await llamar(dependenciasPrueba(m), 'folios_obtener', {});
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('empresa_requerida');
  });
});

describe('envios_obtener', () => {
  it('el envío con sus boletas', async () => {
    const envio = filaEnvio();
    const doc = filaDocumento({ envio_id: envio.id });
    const m = repositorioMemoria({ envios: [envio], documentos: [doc] });
    const r = await llamar(dependenciasPrueba(m), 'envios_obtener', { id: envio.id });
    expect(r.structuredContent).toMatchObject({
      objeto: 'envio',
      id: envio.id,
      track_id: '34015200',
      documentos: [{ id: doc.id, folio: 43 }],
    });
  });

  it('de otra organización: no_encontrado', async () => {
    const envio = filaEnvio({ organizacion_id: OTRA_ORG });
    const m = repositorioMemoria({ envios: [envio] });
    const r = await llamar(dependenciasPrueba(m), 'envios_obtener', { id: envio.id });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('no_encontrado');
  });
});
