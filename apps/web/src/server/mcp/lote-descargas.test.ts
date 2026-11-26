import { describe, expect, it, vi } from 'vitest';
import {
  BOLETA,
  dependenciasPrueba,
  filaDocumento,
  OTRA_ORG,
  repositorioMemoria,
} from '../api-publica/repositorio-memoria.test-util';
import { MAXIMO_ARCHIVO_BYTES } from './adaptador';
import { llamar, textoDe } from './pruebas.test-util';

// M3 del servidor MCP (PLAN-SAAS Fase 15): `documentos_emitir_lote` es `POST
// /documentos/lote` (claves `<clave>#n`, repetible con la misma clave) y
// `documentos_descargar` reenvía el XML como texto y el PDF como recurso embebido en
// base64, con un tope de bytes.

describe('documentos_emitir_lote', () => {
  it('emite cada boleta con <clave>#n; repetir el lote no duplica', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const args = {
      documentos: [BOLETA, { ...BOLETA, lineas: [{ nombre: 'Té', cantidad: 1, precio: 990 }] }],
      clave_idempotencia: 'lote-1',
    };
    const r = await llamar(deps, 'documentos_emitir_lote', args);
    expect(r.isError).toBeUndefined();
    expect(r.structuredContent).toMatchObject({ objeto: 'lote', procesados: 2, pendientes: 0 });
    expect(
      r.structuredContent.resultados.map(
        (x: { clave_idempotencia: string }) => x.clave_idempotencia,
      ),
    ).toEqual(['lote-1#1', 'lote-1#2']);
    expect(deps.emitir).toHaveBeenCalledTimes(2);

    const otra = await llamar(deps, 'documentos_emitir_lote', args);
    expect(textoDe(otra)).toContain('Respuesta repetida');
    expect(r.structuredContent.avisos_mcp).toBeUndefined();
    expect(otra.structuredContent).toEqual({
      ...r.structuredContent,
      avisos_mcp: [expect.stringContaining('Respuesta repetida')],
    });
    expect(deps.emitir).toHaveBeenCalledTimes(2);
  });

  it('una boleta inválida: no se emite ninguna y los campos vienen por índice', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_emitir_lote', {
      documentos: [BOLETA, { ...BOLETA, receptor: { rut: '11111111-2' } }],
      clave_idempotencia: 'lote-1',
    });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('datos_invalidos');
    expect(Object.keys(r.structuredContent.error.campos)).toContain('documentos.1.receptor.rut');
    expect(deps.emitir).not.toHaveBeenCalled();
  });

  it('con pendientes por tiempo: avisa repetir con la misma clave', async () => {
    const m = repositorioMemoria();
    let t = Date.parse('2026-11-18T12:00:00Z');
    const deps = dependenciasPrueba(m, {
      // Cada lectura del reloj avanza 150 s: la segunda boleta ya no alcanza.
      reloj: () => {
        const d = new Date(t);
        t += 150_000;
        return d;
      },
    });
    const r = await llamar(deps, 'documentos_emitir_lote', {
      documentos: [BOLETA, BOLETA],
      clave_idempotencia: 'lote-1',
    });
    expect(r.structuredContent.pendientes).toBe(1);
    expect(textoDe(r)).toContain('Quedaron 1 boletas pendientes');
    expect(textoDe(r)).toContain('MISMA clave_idempotencia');
  });
});

describe('documentos_descargar', () => {
  const doc = () => filaDocumento();

  it('xml: los bytes ISO-8859-1 como texto', async () => {
    const d = doc();
    const m = repositorioMemoria({ documentos: [d] });
    // «Señor» en ISO-8859-1: la ñ es un solo byte (0xF1).
    const xml = Buffer.from(
      '<?xml version="1.0" encoding="ISO-8859-1"?><DTE>Señor Ñandú</DTE>',
      'latin1',
    );
    const deps = dependenciasPrueba(m, {
      descargar: vi.fn(async () => new Response(xml, { status: 200 })),
    });
    const r = await llamar(deps, 'documentos_descargar', { id: d.id, formato: 'xml' });
    expect(r.isError).toBeUndefined();
    expect(r.content[1]).toEqual({
      type: 'text',
      text: '<?xml version="1.0" encoding="ISO-8859-1"?><DTE>Señor Ñandú</DTE>',
    });
    // Sin `structuredContent`: Claude Code le pasaría al modelo solo ese JSON, sin el XML.
    expect(r.structuredContent).toBeUndefined();
    expect(JSON.parse(r.content[2].text)).toMatchObject({
      objeto: 'archivo',
      documento_id: d.id,
      formato: 'xml',
      nombre: expect.stringMatching(/\.xml$/),
      bytes: xml.byteLength,
    });
    expect(deps.enlace).toHaveBeenCalledWith(expect.anything(), d.id, 'xml');
  });

  it('pdf_rollo: recurso embebido en base64', async () => {
    const d = doc();
    const m = repositorioMemoria({ documentos: [d] });
    const pdf = Buffer.from('%PDF-1.7\n%âãÏÓ\nfin', 'latin1');
    const deps = dependenciasPrueba(m, {
      descargar: vi.fn(async () => new Response(pdf, { status: 200 })),
    });
    const r = await llamar(deps, 'documentos_descargar', { id: d.id, formato: 'pdf_rollo' });
    expect(r.content[2]).toEqual({
      type: 'resource',
      resource: {
        uri: `boleteame://documentos/${d.id}/pdf_rollo`,
        mimeType: 'application/pdf',
        blob: pdf.toString('base64'),
      },
    });
    expect(r.structuredContent).toBeUndefined();
    expect(JSON.parse(r.content[1].text)).toMatchObject({
      formato: 'pdf_rollo',
      tipo_contenido: 'application/pdf',
    });
    expect(deps.enlace).toHaveBeenCalledWith(expect.anything(), d.id, 'pdf_rollo');
  });

  it('sobre el tope de bytes: error claro con la ruta de la API REST', async () => {
    const d = doc();
    const m = repositorioMemoria({ documentos: [d] });
    const deps = dependenciasPrueba(m, {
      descargar: vi.fn(
        async () => new Response(new Uint8Array(MAXIMO_ARCHIVO_BYTES + 1), { status: 200 }),
      ),
    });
    const r = await llamar(deps, 'documentos_descargar', { id: d.id, formato: 'pdf_carta' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('archivo_muy_grande');
    expect(r.structuredContent.error.mensaje).toContain(
      `GET /api/v1/documentos/${d.id}/pdf?formato=carta`,
    );
  });

  it('sobre el tope sin Content-Length (en streaming): también se corta', async () => {
    const d = doc();
    const m = repositorioMemoria({ documentos: [d] });
    const trozo = new Uint8Array(64 * 1024);
    const cuerpo = new ReadableStream<Uint8Array>({
      pull(c) {
        c.enqueue(trozo);
      },
    });
    const deps = dependenciasPrueba(m, {
      descargar: vi.fn(async () => new Response(cuerpo, { status: 200 })),
    });
    const r = await llamar(deps, 'documentos_descargar', { id: d.id, formato: 'xml' });
    expect(r.structuredContent.error.codigo).toBe('archivo_muy_grande');
  });

  it('boleta anulada sin PDF y boleta ajena: no_encontrado', async () => {
    const anulada = filaDocumento({ estado: 'anulado' });
    const ajena = filaDocumento({ organizacion_id: OTRA_ORG });
    const m = repositorioMemoria({ documentos: [anulada, ajena] });
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_descargar', { id: anulada.id, formato: 'pdf_carta' });
    expect(r.isError).toBe(true);
    expect(r.structuredContent.error.codigo).toBe('no_encontrado');
    expect(r.structuredContent.error.mensaje).toContain('anulada');
    const otra = await llamar(deps, 'documentos_descargar', { id: ajena.id, formato: 'xml' });
    expect(otra.structuredContent.error.codigo).toBe('no_encontrado');
    expect(deps.enlace).not.toHaveBeenCalled();
  });
});
