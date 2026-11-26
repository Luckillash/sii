import { describe, expect, it } from 'vitest';
import { GET as servidorAutorizacion } from '../../oauth-authorization-server/[[...ruta]]/route';
import { GET as openid } from '../../openid-configuration/[[...ruta]]/route';
import { GET as recursoProtegido } from './route';

// Descubrimiento de OAuth (PLAN-SAAS Fase 15, D9): ante el 401 de `/api/mcp`, Claude Code
// busca OAuth en estas rutas. Tienen que responder 404 en JSON (no la página 404 de Next en
// HTML, que mostraba «JSON Parse error: Unrecognized token '<'») y decir cómo autenticarse.

describe('/.well-known de OAuth', () => {
  it.each([
    ['oauth-protected-resource', recursoProtegido],
    ['oauth-authorization-server', servidorAutorizacion],
    ['openid-configuration', openid],
  ])('%s: 404 en JSON con la explicación de la API key', async (_ruta, manejador) => {
    const r = manejador();
    expect(r.status).toBe(404);
    expect(r.headers.get('content-type')).toContain('application/json');
    expect(r.headers.get('cache-control')).toBe('no-store');
    const cuerpo = await r.json();
    expect(cuerpo.error).toBe('not_found');
    expect(cuerpo.error_description).toContain('no usa OAuth');
    expect(cuerpo.error_description).toContain('Authorization: Bearer sk_test_');
    expect(cuerpo.error_description).toContain('/docs/api#mcp');
  });
});
