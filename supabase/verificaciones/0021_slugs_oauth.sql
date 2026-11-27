-- Verificación de la migración 0021_slugs_oauth en el proyecto de Supabase (producción).
--
-- SOLO LECTURA: no escribe nada. Se ejecuta tal cual en el SQL Editor, con el MCP
-- `execute_sql` o con `supabase db query --read-only`. Cada fila es una comprobación:
-- todas deben salir con ok = true.
--
-- 4 comprobaciones: 1 el check de slugs reservados existe, está validado y su lista es
-- exactamente `SLUGS_RESERVADOS` (30 slugs, con register, authorize, token y oauth); 2
-- ninguna organización usa un slug reservado; 3 el comentario del check nombra la 0021; 4
-- migración registrada.
--
-- Antes de migrar sale true la 2 (y la 1 sale false: el check tiene los 26 de la 0020).

with esperados(slug) as (
  values ('admin'), ('api'), ('app'), ('apple-icon'), ('auth'), ('authorize'), ('ayuda'),
         ('bienvenida'), ('configuracion'), ('contacto'), ('crear-cuenta'), ('cuenta'),
         ('docs'), ('estado'), ('icon'), ('ingresar'), ('invitacion'), ('legal'),
         ('monitoring'), ('oauth'), ('opengraph-image'), ('precios'), ('privacidad'),
         ('recuperar'), ('register'), ('restablecer'), ('soporte'), ('terminos'), ('token'),
         ('twitter-image')
),
chequeo as (
  select c.convalidated,
         obj_description(c.oid, 'pg_constraint') as comentario,
         array(select m[1] from regexp_matches(pg_get_constraintdef(c.oid), '''([a-z0-9-]+)''', 'g') as m) as slugs
  from pg_constraint c
  where c.conrelid = 'public.organizaciones'::regclass and c.conname = 'organizaciones_slug_no_reservado'
)
select n, verificacion, ok, detalle
from (
  select 1 as n,
         'organizaciones_slug_no_reservado existe, está validado y su lista es exactamente SLUGS_RESERVADOS (30 slugs)' as verificacion,
         coalesce((select convalidated
                          and (select array_agg(s order by s) from unnest(slugs) s)
                              = (select array_agg(slug order by slug) from esperados)
                   from chequeo), false) as ok,
         (select cardinality(slugs)::text || ' slugs en el check' from chequeo) as detalle
  union all
  select 2, 'ninguna organización usa un slug reservado',
         not exists (select 1 from public.organizaciones o join esperados e on e.slug = o.slug),
         (select string_agg(o.slug, ', ') from public.organizaciones o join esperados e on e.slug = o.slug)
  union all
  select 3, 'el comentario del check nombra la 0021',
         coalesce((select comentario like '%0021%' from chequeo), false),
         (select comentario from chequeo)
  union all
  select 4, 'migración 0021 registrada',
         exists (select 1 from supabase_migrations.schema_migrations where version = '0021'),
         (select string_agg(version, ', ' order by version) from supabase_migrations.schema_migrations
           where version >= '0019')
) v
order by n;
