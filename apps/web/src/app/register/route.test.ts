import { describe, expect, it } from 'vitest';
import { esRutaPublica } from '@/lib/rutas';
import { GET, POST } from './route';

// `/register` (PLAN-SAAS Fase 15, D9): el SDK de MCP intenta el registro dinámico de
// clientes OAuth tras el 401 de `/api/mcp`. Tiene que ser pública (no redirigir al login)
// y responder 404 en JSON con la explicación de la API key.

describe('/register', () => {
  it('es pública para el proxy', () => {
    expect(esRutaPublica('/register')).toBe(true);
    expect(esRutaPublica('/register/otra')).toBe(false);
  });

  it.each([
    ['POST', POST],
    ['GET', GET],
  ])('%s: 404 en JSON con la explicación', async (_metodo, manejador) => {
    const r = manejador();
    expect(r.status).toBe(404);
    expect(r.headers.get('content-type')).toContain('application/json');
    const cuerpo = await r.json();
    expect(cuerpo.error).toBe('not_found');
    expect(cuerpo.error_description).toContain('Authorization: Bearer sk_test_');
  });
});
