-- =============================================================================
-- 0021 · Slugs reservados de OAuth (PLAN-SAAS Fase 15)
--
-- Reemplaza el check `organizaciones_slug_no_reservado` de la 0020 (drop + add) con la
-- lista de `SLUGS_RESERVADOS` (apps/web/src/lib/rutas.ts) más cuatro slugs:
--
--   register   la ruta `/register` (app/register/route.ts), que responde 404 en JSON al
--              registro dinámico de clientes OAuth que intenta un cliente MCP sin clave
--              tras el 401 de `/api/mcp` (el SDK de MCP, sin metadatos de OAuth, usa
--              `<raíz>/register`). Sin la ruta, el proxy lo mandaba al login (HTML).
--   authorize, token, oauth
--              rutas previsibles del OAuth 2.1 de D9.
--
-- Antes de escribirla se revisó que ninguna organización use uno de los cuatro
-- (2026-11-27). El `add constraint` valida todas las filas: si alguna usara uno, la
-- migración falla entera (23514) sin cambiar nada. Los marcadores
-- `slugs-reservados:inicio/fin` los lee `apps/web/src/lib/slugs-reservados-db.test.ts`.
-- Verificación: `supabase/verificaciones/0021_slugs_oauth.sql`.
-- =============================================================================

set local lock_timeout = '5s';

alter table public.organizaciones drop constraint organizaciones_slug_no_reservado;

alter table public.organizaciones
  add constraint organizaciones_slug_no_reservado check (slug <> all (array[
    -- slugs-reservados:inicio
    'admin',
    'api',
    'app',
    'apple-icon',
    'auth',
    'authorize',
    'ayuda',
    'bienvenida',
    'configuracion',
    'contacto',
    'crear-cuenta',
    'cuenta',
    'docs',
    'estado',
    'icon',
    'ingresar',
    'invitacion',
    'legal',
    'monitoring',
    'oauth',
    'opengraph-image',
    'precios',
    'privacidad',
    'recuperar',
    'register',
    'restablecer',
    'soporte',
    'terminos',
    'token',
    'twitter-image'
    -- slugs-reservados:fin
  ]::text[]));

comment on constraint organizaciones_slug_no_reservado on public.organizaciones is
  'El slug no puede ser una ruta de primer nivel de la app. Misma lista que SLUGS_RESERVADOS (apps/web/src/lib/rutas.ts); la prueba slugs-reservados-db.test.ts las compara. Migraciones 0020 y 0021.';
