-- =====================================================================
-- Plataforma · Guardias de Fiestas · revisión antes de abrir la anotación
-- Ejecutalo en Supabase > SQL Editor DESPUÉS de 008 y 009. Se puede correr más de una vez.
-- =====================================================================
-- 1) El detalle de la jefatura trae apellido, nombre y mail completos (antes "Apellido I."),
--    así la planilla sirve para armar la lista de ingreso.
-- 2) Los totales y el detalle cuentan solo cuentas activas: si alguien pasa a "baja",
--    deja de sumar (su anotación se conserva y vuelve a contar si se reactiva).
-- 3) No se puede anotar, cambiar ni cancelar una guardia cuya fecha ya pasó
--    (hora de Argentina). La guardia nocturna se puede tocar hasta el final de su día.
-- =====================================================================

-- ---------- Totales por guardia ----------
create or replace function public.fiestas_resumen()
  returns table (id text, nombre text, fecha date, franja text, bomberos int, familiares int)
  language plpgsql stable security definer set search_path = public as $$
begin
  perform require_app('fiestas');
  return query
    select g.id, g.nombre, g.fecha, g.franja,
           count(p.id)::int, coalesce(sum(r.familiares) filter (where p.id is not null), 0)::int
      from fiestas_guardias g
      left join fiestas_reservas r on r.guardia_id = g.id
      left join profiles p on p.id = r.user_id and p.estado = 'activo'
     group by g.id order by g.orden;
end $$;

-- ---------- Anotarse (o cambiar la cantidad de familiares) ----------
create or replace function public.fiestas_reservar(p_guardia text, p_familiares int) returns void
  language plpgsql security definer set search_path = public as $$
declare v_fecha date;
begin
  perform require_app('fiestas');
  if not coalesce((select abierta from fiestas_config where id = 1), false) then
    raise exception 'La anotación para las fiestas está cerrada. Consultá con la jefatura.';
  end if;
  select fecha into v_fecha from fiestas_guardias where id = p_guardia;
  if v_fecha is null then raise exception 'Esa guardia no existe'; end if;
  if v_fecha < (now() at time zone 'America/Argentina/Buenos_Aires')::date then
    raise exception 'Esa guardia ya pasó. Para cualquier cambio, hablá con la jefatura.';
  end if;
  if p_familiares is null or p_familiares < 0 or p_familiares > 10 then
    raise exception 'La cantidad de familiares tiene que ser entre 0 y 10';
  end if;
  insert into fiestas_reservas (user_id, guardia_id, familiares) values (auth.uid(), p_guardia, p_familiares)
  on conflict (user_id, guardia_id) do update set familiares = excluded.familiares, updated_at = now();
end $$;

create or replace function public.fiestas_cancelar(p_guardia text) returns void
  language plpgsql security definer set search_path = public as $$
declare v_fecha date;
begin
  perform require_app('fiestas');
  if not coalesce((select abierta from fiestas_config where id = 1), false) then
    raise exception 'La anotación para las fiestas está cerrada. Consultá con la jefatura.';
  end if;
  select fecha into v_fecha from fiestas_guardias where id = p_guardia;
  if v_fecha is null then raise exception 'Esa guardia no existe'; end if;
  if v_fecha < (now() at time zone 'America/Argentina/Buenos_Aires')::date then
    raise exception 'Esa guardia ya pasó. Para cualquier cambio, hablá con la jefatura.';
  end if;
  delete from fiestas_reservas where user_id = auth.uid() and guardia_id = p_guardia;
end $$;

-- ---------- Detalle de la jefatura ----------
-- Cambia el tipo de resultado, así que hay que borrarla y crearla de nuevo.
drop function if exists public.fiestas_detalle();
create function public.fiestas_detalle()
  returns table (guardia_id text, apellido text, nombre text, legajo text, dependencia text,
                 email text, familiares int, updated_at timestamptz)
  language plpgsql stable security definer set search_path = public as $$
begin
  if app_role('fiestas') is distinct from 'admin' then raise exception 'Solo la jefatura puede ver el detalle'; end if;
  return query
    select r.guardia_id,
           coalesce(nullif(initcap(trim(p.apellido)), ''), split_part(p.email, '@', 1)),
           coalesce(initcap(trim(p.nombre)), ''),
           p.legajo, p.dependencia, p.email, r.familiares, r.updated_at
      from fiestas_reservas r
      join profiles p on p.id = r.user_id and p.estado = 'activo'
      join fiestas_guardias g on g.id = r.guardia_id
     order by g.orden, 2, 3;
end $$;

revoke all on function public.fiestas_resumen()             from public, anon;
revoke all on function public.fiestas_reservar(text, int)    from public, anon;
revoke all on function public.fiestas_cancelar(text)         from public, anon;
revoke all on function public.fiestas_detalle()              from public, anon;
grant execute on function public.fiestas_resumen()           to authenticated;
grant execute on function public.fiestas_reservar(text, int) to authenticated;
grant execute on function public.fiestas_cancelar(text)      to authenticated;
grant execute on function public.fiestas_detalle()           to authenticated;
