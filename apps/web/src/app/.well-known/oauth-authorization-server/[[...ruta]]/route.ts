import { respuestaSinOAuth } from '@/server/mcp';

// `/.well-known/oauth-authorization-server` (con o sin sufijo de ruta): 404 en JSON y no la página 404 de Next,
// para que un cliente MCP que busca OAuth tras el 401 de `/api/mcp` muestre un error
// legible. Boletéame no usa OAuth (PLAN-SAAS D9). Ver `respuestaSinOAuth`.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function GET(): Response {
  return respuestaSinOAuth();
}
