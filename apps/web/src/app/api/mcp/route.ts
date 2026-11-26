import { manejarMcp, respuestaMetodoNoPermitido } from '@/server/mcp';

// `POST /api/mcp`: servidor MCP remoto de Boletéame (PLAN-SAAS Fase 15), Streamable HTTP
// sin estado y con respuestas JSON. La autorización es la API key (`Authorization: Bearer
// sk_test_…|sk_live_…`), igual que `/api/v1`; `/api/*` es público para el proxy
// (`lib/rutas.ts`). Sin CORS: lo usan agentes, no navegadores. `GET` (SSE) y `DELETE`
// (cerrar sesión) no aplican sin sesiones: 405.

export const runtime = 'nodejs';
export const dynamic = 'force-dynamic';
// 300 s y no 60: un mismo route atiende todas las herramientas, y dos de ellas necesitan
// lo mismo que su ruta de `/api/v1`: `documentos_emitir_lote` (presupuesto de 200 s más la
// última emisión, `server/api-publica/lote.ts`) y `folios_solicitar` (asistente `of_*` del
// SII, varias peticiones de hasta 45 s). Con 60 s el lote se cortaría a mitad y dejaría la
// clave en curso hasta que venza su arriendo. Las lecturas terminan en segundos igual.
export const maxDuration = 300;

export function POST(request: Request): Promise<Response> {
  return manejarMcp(request);
}

export function GET(): Response {
  return respuestaMetodoNoPermitido();
}

export function DELETE(): Response {
  return respuestaMetodoNoPermitido();
}
