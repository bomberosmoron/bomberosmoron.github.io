-- =====================================================================
-- Plataforma · HidraMap: capas de referencia (jurisdicción y destacamentos)
-- Ejecutalo en Supabase > SQL Editor DESPUÉS de 008.
-- =====================================================================
-- Cada capa es un GeoJSON (FeatureCollection) que el mapa dibuja debajo de los hidrantes.
-- Propiedades que entiende la app en cada elemento:
--   nombre  texto que se muestra
--   clase   'zona' (polígono con color) o 'destacamento' (punto con etiqueta)
--   color   color de la zona, ej. '#F9A825'
-- La ven todos los que tienen acceso a HidraMap. Solo la modifican los administradores de HidraMap.
-- Datos iniciales: capa "Jurisdicción BVM" del mapa de Google My Maps "HIDRANTES BVM 2026".
-- =====================================================================

create table if not exists public.hidramap_capas (
  id          text primary key,
  nombre      text not null,
  orden       int  not null default 0,
  geojson     jsonb not null check (geojson ->> 'type' = 'FeatureCollection'),
  updated_at  timestamptz not null default now()
);

alter table public.hidramap_capas enable row level security;
drop policy if exists "ver capas de hidramap" on public.hidramap_capas;
create policy "ver capas de hidramap" on public.hidramap_capas
  for select to authenticated using (app_role('hidramap') is not null);
grant select on public.hidramap_capas to authenticated;

-- Crear o reemplazar una capa (administradores de HidraMap)
create or replace function public.hidramap_guardar_capa(p_id text, p_nombre text, p_geojson jsonb, p_orden int default 0)
  returns void
  language plpgsql security definer set search_path = public as $$
begin
  if app_role('hidramap') is distinct from 'admin' then
    raise exception 'Solo los administradores de HidraMap pueden cambiar las capas';
  end if;
  if coalesce(trim(p_id), '') = '' or coalesce(trim(p_nombre), '') = '' then raise exception 'Falta el nombre de la capa'; end if;
  if p_geojson ->> 'type' is distinct from 'FeatureCollection' then raise exception 'El archivo de la capa no es válido'; end if;
  insert into hidramap_capas (id, nombre, geojson, orden) values (trim(p_id), trim(p_nombre), p_geojson, p_orden)
  on conflict (id) do update set nombre = excluded.nombre, geojson = excluded.geojson, orden = excluded.orden, updated_at = now();
end $$;

create or replace function public.hidramap_borrar_capa(p_id text) returns void
  language plpgsql security definer set search_path = public as $$
begin
  if app_role('hidramap') is distinct from 'admin' then
    raise exception 'Solo los administradores de HidraMap pueden cambiar las capas';
  end if;
  delete from hidramap_capas where id = p_id;
end $$;

revoke all on function public.hidramap_guardar_capa(text, text, jsonb, int) from public, anon;
revoke all on function public.hidramap_borrar_capa(text)                    from public, anon;
grant execute on function public.hidramap_guardar_capa(text, text, jsonb, int) to authenticated;
grant execute on function public.hidramap_borrar_capa(text)                    to authenticated;

-- ---------- Datos iniciales: jurisdicción y destacamentos ----------
insert into public.hidramap_capas (id, nombre, orden, geojson) values (
  'jurisdiccion', 'Jurisdicción y destacamentos', 1,
  '{"type":"FeatureCollection","features":[{"type":"Feature","properties":{"nombre":"Zona Cuartel Central","clase":"zona","color":"#F9A825"},"geometry":{"type":"Polygon","coordinates":[[[-58.653358,-34.631286],[-58.648739,-34.630995],[-58.621519,-34.632657],[-58.617823,-34.619997],[-58.613312,-34.62349],[-58.610393,-34.627327],[-58.609607,-34.627997],[-58.605764,-34.632095],[-58.601967,-34.636552],[-58.59495,-34.644822],[-58.593399,-34.644776],[-58.592072,-34.644702],[-58.581844,-34.643017],[-58.580692,-34.649345],[-58.58322,-34.65056],[-58.619555,-34.683367],[-58.631102,-34.673783],[-58.662909,-34.667553],[-58.662013,-34.663728],[-58.656783,-34.642661],[-58.653559,-34.632009],[-58.653358,-34.631286]]]}},{"type":"Feature","properties":{"nombre":"Zona Destacamento 2","clase":"zona","color":"#A52714"},"geometry":{"type":"Polygon","coordinates":[[[-58.667352,-34.68583],[-58.662867,-34.667729],[-58.63106,-34.673959],[-58.619427,-34.683442],[-58.640168,-34.702205],[-58.642286,-34.703718],[-58.648473,-34.699983],[-58.655154,-34.695948],[-58.662622,-34.689937],[-58.663485,-34.689611],[-58.663318,-34.689004],[-58.663905,-34.688902],[-58.66445,-34.68844],[-58.665718,-34.687244],[-58.667394,-34.685977],[-58.667352,-34.68583]]]}},{"type":"Feature","properties":{"nombre":"Zona Destacamento 1","clase":"zona","color":"#7CB342"},"geometry":{"type":"Polygon","coordinates":[[[-58.566698,-34.625763],[-58.572111,-34.628613],[-58.588713,-34.605879],[-58.592672,-34.607831],[-58.616334,-34.587142],[-58.616463,-34.590781],[-58.617922,-34.59608],[-58.618866,-34.596893],[-58.619081,-34.597953],[-58.621269,-34.601838],[-58.620863,-34.603967],[-58.619833,-34.605168],[-58.620176,-34.608876],[-58.621721,-34.610501],[-58.620906,-34.612479],[-58.619962,-34.613715],[-58.620348,-34.615269],[-58.617651,-34.619821],[-58.61314,-34.623314],[-58.610216,-34.627083],[-58.609548,-34.627656],[-58.608961,-34.628213],[-58.605592,-34.631918],[-58.59495,-34.644822],[-58.59224,-34.64459],[-58.590355,-34.644279],[-58.570173,-34.641166],[-58.570881,-34.638174],[-58.567738,-34.638165],[-58.564208,-34.637688],[-58.564219,-34.637565],[-58.561612,-34.637017],[-58.562151,-34.636105],[-58.556054,-34.634475],[-58.566569,-34.6257],[-58.566698,-34.625763]]]}},{"type":"Feature","properties":{"nombre":"Cuartel Central","clase":"destacamento"},"geometry":{"type":"Point","coordinates":[-58.62771,-34.660713]}},{"type":"Feature","properties":{"nombre":"Destacamento 1","clase":"destacamento"},"geometry":{"type":"Point","coordinates":[-58.589014,-34.630932]}},{"type":"Feature","properties":{"nombre":"Destacamento 2","clase":"destacamento"},"geometry":{"type":"Point","coordinates":[-58.650469,-34.6962]}}]}'::jsonb
)
on conflict (id) do update set nombre = excluded.nombre, geojson = excluded.geojson, orden = excluded.orden, updated_at = now();
