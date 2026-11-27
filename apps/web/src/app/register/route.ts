import { respuestaSinOAuth } from '@/server/mcp';

// `/register`: registro dinámico de clientes OAuth (RFC 7591). Sin metadatos de OAuth en
// `/.well-known/*`, el SDK de MCP toma la raíz como servidor de autorización y hace
// `POST /register`. Antes el proxy lo redirigía al login (HTML) y Claude Code mostraba
// «JSON Parse error: Unrecognized token '<'» para un servidor sin clave (verificado en su
// log el 2026-11-27). Boletéame no usa OAuth (PLAN-SAAS D9): 404 en JSON con la
// explicación. Ruta pública exacta en `lib/rutas.ts`; slug reservado (migración 0021).

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';

export function POST(): Response {
  return respuestaSinOAuth();
}

export function GET(): Response {
  return respuestaSinOAuth();
}
