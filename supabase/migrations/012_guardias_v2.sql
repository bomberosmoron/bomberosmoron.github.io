-- =====================================================================
-- Guardias v2 (20/12/2026)
-- Ejecutar DESPUÉS de 001 a 011. No toca Fiestas, HidraMap ni las planillas.
-- =====================================================================
-- Cambios:
--   * 11 lugares por guardia contando al chofer: se anotan hasta 10 bomberos.
--   * Sin máximo de guardias por persona.
--   * Horario de ingreso o salida por guardia (texto libre, lo interpreta la jefatura).
--     Lo carga el usuario antes de confirmar; después solo lo cambia un administrador.
--   * Los administradores de Guardias agregan, quitan o mueven personal.
--     Quitar NO borra: la guardia queda "cancelada" para siempre.
--     Lo que agrega un administrador queda marcado (origen = 'admin').
--   * Choferes: rotación automática (1 día de guardia, 2 libres), suplente y cambio a mano por guardia
--     (otro de la lista o un nombre escrito).
--   * Oficiales de semana: la semana va del domingo a la noche (guardia nocturna) al domingo siguiente
--     de día. Cambio a mano por guardia, por día o por semana, sin alterar el orden de las siguientes.
--   * La anotación se abre y se cierra a mano. Lo hacen el superusuario y las
--     personas que él habilite (tabla guardias_apertura).
--   * Se borran TODAS las guardias mensuales cargadas hasta hoy (eran de prueba).
-- =====================================================================

-- ---------- Parámetros ----------
create or replace function public.cfg_max_por_guardia() returns int
  language sql immutable as $$ select 10 $$;          -- bomberos; con el chofer son 11
create or replace function public.cfg_max_por_persona() returns int
  language sql immutable as $$ select 62 $$;          -- sin límite real (31 días x 2)
create or replace function public.cfg_minimo_componentes() returns int
  language sql immutable as $$ select 4 $$;           -- con menos, la guardia se resalta

-- ---------- Borrar guardias de prueba ----------
delete from public.reservations;
update public.slot_counts set taken = 0;

-- ---------- Reservas: estado cancelado, origen, horario ----------
alter table public.reservations drop constraint if exists reservations_status_check;
alter table public.reservations add constraint reservations_status_check
  check (status in ('held', 'confirmed', 'cancelled'));
alter table public.reservations add column if not exists origen text not null default 'usuario'
  check (origen in ('usuario', 'admin'));
alter table public.reservations add column if not exists horario text
  check (horario is null or length(horario) <= 20);
alter table public.reservations add column if not exists creado_por uuid references auth.users(id) on delete set null;
alter table public.reservations add column if not exists cancelado_at timestamptz;
alter table public.reservations add column if not exists cancelado_por uuid references auth.users(id) on delete set null;

-- Una persona puede volver a una guardia de la que la cancelaron: la unicidad es solo entre las vigentes
alter table public.reservations drop constraint if exists reservations_user_id_shift_date_shift_type_key;
create unique index if not exists reservations_vigente_uq
  on public.reservations (user_id, shift_date, shift_type) where status <> 'cancelled';

-- La ocupación se recalcula siempre (alta, baja, cancelación o cambio de guardia)
create or replace function public.tg_slot_counts() returns trigger
  language plpgsql security definer set search_path = public as $$
declare r record;
begin
  for r in
    select distinct d, t from (values
      (case when tg_op <> 'INSERT' then old.shift_date end, case when tg_op <> 'INSERT' then old.shift_type end),
      (case when tg_op <> 'DELETE' then new.shift_date end, case when tg_op <> 'DELETE' then new.shift_type end)
    ) v(d, t) where d is not null
  loop
    insert into slot_counts (shift_date, shift_type, taken)
    values (r.d, r.t, (select count(*) from reservations x
                        where x.shift_date = r.d and x.shift_type = r.t and x.status <> 'cancelled'))
    on conflict (shift_date, shift_type) do update set taken = excluded.taken;
  end loop;
  return null;
end $$;
drop trigger if exists reservations_slot_counts on public.reservations;
create trigger reservations_slot_counts
  after insert or delete or update of status, shift_date, shift_type on public.reservations
  for each row execute function public.tg_slot_counts();

-- ---------- Apertura de la anotación ----------
create table if not exists public.guardias_config (
  id              int primary key default 1 check (id = 1),
  abierta         boolean not null default false,
  actualizado_por uuid references auth.users(id) on delete set null,
  actualizado_at  timestamptz
);
insert into public.guardias_config (id, abierta) values (1, false) on conflict (id) do nothing;
alter table public.guardias_config enable row level security;

create table if not exists public.guardias_apertura (
  user_id uuid primary key references auth.users(id) on delete cascade
);
alter table public.guardias_apertura enable row level security;

create or replace function public.puede_abrir_guardias() returns boolean
  language sql stable security definer set search_path = public as $$
  select my_estado() = 'activo'
     and (my_role() = 'super' or exists (select 1 from guardias_apertura where user_id = auth.uid()))
$$;

create or replace function public.guardias_estado()
  returns table (mes date, abierta boolean, puede_abrir boolean, es_admin boolean)
  language sql stable security definer set search_path = public as $$
  select target_month(), (select c.abierta from guardias_config c where c.id = 1),
         puede_abrir_guardias(), app_role('guardias') = 'admin'
$$;

create or replace function public.guardias_set_abierta(p_abierta boolean) returns void
  language plpgsql security definer set search_path = public as $$
begin
  if not puede_abrir_guardias() then
    raise exception 'No tenés permiso para abrir o cerrar la anotación';
  end if;
  update guardias_config set abierta = p_abierta, actualizado_por = auth.uid(), actualizado_at = now() where id = 1;
end $$;

-- Solo el superusuario da o quita el permiso de abrir y cerrar
create or replace function public.set_permiso_apertura(p_user uuid, p_si boolean) returns void
  language plpgsql security definer set search_path = public as $$
begin
  if my_role() <> 'super' then raise exception 'Solo el superusuario asigna este permiso'; end if;
  if p_si then
    insert into guardias_apertura (user_id) values (p_user) on conflict do nothing;
  else
    delete from guardias_apertura where user_id = p_user;
  end if;
end $$;

create or replace function public.list_apertura() returns setof uuid
  language plpgsql stable security definer set search_path = public as $$
begin
  if not is_admin() then raise exception 'Solo los administradores pueden ver el listado'; end if;
  return query select user_id from guardias_apertura;
end $$;

-- ---------- Usuario: elegir, horario y confirmar ----------
create or replace function public.hold_shift(p_date date, p_type text) returns timestamptz
  language plpgsql security definer set search_path = public as $$
declare
  v_uid    uuid := auth.uid();
  v_month  date := target_month();
  v_until  timestamptz;
  v_n      int;
begin
  perform require_app('guardias');
  if not coalesce((select abierta from guardias_config where id = 1), false) then
    raise exception 'La anotación de guardias está cerrada';
  end if;
  if p_type not in ('dia', 'noche') then raise exception 'Franja inválida'; end if;
  if p_date < v_month or p_date >= (v_month + interval '1 month') then
    raise exception 'Solo se pueden cargar guardias del mes siguiente';
  end if;

  perform cleanup_expired();
  perform pg_advisory_xact_lock(hashtext('user:' || v_uid::text));
  perform pg_advisory_xact_lock(hashtext('slot:' || p_date::text || ':' || p_type));

  if exists (select 1 from reservations
              where user_id = v_uid and status = 'confirmed' and origen = 'usuario'
                and shift_date >= v_month and shift_date < v_month + interval '1 month') then
    raise exception 'Ya confirmaste tus guardias de este mes. Cualquier cambio lo hace la jefatura.';
  end if;
  if exists (select 1 from reservations
              where user_id = v_uid and shift_date = p_date and shift_type = p_type and status <> 'cancelled') then
    raise exception 'Ya tenés esa guardia';
  end if;

  select count(*) into v_n from reservations
   where shift_date = p_date and shift_type = p_type and status <> 'cancelled';
  if v_n >= cfg_max_por_guardia() then
    raise exception 'Esa guardia ya está completa';
  end if;

  select min(held_until) into v_until from reservations where user_id = v_uid and status = 'held';
  if v_until is null then
    v_until := now() + make_interval(mins => cfg_minutos_retencion());
  end if;

  insert into reservations (user_id, user_email, shift_date, shift_type, status, held_until, origen, creado_por)
  values (v_uid, auth.jwt() ->> 'email', p_date, p_type, 'held', v_until, 'usuario', v_uid);
  return v_until;
end $$;

-- Confirma lo retenido. p_horarios: {"2027-01-03|noche": "22", ...} (opcional)
drop function if exists public.confirm_shifts();
create or replace function public.confirm_shifts(p_horarios jsonb default '{}'::jsonb)
  returns table (shift_date date, shift_type text)
  language plpgsql security definer set search_path = public as $$
declare v_uid uuid := auth.uid();
begin
  perform require_app('guardias');
  perform pg_advisory_xact_lock(hashtext('user:' || v_uid::text));
  perform cleanup_expired();

  if not exists (select 1 from reservations r where r.user_id = v_uid and r.status = 'held') then
    raise exception 'No tenés guardias para confirmar (puede que se haya vencido el tiempo)';
  end if;

  update reservations r
     set status = 'confirmed', confirmed_at = now(), held_until = null,
         horario = nullif(left(trim(coalesce(p_horarios ->> (r.shift_date::text || '|' || r.shift_type), '')), 20), '')
   where r.user_id = v_uid and r.status = 'held';

  return query
    select r.shift_date, r.shift_type from reservations r
     where r.user_id = v_uid and r.status = 'confirmed'
       and r.shift_date >= target_month() and r.shift_date < target_month() + interval '1 month'
     order by r.shift_date, r.shift_type;
end $$;

-- ---------- Administrador: agregar, quitar, mover, horario ----------
create or replace function public.require_guardias_admin() returns void
  language plpgsql stable security definer set search_path = public as $$
begin
  if app_role('guardias') is distinct from 'admin' then
    raise exception 'Solo los administradores de Guardias pueden hacer cambios';
  end if;
end $$;

create or replace function public.admin_agregar(p_user uuid, p_date date, p_type text, p_horario text default null)
  returns void
  language plpgsql security definer set search_path = public as $$
declare v_n int;
begin
  perform require_guardias_admin();
  if p_type not in ('dia', 'noche') then raise exception 'Franja inválida'; end if;
  if not exists (select 1 from profiles where id = p_user and estado = 'activo') then
    raise exception 'Esa persona no tiene una cuenta activa';
  end if;
  perform pg_advisory_xact_lock(hashtext('slot:' || p_date::text || ':' || p_type));
  if exists (select 1 from reservations
              where user_id = p_user and shift_date = p_date and shift_type = p_type and status <> 'cancelled') then
    raise exception 'Esa persona ya está en esa guardia';
  end if;
  select count(*) into v_n from reservations
   where shift_date = p_date and shift_type = p_type and status <> 'cancelled';
  if v_n >= cfg_max_por_guardia() then raise exception 'Esa guardia ya está completa'; end if;

  insert into reservations (user_id, user_email, shift_date, shift_type, status, confirmed_at, origen, creado_por, horario)
  select p_user, p.email, p_date, p_type, 'confirmed', now(), 'admin', auth.uid(),
         nullif(left(trim(coalesce(p_horario, '')), 20), '')
    from profiles p where p.id = p_user;
end $$;

create or replace function public.admin_quitar(p_user uuid, p_date date, p_type text) returns void
  language plpgsql security definer set search_path = public as $$
begin
  perform require_guardias_admin();
  perform pg_advisory_xact_lock(hashtext('slot:' || p_date::text || ':' || p_type));
  update reservations
     set status = 'cancelled', cancelado_at = now(), cancelado_por = auth.uid(), funcion = null, held_until = null
   where user_id = p_user and shift_date = p_date and shift_type = p_type and status = 'confirmed';
  if not found then raise exception 'Esa persona no tiene esa guardia confirmada'; end if;
end $$;

create or replace function public.admin_mover(p_user uuid, p_from_date date, p_from_type text,
                                              p_to_date date, p_to_type text) returns void
  language plpgsql security definer set search_path = public as $$
declare v_h text;
begin
  perform require_guardias_admin();
  select horario into v_h from reservations
   where user_id = p_user and shift_date = p_from_date and shift_type = p_from_type and status = 'confirmed';
  perform admin_quitar(p_user, p_from_date, p_from_type);
  perform admin_agregar(p_user, p_to_date, p_to_type, v_h);
end $$;

create or replace function public.admin_set_horario(p_user uuid, p_date date, p_type text, p_horario text) returns void
  language plpgsql security definer set search_path = public as $$
begin
  perform require_guardias_admin();
  update reservations set horario = nullif(left(trim(coalesce(p_horario, '')), 20), '')
   where user_id = p_user and shift_date = p_date and shift_type = p_type and status = 'confirmed';
  if not found then raise exception 'Esa persona no tiene esa guardia confirmada'; end if;
end $$;

-- Personas que se pueden agregar a una guardia (con acceso a Guardias)
create or replace function public.guardias_personas()
  returns table (user_id uuid, nombre text, legajo text, dependencia text)
  language plpgsql stable security definer set search_path = public as $$
begin
  perform require_guardias_admin();
  return query
    select p.id, display_name(p.id), p.legajo, p.dependencia
      from profiles p
     where p.estado = 'activo'
       and (p.rol = 'super' or exists (select 1 from app_access a where a.user_id = p.id and a.app = 'guardias'))
     order by 2;
end $$;

-- ---------- Calendario (planilla): vigentes, con horario y origen ----------
drop function if exists public.calendar_month(date);
create function public.calendar_month(p_month date default null)
  returns table (shift_date date, shift_type text, user_id uuid, nombre text, funcion text,
                 horario text, origen text)
  language plpgsql stable security definer set search_path = public as $$
declare v_month date := date_trunc('month', coalesce(p_month, target_month()))::date;
begin
  perform require_guardias_admin();
  return query
    select r.shift_date, r.shift_type, r.user_id, display_name(r.user_id), r.funcion, r.horario, r.origen
      from reservations r
     where r.status = 'confirmed'
       and r.shift_date >= v_month and r.shift_date < v_month + interval '1 month'
     order by r.shift_date, r.shift_type, 4;
end $$;

create or replace function public.set_funcion(p_date date, p_type text, p_funcion text, p_user uuid)
  returns void
  language plpgsql security definer set search_path = public as $$
begin
  perform require_guardias_admin();
  if p_funcion not in ('encargado', 'ayudante') then raise exception 'Función inválida'; end if;
  perform pg_advisory_xact_lock(hashtext('slot:' || p_date::text || ':' || p_type));
  if p_user is not null and not exists (
       select 1 from reservations
        where user_id = p_user and shift_date = p_date and shift_type = p_type and status = 'confirmed') then
    raise exception 'Esa persona no tiene esta guardia confirmada';
  end if;
  update reservations set funcion = null
   where shift_date = p_date and shift_type = p_type and status = 'confirmed'
     and (funcion = p_funcion or (p_user is not null and user_id = p_user));
  if p_user is not null then
    update reservations set funcion = p_funcion
     where user_id = p_user and shift_date = p_date and shift_type = p_type and status = 'confirmed';
  end if;
end $$;

-- ---------- Choferes y oficiales de semana ----------
-- Choferes: los que están "en_rotacion" se turnan solos (1 día de guardia, diurna y nocturna, y 2 libres).
-- El suplente (en_rotacion = false) solo entra a mano. En cada guardia se puede poner otro chofer
-- de la lista o escribir un nombre a mano.
create table if not exists public.guardias_choferes (
  id          int generated always as identity primary key,
  nombre      text not null check (length(trim(nombre)) between 2 and 40),
  orden       int not null,
  en_rotacion boolean not null default true,
  activo      boolean not null default true
);
-- Oficiales de semana: rotan por semanas que empiezan el domingo en la guardia nocturna.
-- user_id (opcional) permite que el oficial vea sus semanas en su pantalla.
create table if not exists public.guardias_oficiales (
  id        int generated always as identity primary key,
  nombre    text not null check (length(trim(nombre)) between 2 and 40),
  jerarquia text,
  user_id   uuid references auth.users(id) on delete set null,
  orden     int not null,
  activo    boolean not null default true
);
-- Punto de partida: en fecha_ref le toca a quien está en la posición idx_ref (0 = el primero).
-- Choferes: avanza 1 por día. Oficiales: fecha_ref es un domingo y avanza 1 cada domingo a la noche.
create table if not exists public.guardias_rotacion (
  clave     text primary key check (clave in ('chofer', 'oficial')),
  fecha_ref date not null,
  idx_ref   int not null default 0
);
-- Cambio a mano del chofer de UNA guardia: otro de la lista o un nombre escrito
create table if not exists public.guardias_chofer_cambio (
  shift_date  date not null,
  shift_type  text not null check (shift_type in ('dia', 'noche')),
  chofer_id   int references public.guardias_choferes(id),
  nombre_libre text check (nombre_libre is null or length(trim(nombre_libre)) between 2 and 40),
  hecho_por   uuid references auth.users(id) on delete set null,
  hecho_at    timestamptz not null default now(),
  primary key (shift_date, shift_type),
  check ((chofer_id is null) <> (nombre_libre is null))
);
-- Cambio a mano del oficial de UNA guardia (un día o una semana = varias filas).
-- No altera la rotación de las semanas siguientes.
create table if not exists public.guardias_oficial_cambio (
  fecha      date not null,
  shift_type text not null check (shift_type in ('dia', 'noche')),
  oficial_id int not null references public.guardias_oficiales(id),
  hecho_por  uuid references auth.users(id) on delete set null,
  hecho_at   timestamptz not null default now(),
  primary key (fecha, shift_type)
);
alter table public.guardias_choferes       enable row level security;
alter table public.guardias_oficiales      enable row level security;
alter table public.guardias_rotacion       enable row level security;
alter table public.guardias_chofer_cambio  enable row level security;
alter table public.guardias_oficial_cambio enable row level security;

create or replace function public.chofer_rotacion(p_date date) returns int
  language sql stable security definer set search_path = public as $$
  with l as (select id, row_number() over (order by orden, id) - 1 as i, count(*) over () as n
               from guardias_choferes where activo and en_rotacion),
       r as (select * from guardias_rotacion where clave = 'chofer')
  select l.id from l, r
   where l.i = (((r.idx_ref + (p_date - r.fecha_ref)) % l.n) + l.n) % l.n
$$;

-- Número de semana de oficial de una guardia, contado desde fecha_ref (domingo).
-- Guardias desde fecha_ref: 0 = domingo diurna, 1 = domingo nocturna (empieza la semana 0), ...
create or replace function public.oficial_semana(p_date date, p_type text) returns int
  language sql stable security definer set search_path = public as $$
  select floor(((2 * (p_date - r.fecha_ref) + case when p_type = 'noche' then 1 else 0 end) - 1) / 14.0)::int
    from guardias_rotacion r where r.clave = 'oficial'
$$;

-- Domingo en que empieza (a la noche) la semana de oficial de una guardia
create or replace function public.oficial_bloque(p_date date, p_type text) returns date
  language sql stable security definer set search_path = public as $$
  select r.fecha_ref + 7 * oficial_semana(p_date, p_type) from guardias_rotacion r where r.clave = 'oficial'
$$;

create or replace function public.oficial_rotacion(p_date date, p_type text) returns int
  language sql stable security definer set search_path = public as $$
  with l as (select id, row_number() over (order by orden, id) - 1 as i, count(*) over () as n
               from guardias_oficiales where activo),
       r as (select * from guardias_rotacion where clave = 'oficial')
  select l.id from l, r
   where l.i = (((r.idx_ref + oficial_semana(p_date, p_type)) % l.n) + l.n) % l.n
$$;

create or replace function public.oficial_de(p_date date, p_type text) returns int
  language sql stable security definer set search_path = public as $$
  select coalesce((select oficial_id from guardias_oficial_cambio where fecha = p_date and shift_type = p_type),
                  oficial_rotacion(p_date, p_type))
$$;

-- Chofer y oficial de cada guardia de un mes (para la planilla)
create or replace function public.guardias_extras(p_month date default null)
  returns table (tipo text, fecha date, shift_type text, id int, nombre text, manual boolean)
  language plpgsql stable security definer set search_path = public as $$
declare
  v_month date := date_trunc('month', coalesce(p_month, target_month()))::date;
  v_end   date := (v_month + interval '1 month')::date;
begin
  perform require_guardias_admin();
  return query
    select 'chofer'::text, d::date, tt.t::text,
           case when c.shift_date is null then chofer_rotacion(d::date) else c.chofer_id end,
           coalesce(c.nombre_libre,
                    (select gc.nombre from guardias_choferes gc
                      where gc.id = case when c.shift_date is null then chofer_rotacion(d::date) else c.chofer_id end)),
           c.shift_date is not null
      from generate_series(v_month, v_end - 1, interval '1 day') d
     cross join (values ('dia'), ('noche')) tt(t)
      left join guardias_chofer_cambio c on c.shift_date = d::date and c.shift_type = tt.t
    union all
    select 'oficial'::text, d::date, tt.t::text, oficial_de(d::date, tt.t),
           (select go.nombre from guardias_oficiales go where go.id = oficial_de(d::date, tt.t)),
           exists (select 1 from guardias_oficial_cambio oc where oc.fecha = d::date and oc.shift_type = tt.t)
      from generate_series(v_month, v_end - 1, interval '1 day') d
     cross join (values ('dia'), ('noche')) tt(t);
end $$;

-- Listas para elegir en los cambios a mano
create or replace function public.guardias_listas()
  returns table (tipo text, id int, nombre text, orden int, suplente boolean)
  language plpgsql stable security definer set search_path = public as $$
begin
  perform require_guardias_admin();
  return query
    select 'chofer'::text, c.id, c.nombre, c.orden, not c.en_rotacion from guardias_choferes c where c.activo
    union all
    select 'oficial'::text, o.id, o.nombre, o.orden, false from guardias_oficiales o where o.activo
    order by 1, 4;
end $$;

-- Cambio a mano del chofer de una guardia: p_id (de la lista) o p_nombre (escrito). Los dos null: vuelve a la rotación.
drop function if exists public.set_chofer(date, text, int);
create or replace function public.set_chofer(p_date date, p_type text, p_id int, p_nombre text default null) returns void
  language plpgsql security definer set search_path = public as $$
declare v_nombre text := nullif(trim(coalesce(p_nombre, '')), '');
begin
  perform require_guardias_admin();
  if p_type not in ('dia', 'noche') then raise exception 'Franja inválida'; end if;
  if p_id is null and v_nombre is null then
    delete from guardias_chofer_cambio where shift_date = p_date and shift_type = p_type;
    return;
  end if;
  if v_nombre is not null and length(v_nombre) not between 2 and 40 then
    raise exception 'El nombre del chofer tiene que tener entre 2 y 40 letras';
  end if;
  insert into guardias_chofer_cambio (shift_date, shift_type, chofer_id, nombre_libre, hecho_por)
  values (p_date, p_type, case when v_nombre is null then p_id end, v_nombre, auth.uid())
  on conflict (shift_date, shift_type) do update
    set chofer_id = excluded.chofer_id, nombre_libre = excluded.nombre_libre,
        hecho_por = excluded.hecho_por, hecho_at = now();
end $$;

-- Cambio a mano del oficial. p_alcance: 'guardia' (solo esa), 'dia' (diurna y nocturna de ese día)
-- o 'semana' (del domingo a la noche al domingo siguiente de día). p_id null: vuelve a la rotación.
drop function if exists public.set_oficial(date, int);
drop function if exists public.set_oficial(date, int, boolean);
create or replace function public.set_oficial(p_fecha date, p_type text, p_id int, p_alcance text default 'guardia')
  returns void
  language plpgsql security definer set search_path = public as $$
declare v_ini date;
begin
  perform require_guardias_admin();
  if p_type not in ('dia', 'noche') then raise exception 'Franja inválida'; end if;
  if p_alcance not in ('guardia', 'dia', 'semana') then raise exception 'Alcance inválido'; end if;
  create temp table if not exists _of_g (fecha date, shift_type text) on commit drop;
  delete from _of_g;
  if p_alcance = 'guardia' then
    insert into _of_g values (p_fecha, p_type);
  elsif p_alcance = 'dia' then
    insert into _of_g values (p_fecha, 'dia'), (p_fecha, 'noche');
  else
    v_ini := oficial_bloque(p_fecha, p_type);
    if v_ini is null then raise exception 'Falta configurar la rotación de oficiales'; end if;
    insert into _of_g
    select (v_ini + (i + 1) / 2)::date, case when i % 2 = 0 then 'noche' else 'dia' end
      from generate_series(0, 13) i;   -- dom noche, lun día, lun noche, … , dom siguiente día
  end if;
  if p_id is null then
    delete from guardias_oficial_cambio c using _of_g g where c.fecha = g.fecha and c.shift_type = g.shift_type;
  else
    insert into guardias_oficial_cambio (fecha, shift_type, oficial_id, hecho_por)
    select g.fecha, g.shift_type, p_id, auth.uid() from _of_g g
    on conflict (fecha, shift_type) do update
      set oficial_id = excluded.oficial_id, hecho_por = excluded.hecho_por, hecho_at = now();
  end if;
end $$;

-- Guardias en que soy oficial de semana, desde hoy hasta fin del mes que se carga, con el número de semana
-- (la semana 1 del año es la que incluye el 1 de enero)
drop function if exists public.mis_semanas_oficial();
drop function if exists public.mis_dias_oficial();
create or replace function public.mis_guardias_oficial()
  returns table (fecha date, shift_type text, semana_inicio date, semana_num int)
  language sql stable security definer set search_path = public as $$
  with g as (
    select d::date as fecha, tt.t as shift_type, oficial_bloque(d::date, tt.t) as ini
      from generate_series((now() at time zone 'America/Argentina/Buenos_Aires')::date,
                           (target_month() + interval '1 month' - interval '1 day')::date,
                           interval '1 day') d
     cross join (values ('dia'), ('noche')) tt(t)
     where (select user_id from guardias_oficiales where id = oficial_de(d::date, tt.t)) = auth.uid()
  )
  select g.fecha, g.shift_type, g.ini,
         ((g.ini - (make_date(extract(year from g.ini + 6)::int, 1, 1)
                    - extract(dow from make_date(extract(year from g.ini + 6)::int, 1, 1))::int)) / 7) + 1
    from g order by 1, 2
$$;

create or replace function public.unaccent_simple(t text) returns text
  language sql immutable as $$ select translate(coalesce(t, ''), 'ÁÉÍÓÚÜÑáéíóúüñ', 'AEIOUUNaeiouun') $$;

-- ---------- Datos: choferes y oficiales (20/12/2026) ----------
insert into public.guardias_choferes (nombre, orden, en_rotacion)
select v.nombre, v.orden, v.rot from (values
  ('Canova A.', 1, true), ('Campo P.', 2, true), ('Gareis F.', 3, true), ('Mamole A.', 4, false)
) v(nombre, orden, rot)
where not exists (select 1 from public.guardias_choferes);

insert into public.guardias_oficiales (nombre, jerarquia, orden)
select v.nombre, v.jer, v.orden from (values
  ('RUESGA Alejandro',   'Of. Aux. Dotación', 1),
  ('GONZALEZ Mariano',   'Of. Aux. Escuadra', 2),
  ('GANGEMI Alberto',    'Oficial Auxiliar',  3),
  ('GRIMALT Cristian',   'Oficial Auxiliar',  4),
  ('ESPINOS Francisco',  'Oficial Auxiliar',  5),
  ('CAMPO Adrián',       'Oficial Auxiliar',  6),
  ('CAMPO Pedro',        'Comandante Mayor',  7),
  ('NAZARO Juan',        'Comandante',        8),
  ('CANOVA Adalberto',   'Sub Comandante',    9),
  ('TOMASELLA Orlando',  'Sub Comandante',   10),
  ('ESCALANTE Sergio',   'Of. Aux. Dotación', 11),
  ('BIAIÑ José',         'Of. Aux. Dotación', 12),
  ('BEVILACQUA Cynthia', 'Of. Aux. Dotación', 13)
) v(nombre, jer, orden)
where not exists (select 1 from public.guardias_oficiales);

-- Vincula a los oficiales que ya tienen cuenta (apellido y primer nombre), para que vean sus semanas
update public.guardias_oficiales o set user_id = p.id
  from public.profiles p
 where o.user_id is null and p.estado = 'activo'
   and upper(unaccent_simple(p.apellido)) = upper(unaccent_simple(split_part(o.nombre, ' ', 1)))
   and upper(unaccent_simple(split_part(trim(p.nombre), ' ', 1))) = upper(unaccent_simple(split_part(o.nombre, ' ', 2)));

insert into public.guardias_rotacion (clave, fecha_ref, idx_ref) values
  ('chofer', '2027-01-01', 0),     -- 1/1: Canova A., 2/1: Campo P., 3/1: Gareis F.
  ('oficial', '2026-12-27', 1)     -- dom 27/12 noche al dom 3/1 día: González (2º); dom 3/1 noche: Gangemi…
on conflict (clave) do nothing;

-- ---------- Rendimiento ----------
-- La política evalúa auth.uid() una sola vez por consulta y no una vez por fila (aviso del Advisor de Supabase)
drop policy if exists "ver mis reservas" on public.reservations;
create policy "ver mis reservas" on public.reservations for select using (user_id = (select auth.uid()));

-- El historial de pg_cron crece 1.440 filas por día (la limpieza corre cada minuto).
-- Se borra todas las noches lo que tenga más de 3 días.
do $$
begin
  if exists (select 1 from pg_extension where extname = 'pg_cron') then
    perform cron.unschedule(jobid) from cron.job where jobname = 'limpiar-historial-cron';
    perform cron.schedule('limpiar-historial-cron', '15 6 * * *',
      $c$delete from cron.job_run_details where end_time < now() - interval '3 days'$c$);
  end if;
end $$;

-- ---------- Permisos ----------
revoke all on table public.guardias_config, public.guardias_apertura, public.guardias_choferes,
  public.guardias_oficiales, public.guardias_rotacion, public.guardias_chofer_cambio,
  public.guardias_oficial_cambio from anon, authenticated;

revoke all on function public.cfg_minimo_componentes()                       from public, anon;
revoke all on function public.puede_abrir_guardias()                          from public, anon;
revoke all on function public.guardias_estado()                               from public, anon;
revoke all on function public.guardias_set_abierta(boolean)                   from public, anon;
revoke all on function public.set_permiso_apertura(uuid, boolean)             from public, anon;
revoke all on function public.list_apertura()                                 from public, anon;
revoke all on function public.hold_shift(date, text)                          from public, anon;
revoke all on function public.confirm_shifts(jsonb)                           from public, anon;
revoke all on function public.require_guardias_admin()                        from public, anon;
revoke all on function public.admin_agregar(uuid, date, text, text)           from public, anon;
revoke all on function public.admin_quitar(uuid, date, text)                  from public, anon;
revoke all on function public.admin_mover(uuid, date, text, date, text)       from public, anon;
revoke all on function public.admin_set_horario(uuid, date, text, text)       from public, anon;
revoke all on function public.guardias_personas()                             from public, anon;
revoke all on function public.calendar_month(date)                            from public, anon;
revoke all on function public.set_funcion(date, text, text, uuid)             from public, anon;
revoke all on function public.chofer_rotacion(date)                           from public, anon, authenticated;
revoke all on function public.oficial_rotacion(date, text)                    from public, anon, authenticated;
revoke all on function public.oficial_semana(date, text)                      from public, anon, authenticated;
revoke all on function public.guardias_extras(date)                           from public, anon;
revoke all on function public.guardias_listas()                               from public, anon;
revoke all on function public.set_chofer(date, text, int, text)               from public, anon;
revoke all on function public.set_oficial(date, text, int, text)              from public, anon;
revoke all on function public.mis_guardias_oficial()                          from public, anon;
revoke all on function public.oficial_bloque(date, text)                      from public, anon, authenticated;
revoke all on function public.oficial_de(date, text)                          from public, anon, authenticated;
revoke all on function public.tg_slot_counts()                                from public, anon, authenticated;

grant execute on function public.cfg_minimo_componentes()                 to authenticated;
grant execute on function public.puede_abrir_guardias()                   to authenticated;
grant execute on function public.guardias_estado()                        to authenticated;
grant execute on function public.guardias_set_abierta(boolean)            to authenticated;
grant execute on function public.set_permiso_apertura(uuid, boolean)      to authenticated;
grant execute on function public.list_apertura()                          to authenticated;
grant execute on function public.hold_shift(date, text)                   to authenticated;
grant execute on function public.confirm_shifts(jsonb)                    to authenticated;
grant execute on function public.require_guardias_admin()                 to authenticated;
grant execute on function public.admin_agregar(uuid, date, text, text)    to authenticated;
grant execute on function public.admin_quitar(uuid, date, text)           to authenticated;
grant execute on function public.admin_mover(uuid, date, text, date, text) to authenticated;
grant execute on function public.admin_set_horario(uuid, date, text, text) to authenticated;
grant execute on function public.guardias_personas()                      to authenticated;
grant execute on function public.calendar_month(date)                     to authenticated;
grant execute on function public.set_funcion(date, text, text, uuid)      to authenticated;
grant execute on function public.guardias_extras(date)                    to authenticated;
grant execute on function public.guardias_listas()                        to authenticated;
grant execute on function public.set_chofer(date, text, int, text)        to authenticated;
grant execute on function public.set_oficial(date, text, int, text)       to authenticated;
grant execute on function public.mis_guardias_oficial()                   to authenticated;
