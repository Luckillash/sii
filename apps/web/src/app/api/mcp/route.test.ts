import { beforeEach, describe, expect, it, vi } from 'vitest';

// Cableado del route MCP (PLAN-SAAS Fase 15): configuración, POST delegado en `manejarMcp`
// y 405 para GET y DELETE. El servidor se prueba en `server/mcp/`.

const { manejarMcp } = vi.hoisted(() => ({
  manejarMcp: vi.fn(async () => new Response(null, { status: 299 })),
}));
vi.mock('@/server/mcp', async (original) => ({
  ...(await original<typeof import('@/server/mcp')>()),
  manejarMcp,
}));

const { POST, GET, DELETE, runtime, dynamic, maxDuration } = await import('./route');

beforeEach(() => {
  manejarMcp.mockClear();
});

describe('/api/mcp', () => {
  it('Node.js, dinámica y maxDuration de 300 s (el lote y los folios)', () => {
    expect(runtime).toBe('nodejs');
    expect(dynamic).toBe('force-dynamic');
    expect(maxDuration).toBe(300);
  });

  it('POST: delega en manejarMcp', async () => {
    const peticion = new Request('https://boleteame.dev/api/mcp', { method: 'POST' });
    const r = await POST(peticion);
    expect(r.status).toBe(299);
    expect(manejarMcp).toHaveBeenCalledWith(peticion);
  });

  it.each([
    ['GET', GET],
    ['DELETE', DELETE],
  ])('%s: 405 con Allow: POST, sin tocar el servidor', async (_metodo, manejador) => {
    const r = manejador();
    expect(r.status).toBe(405);
    expect(r.headers.get('allow')).toBe('POST');
    expect(r.headers.get('cache-control')).toBe('no-store');
    expect(manejarMcp).not.toHaveBeenCalled();
  });
});
