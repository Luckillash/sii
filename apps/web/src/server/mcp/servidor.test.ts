import { describe, expect, it } from 'vitest';
import {
  CLAVE_LIVE,
  CLAVE_TEST,
  claveCompleta,
  dependenciasPrueba,
  EMPRESA,
  repositorioMemoria,
} from '../api-publica/repositorio-memoria.test-util';
import { manejarMcp, respuestaMetodoNoPermitido } from './index';
import { llamar, peticionMcp, rpc } from './pruebas.test-util';

// M0 del servidor MCP (PLAN-SAAS Fase 15): autenticación ANTES del protocolo, una sola
// RPC de autenticación por petición, `initialize` con las instrucciones según la clave y
// `tools/list` según sus alcances.

const OTRA_CLAVE = `sk_test_${'b'.repeat(64)}`;

describe('autenticación antes del protocolo', () => {
  it('sin clave: 401 no_autenticado con WWW-Authenticate, sin entrar al protocolo', async () => {
    const m = repositorioMemoria();
    const r = await rpc(dependenciasPrueba(m), 'initialize', {}, { clave: null });
    expect(r.status).toBe(401);
    expect(r.cabeceras.get('www-authenticate')).toBe('Bearer realm="boleteame"');
    expect(r.cabeceras.get('cache-control')).toBe('no-store');
    expect(r.cuerpo.error.codigo).toBe('no_autenticado');
    expect(m.llamadas).not.toContain('autenticar');
  });

  it.each([
    ['revocada', 401, 'clave_revocada'],
    ['vencida', 401, 'clave_vencida'],
    ['plan_sin_api', 403, 'plan_sin_api'],
  ] as const)('clave %s: %i %s con WWW-Authenticate', async (motivo, status, codigo) => {
    const m = repositorioMemoria({ claves: { [CLAVE_TEST]: motivo } });
    const r = await rpc(dependenciasPrueba(m), 'tools/list');
    expect(r.status).toBe(status);
    expect(r.cabeceras.get('www-authenticate')).toBe('Bearer realm="boleteame"');
    expect(r.cuerpo.error.codigo).toBe(codigo);
  });

  it('clave inexistente o mal formada: 401 clave_invalida', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    expect((await rpc(deps, 'tools/list', {}, { clave: OTRA_CLAVE })).cuerpo.error.codigo).toBe(
      'clave_invalida',
    );
    expect((await rpc(deps, 'tools/list', {}, { clave: 'sk_test_corta' })).status).toBe(401);
  });

  it('una sola RPC de autenticación por petición, aunque haya varias llamadas', async () => {
    const m = repositorioMemoria();
    const lote = [
      { jsonrpc: '2.0', id: 1, method: 'tools/list' },
      { jsonrpc: '2.0', id: 2, method: 'tools/call', params: { name: 'documentos_listar' } },
      { jsonrpc: '2.0', id: 3, method: 'tools/call', params: { name: 'documentos_listar' } },
    ];
    const r = await manejarMcp(peticionMcp(lote), dependenciasPrueba(m));
    expect(r.status).toBe(200);
    const cuerpo = await r.json();
    expect(cuerpo).toHaveLength(3);
    expect(cuerpo[1].result.structuredContent.objeto).toBe('lista');
    expect(m.llamadas.filter((l) => l === 'autenticar')).toHaveLength(1);
  });

  it('una falla inesperada al autenticar: 500 error_interno y a Sentry', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m, {
      repo: {
        ...m.repo,
        autenticar: async () => {
          throw new Error('base caída');
        },
      },
    });
    const r = await rpc(deps, 'tools/list');
    expect(r.status).toBe(500);
    expect(r.cuerpo.error.codigo).toBe('error_interno');
    expect(deps.capturar).toHaveBeenCalledWith(expect.any(Error), {
      api_publica_ruta: 'MCP autenticación',
    });
  });
});

describe('initialize', () => {
  it('sin sesión, JSON, no-store, con las instrucciones del ambiente de la clave', async () => {
    const m = repositorioMemoria();
    const r = await rpc(dependenciasPrueba(m), 'initialize', {
      protocolVersion: '2025-06-18',
      capabilities: {},
      clientInfo: { name: 'prueba', version: '1.0.0' },
    });
    expect(r.status).toBe(200);
    expect(r.cabeceras.get('content-type')).toMatch(/application\/json/);
    expect(r.cabeceras.get('cache-control')).toBe('no-store');
    expect(r.cabeceras.get('mcp-session-id')).toBeNull();
    expect(r.cabeceras.get('access-control-allow-origin')).toBeNull();
    const { result } = r.cuerpo;
    expect(result.protocolVersion).toBe('2025-06-18');
    expect(result.serverInfo).toMatchObject({ name: 'boleteame', version: '1.0.0' });
    expect(result.capabilities).toMatchObject({ tools: {}, resources: {}, prompts: {} });
    expect(result.instructions).toContain('CERTIFICACIÓN (sk_test_)');
    expect(result.instructions).toContain('«Por verificar»');
    expect(result.instructions).toContain('CLP');
    expect(result.instructions).toContain('MISMA clave');
    expect(result.instructions).toContain('https://boleteame.dev/docs/api');
    expect(result.instructions).toContain('indica empresa');
  });

  it('clave de producción y de una sola empresa', async () => {
    const m = repositorioMemoria({
      claves: { [CLAVE_LIVE]: { ambiente: 'produccion', empresaId: EMPRESA } },
    });
    const r = await rpc(
      dependenciasPrueba(m),
      'initialize',
      {
        protocolVersion: '2025-06-18',
        capabilities: {},
        clientInfo: { name: 'prueba', version: '1.0.0' },
      },
      { clave: CLAVE_LIVE },
    );
    expect(r.cuerpo.result.instructions).toContain('PRODUCCIÓN (sk_live_)');
    expect(r.cuerpo.result.instructions).toContain('puedes omitir el parámetro empresa');
  });
});

describe('tools/list según los alcances', () => {
  it('con todos los alcances: las 8 herramientas, con sus anotaciones', async () => {
    const m = repositorioMemoria();
    const r = await rpc(dependenciasPrueba(m), 'tools/list');
    // biome-ignore lint/suspicious/noExplicitAny: forma de tools/list.
    const herramientas = r.cuerpo.result.tools as any[];
    expect(herramientas.map((h) => h.name)).toEqual([
      'documentos_listar',
      'documentos_obtener',
      'documentos_descargar',
      'documentos_emitir',
      'documentos_emitir_lote',
      'folios_obtener',
      'folios_solicitar',
      'envios_obtener',
    ]);
    const por = Object.fromEntries(herramientas.map((h) => [h.name, h]));
    for (const n of [
      'documentos_listar',
      'documentos_obtener',
      'folios_obtener',
      'envios_obtener',
    ]) {
      expect(por[n].annotations).toMatchObject({ readOnlyHint: true });
    }
    expect(por.documentos_descargar.annotations).toMatchObject({ readOnlyHint: true });
    expect(por.documentos_emitir.annotations).toMatchObject({
      readOnlyHint: false,
      destructiveHint: true,
      idempotentHint: true,
    });
    expect(por.documentos_emitir_lote.annotations).toMatchObject({ destructiveHint: true });
    expect(por.folios_solicitar.annotations).toMatchObject({ destructiveHint: true });
    // Las destructivas piden ensayo/revisión, confirmación y la MISMA clave ante un incierto.
    expect(por.documentos_emitir.description).toContain('ensayo: true');
    expect(por.documentos_emitir.description).toContain('confirmación explícita');
    expect(por.documentos_emitir.description).toContain('MISMA clave_idempotencia');
    expect(por.folios_solicitar.description).toContain('nivel revision');
    expect(por.documentos_emitir_lote.description).toContain('MISMA clave_idempotencia');
  });

  it('los inputSchema salen de los esquemas de la API (estrictos, con la clave obligatoria)', async () => {
    const m = repositorioMemoria();
    const r = await rpc(dependenciasPrueba(m), 'tools/list');
    // biome-ignore lint/suspicious/noExplicitAny: forma de tools/list.
    const por = Object.fromEntries(r.cuerpo.result.tools.map((h: any) => [h.name, h]));
    const emitir = por.documentos_emitir.inputSchema;
    expect(emitir.type).toBe('object');
    expect(emitir.additionalProperties).toBe(false);
    expect(emitir.required).toEqual(
      expect.arrayContaining(['tipo_dte', 'lineas', 'clave_idempotencia']),
    );
    expect(Object.keys(emitir.properties)).toEqual(
      expect.arrayContaining(['empresa', 'receptor', 'descuento', 'ensayo']),
    );
    const folios = por.folios_solicitar.inputSchema;
    expect(folios.required).toEqual(expect.arrayContaining(['tipo_dte', 'cantidad', 'nivel']));
    expect(folios.required).not.toContain('clave_idempotencia');
    expect(por.documentos_descargar.inputSchema.properties.formato.enum).toEqual([
      'xml',
      'pdf_carta',
      'pdf_rollo',
    ]);
    expect(por.documentos_emitir_lote.inputSchema.properties.documentos.maxItems).toBe(25);
  });

  it('solo lectura de documentos: listar, obtener y descargar; sin prompt de emisión', async () => {
    const m = repositorioMemoria({ claves: { [CLAVE_TEST]: { alcances: ['documentos:leer'] } } });
    const deps = dependenciasPrueba(m);
    const r = await rpc(deps, 'tools/list');
    // biome-ignore lint/suspicious/noExplicitAny: forma de tools/list.
    expect(r.cuerpo.result.tools.map((h: any) => h.name)).toEqual([
      'documentos_listar',
      'documentos_obtener',
      'documentos_descargar',
    ]);
    // Sin prompts registrados, el servidor ni declara la capacidad.
    expect((await rpc(deps, 'prompts/list')).cuerpo.error.code).toBe(-32601);
  });

  it('una herramienta fuera de los alcances no existe para esa clave', async () => {
    const m = repositorioMemoria({
      claves: { [CLAVE_TEST]: claveCompleta({ alcances: ['folios:leer'] }) },
    });
    const deps = dependenciasPrueba(m);
    const r = await rpc(deps, 'tools/call', {
      name: 'documentos_emitir',
      arguments: { tipo_dte: 39, lineas: [], clave_idempotencia: 'x' },
    });
    expect(r.cuerpo.result.isError).toBe(true);
    expect(r.cuerpo.result.content[0].text).toContain('documentos_emitir not found');
    expect(deps.emitir).not.toHaveBeenCalled();
  });
});

describe('protocolo', () => {
  it('argumentos que no calzan con el esquema: error de la herramienta, sin llamar a la API', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const r = await llamar(deps, 'documentos_emitir', {
      tipo_dte: 33,
      lineas: [{ nombre: 'x', cantidad: 1, precio: 1 }],
      clave_idempotencia: 'k-1',
    });
    expect(r.isError).toBe(true);
    expect(r.content[0].text).toContain('Usa 39 (boleta) o 41 (boleta exenta).');
    expect(deps.emitir).not.toHaveBeenCalled();
  });

  it('una notificación responde 202 sin cuerpo', async () => {
    const m = repositorioMemoria();
    const r = await manejarMcp(
      peticionMcp({ jsonrpc: '2.0', method: 'notifications/initialized' }),
      dependenciasPrueba(m),
    );
    expect(r.status).toBe(202);
  });

  it('GET y DELETE: 405 con Allow: POST', async () => {
    const r = respuestaMetodoNoPermitido();
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect((await r.json()).error.code).toBe(-32000);
  });
});

describe('recurso y prompt', () => {
  it('boleteame://openapi entrega la especificación de /api/v1', async () => {
    const m = repositorioMemoria();
    const deps = dependenciasPrueba(m);
    const lista = await rpc(deps, 'resources/list');
    expect(lista.cuerpo.result.resources).toEqual([
      expect.objectContaining({ uri: 'boleteame://openapi', mimeType: 'application/json' }),
    ]);
    const r = await rpc(deps, 'resources/read', { uri: 'boleteame://openapi' });
    const especificacion = JSON.parse(r.cuerpo.result.contents[0].text);
    expect(especificacion.openapi).toBe('3.1.0');
    expect(Object.keys(especificacion.paths)).toContain('/documentos');
  });

  it('emitir_boleta guía ensayo, confirmación y la misma clave', async () => {
    const m = repositorioMemoria();
    const r = await rpc(dependenciasPrueba(m), 'prompts/get', {
      name: 'emitir_boleta',
      arguments: { detalle: '2 cafés a 1.500' },
    });
    const texto = r.cuerpo.result.messages[0].content.text;
    expect(texto).toContain('2 cafés a 1.500');
    expect(texto).toContain('ensayo: true');
    expect(texto).toContain('MISMA clave_idempotencia');
  });
});
