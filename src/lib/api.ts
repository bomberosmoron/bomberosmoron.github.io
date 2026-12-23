import { createClient } from '@supabase/supabase-js'
import type { Api, AppId, AppRol, Asignado, DiaOficial, CalEntry, CapaMapa, Count, Estado, FiestaDetalle, FiestaGuardia, Funcion, Hidrante, MiPerfil, Mine, Permisos, Rol, Shift, ShiftType, Usuario } from './types'
import { MAX_POR_GUARDIA, MINUTOS_RETENCION } from '../config'
import { key, monthDays, monthEndISO, nextMonthISO, weekdayIndex } from './dates'
import { JURISDICCION_DEMO } from '../hidramap/jurisdiccionDemo'

const URL = import.meta.env.VITE_SUPABASE_URL as string | undefined
const KEY = import.meta.env.VITE_SUPABASE_ANON_KEY as string | undefined

// Dirección de la app (incluye la carpeta del repo en GitHub Pages)
const SITE = location.origin + import.meta.env.BASE_URL

const fail = (e: { message: string } | null) => {
  if (e) throw new Error(e.message)
}

// ---------------------------------------------------------------------------
// Versión real: Supabase
// ---------------------------------------------------------------------------
function supabaseApi(url: string, anonKey: string): Api {
  const sb = createClient(url, anonKey)

  return {
    demo: false,
    async getEmail() {
      const { data } = await sb.auth.getSession()
      return data.session?.user.email ?? null
    },
    onAuth(cb) {
      const { data } = sb.auth.onAuthStateChange((event, session) =>
        cb({ email: session?.user.email ?? null, recovery: event === 'PASSWORD_RECOVERY' }),
      )
      return () => data.subscription.unsubscribe()
    },
    async signIn(legajo, password) {
      // 1) La base verifica legajo + clave y, si es correcta, devuelve el mail de esa persona
      const { data, error } = await sb.rpc('login_legajo', { p_legajo: legajo, p_clave: password })
      fail(error)
      const row = (data as { email: string | null; error: string | null }[] | null)?.[0]
      if (!row?.email) throw new Error(row?.error ?? 'Legajo o clave incorrectos')
      // 2) Con ese mail se inicia la sesión normal de Supabase
      const res = await sb.auth.signInWithPassword({ email: row.email, password })
      if (res.error) throw new Error(res.error.message === 'Invalid login credentials' ? 'Legajo o clave incorrectos' : res.error.message)
    },
    async signUp(email, password, perfil) {
      const { data, error } = await sb.auth.signUp({
        email,
        password,
        options: { emailRedirectTo: SITE, data: { ...perfil } },
      })
      fail(error)
      return { needsConfirm: !data.session }
    },
    async resetPassword(email) {
      fail((await sb.auth.resetPasswordForEmail(email, { redirectTo: SITE })).error)
    },
    async updatePassword(password) {
      fail((await sb.auth.updateUser({ password })).error)
    },
    async signOut() {
      await sb.auth.signOut()
    },

    async targetMonth() {
      const { data, error } = await sb.rpc('target_month')
      fail(error)
      return data as string
    },
    async cleanup() {
      await sb.rpc('cleanup_expired')
    },
    async loadCounts(month) {
      const { data, error } = await sb
        .from('slot_counts')
        .select('shift_date, shift_type, taken')
        .gte('shift_date', month)
        .lt('shift_date', monthEndISO(month))
      fail(error)
      return (data ?? []) as Count[]
    },
    async loadMine(month) {
      const { data, error } = await sb
        .from('reservations')
        .select('shift_date, shift_type, status, held_until, funcion, origen, horario, cancelado_at')
        .gte('shift_date', month)
        .lt('shift_date', monthEndISO(month))
        .order('shift_date')
      fail(error)
      return (data ?? []) as Mine[]
    },
    subscribeCounts(cb) {
      const ch = sb
        .channel('ocupacion')
        .on('postgres_changes', { event: '*', schema: 'public', table: 'slot_counts' }, (p) => {
          if (p.new && 'shift_date' in p.new) cb(p.new as Count)
        })
        .subscribe()
      return () => {
        sb.removeChannel(ch)
      }
    },
    async hold(date, type) {
      const { data, error } = await sb.rpc('hold_shift', { p_date: date, p_type: type })
      fail(error)
      return data as string
    },
    async release(date, type) {
      fail((await sb.rpc('release_shift', { p_date: date, p_type: type })).error)
    },
    async confirm(horarios) {
      const { data, error } = await sb.rpc('confirm_shifts', { p_horarios: horarios })
      fail(error)
      return (data ?? []) as Shift[]
    },
    async guardiasEstado() {
      const { data, error } = await sb.rpc('guardias_estado')
      fail(error)
      const r = (data as { mes: string; abierta: boolean | null; puede_abrir: boolean | null; es_admin: boolean | null }[])[0]
      return { mes: r.mes, abierta: !!r.abierta, puede_abrir: !!r.puede_abrir, es_admin: !!r.es_admin }
    },
    async setAbierta(abierta) {
      fail((await sb.rpc('guardias_set_abierta', { p_abierta: abierta })).error)
    },
    async misDiasOficial() {
      const { data, error } = await sb.rpc('mis_guardias_oficial')
      fail(error)
      return (data ?? []) as DiaOficial[]
    },
    async sendReport() {
      const { error } = await sb.functions.invoke('enviar-reporte')
      fail(error)
    },
    async legajoDisponible(legajo) {
      const { data, error } = await sb.rpc('legajo_disponible', { p_legajo: legajo })
      fail(error)
      return data === true
    },
    async myProfile() {
      const { data, error } = await sb.rpc('my_profile')
      fail(error)
      const row = (data as Record<string, string | null>[] | null)?.[0]
      if (!row) throw new Error('No se encontró tu perfil. Cerrá sesión y volvé a ingresar.')
      return Object.fromEntries(Object.entries(row).filter(([, v]) => v !== null)) as unknown as MiPerfil
    },
    async updateMyProfile(p) {
      fail((await sb.rpc('update_my_profile', {
        p_nombre: p.nombre, p_apellido: p.apellido, p_legajo: p.legajo, p_dependencia: p.dependencia,
      })).error)
    },
    async listUsers() {
      const { data, error } = await sb.rpc('list_users')
      fail(error)
      return ((data ?? []) as Record<string, unknown>[]).map(
        (r) => Object.fromEntries(Object.entries(r).filter(([, v]) => v !== null)) as unknown as Usuario,
      )
    },
    async setRole(userId, rol) {
      fail((await sb.rpc('set_role', { p_user: userId, p_rol: rol })).error)
    },
    async setEstado(userId, estado) {
      fail((await sb.rpc('set_estado', { p_user: userId, p_estado: estado })).error)
    },
    async setAppAccess(userId, app, rol) {
      fail((await sb.rpc('set_app_access', { p_user: userId, p_app: app, p_rol: rol })).error)
    },
    async loadCalendar(month) {
      const [cal, man] = await Promise.all([
        sb.rpc('calendar_month', { p_month: month }),
        sb.rpc('guardias_manuales_mes', { p_month: month }),
      ])
      fail(cal.error)
      fail(man.error)
      // Los escritos a mano (sin cuenta) llegan con un id propio: "manual:<id>"
      const manuales: CalEntry[] = ((man.data ?? []) as { id: number; shift_date: string; shift_type: ShiftType; nombre: string; horario: string | null; funcion: Funcion | null }[])
        .map((m) => ({ shift_date: m.shift_date, shift_type: m.shift_type, user_id: `manual:${m.id}`, nombre: m.nombre, funcion: m.funcion, horario: m.horario, origen: 'admin', manual: true }))
      return [...((cal.data ?? []) as CalEntry[]), ...manuales]
        .sort((a, b) => (a.shift_date + a.shift_type).localeCompare(b.shift_date + b.shift_type) || a.nombre.localeCompare(b.nombre, 'es'))
    },
    async setFuncion(date, type, funcion, userId) {
      if (userId?.startsWith('manual:')) {
        fail((await sb.rpc('set_funcion_manual', { p_id: Number(userId.slice(7)), p_funcion: funcion })).error)
        return
      }
      fail((await sb.rpc('set_funcion', { p_date: date, p_type: type, p_funcion: funcion, p_user: userId })).error)
    },
    async personas() {
      const { data, error } = await sb.rpc('guardias_personas')
      fail(error)
      return (data ?? []) as Awaited<ReturnType<Api['personas']>>
    },
    async adminAgregar(userId, date, type, horario) {
      fail((await sb.rpc('admin_agregar', { p_user: userId, p_date: date, p_type: type, p_horario: horario })).error)
    },
    async adminAgregarManual(nombre, date, type, horario) {
      fail((await sb.rpc('admin_agregar_manual', { p_nombre: nombre, p_date: date, p_type: type, p_horario: horario })).error)
    },
    async adminQuitar(userId, date, type) {
      if (userId.startsWith('manual:')) {
        fail((await sb.rpc('admin_quitar_manual', { p_id: Number(userId.slice(7)) })).error)
        return
      }
      fail((await sb.rpc('admin_quitar', { p_user: userId, p_date: date, p_type: type })).error)
    },
    async adminMover(userId, from, to) {
      if (userId.startsWith('manual:')) {
        fail((await sb.rpc('admin_mover_manual', { p_id: Number(userId.slice(7)), p_to_date: to.date, p_to_type: to.type })).error)
        return
      }
      fail((await sb.rpc('admin_mover', {
        p_user: userId, p_from_date: from.date, p_from_type: from.type, p_to_date: to.date, p_to_type: to.type,
      })).error)
    },
    async adminSetHorario(userId, date, type, horario) {
      if (userId.startsWith('manual:')) {
        fail((await sb.rpc('admin_set_horario_manual', { p_id: Number(userId.slice(7)), p_horario: horario })).error)
        return
      }
      fail((await sb.rpc('admin_set_horario', { p_user: userId, p_date: date, p_type: type, p_horario: horario })).error)
    },
    async extras(month) {
      const { data, error } = await sb.rpc('guardias_extras', { p_month: month })
      fail(error)
      const choferes = new Map<string, Asignado>()
      const oficiales = new Map<string, Asignado>()
      for (const r of (data ?? []) as { tipo: string; fecha: string; shift_type: ShiftType | null; id: number | null; nombre: string | null; manual: boolean }[]) {
        const a = { id: r.id, nombre: r.nombre, manual: r.manual }
        if (!r.shift_type) continue
        if (r.tipo === 'chofer') choferes.set(key(r.fecha, r.shift_type), a)
        else oficiales.set(key(r.fecha, r.shift_type), a)
      }
      return { choferes, oficiales }
    },
    async listas() {
      const { data, error } = await sb.rpc('guardias_listas')
      fail(error)
      const rows = (data ?? []) as { tipo: string; id: number; nombre: string; suplente: boolean }[]
      return {
        choferes: rows.filter((r) => r.tipo === 'chofer').map(({ id, nombre, suplente }) => ({ id, nombre, suplente })),
        oficiales: rows.filter((r) => r.tipo === 'oficial').map(({ id, nombre }) => ({ id, nombre })),
      }
    },
    async setChofer(date, type, cambio) {
      fail((await sb.rpc('set_chofer', {
        p_date: date, p_type: type,
        p_id: cambio && 'id' in cambio ? cambio.id : null,
        p_nombre: cambio && 'nombre' in cambio ? cambio.nombre : null,
      })).error)
    },
    async setOficial(fecha, type, id, alcance) {
      fail((await sb.rpc('set_oficial', { p_fecha: fecha, p_type: type, p_id: id, p_alcance: alcance })).error)
    },
    async listApertura() {
      const { data, error } = await sb.rpc('list_apertura')
      fail(error)
      return ((data ?? []) as (string | { list_apertura: string })[]).map((r) => (typeof r === 'string' ? r : r.list_apertura))
    },
    async setPermisoApertura(userId, si) {
      fail((await sb.rpc('set_permiso_apertura', { p_user: userId, p_si: si })).error)
    },

    // ---------- HidraMap ----------
    async listHidrantes() {
      const uid = (await sb.auth.getSession()).data.session?.user.id
      const out: Hidrante[] = []
      // Supabase devuelve como máximo 1000 filas por pedido: se piden de a páginas
      for (let from = 0; ; from += 1000) {
        const { data, error } = await sb
          .from('hidrantes')
          .select('id, lat, lng, precision_m, tipo, estado, foto_path, foto_url, cargado_por, cargado_por_nombre, created_at, origen')
          .order('created_at', { ascending: false })
          .range(from, from + 999)
        fail(error)
        for (const r of data ?? []) {
          out.push({
            id: r.id, lat: r.lat, lng: r.lng, precision_m: r.precision_m, tipo: r.tipo, estado: r.estado,
            foto: r.foto_path ? sb.storage.from('hidrantes').getPublicUrl(r.foto_path).data.publicUrl : r.foto_url,
            cargado_por_nombre: r.cargado_por_nombre, created_at: r.created_at, origen: r.origen,
            mio: !!uid && r.cargado_por === uid,
          })
        }
        if (!data || data.length < 1000) break
      }
      return out
    },
    async guardarHidrante(c) {
      const uid = (await sb.auth.getSession()).data.session?.user.id
      if (!uid) throw new Error('Tenés que iniciar sesión')
      const path = `${uid}/${Date.now()}-${Math.random().toString(16).slice(2, 8)}.jpg`
      const up = await sb.storage.from('hidrantes').upload(path, c.foto, { contentType: 'image/jpeg', upsert: false })
      if (up.error) throw new Error(`No se pudo subir la foto: ${up.error.message}`)
      const { data, error } = await sb.rpc('guardar_hidrante', {
        p_lat: c.lat, p_lng: c.lng, p_precision: Math.round(c.precision), p_lectura: c.lectura,
        p_tipo: c.tipo, p_estado: c.estado, p_foto_path: path,
      })
      fail(error)
      return data as string
    },
    async fiestasEstado() {
      const [res, mias, cfg] = await Promise.all([
        sb.rpc('fiestas_resumen'),
        sb.from('fiestas_reservas').select('guardia_id, familiares'),
        sb.from('fiestas_config').select('abierta').eq('id', 1).maybeSingle(),
      ])
      fail(res.error)
      fail(mias.error)
      fail(cfg.error)
      return {
        guardias: (res.data ?? []) as FiestaGuardia[],
        mias: Object.fromEntries(((mias.data ?? []) as { guardia_id: string; familiares: number }[]).map((r) => [r.guardia_id, r.familiares])),
        abierta: cfg.data?.abierta ?? true,
      }
    },
    async fiestasReservar(guardia, familiares) {
      fail((await sb.rpc('fiestas_reservar', { p_guardia: guardia, p_familiares: familiares })).error)
    },
    async fiestasCancelar(guardia) {
      fail((await sb.rpc('fiestas_cancelar', { p_guardia: guardia })).error)
    },
    async fiestasDetalle() {
      const { data, error } = await sb.rpc('fiestas_detalle')
      fail(error)
      return (data ?? []) as FiestaDetalle[]
    },
    async fiestasSetAbierta(abierta) {
      fail((await sb.rpc('fiestas_set_abierta', { p_abierta: abierta })).error)
    },
    async habilitarATodos(app) {
      const { data, error } = await sb.rpc('habilitar_app_a_todos', { p_app: app })
      fail(error)
      return (data as number) ?? 0
    },
    async importarHidrantes(filas) {
      let total = 0
      for (let i = 0; i < filas.length; i += 500) {
        const { data, error } = await sb.rpc('importar_hidrantes', { p_filas: filas.slice(i, i + 500) })
        fail(error)
        total += (data as number) ?? 0
      }
      return total
    },
    async listCapas() {
      const { data, error } = await sb.from('hidramap_capas').select('id, nombre, orden, geojson').order('orden')
      fail(error)
      return (data ?? []) as CapaMapa[]
    },
  }
}

const nombrePlanilla = (apellido: string, nombre: string) => {
  const ap = apellido.trim()
  return ap.charAt(0).toUpperCase() + ap.slice(1) + (nombre.trim() ? ` ${nombre.trim()[0].toUpperCase()}.` : '')
}

// ---------------------------------------------------------------------------
// Versión de demostración: funciona sin backend, para probar la interfaz.
// Simula a otros bomberos (nombres inventados) reservando cada pocos segundos.
// ---------------------------------------------------------------------------
const DEMO_PERSONAL = (
  'Acosta M.,Benítez L.,Bravo S.,Cabral D.,Castro P.,Correa J.,Díaz A.,Domínguez F.,Duarte R.,Escobar N.,' +
  'Farías G.,Ferreyra C.,Flores M.,Gallo E.,Giménez T.,Godoy L.,Gómez R.,Herrera V.,Ibarra J.,Juárez S.,' +
  'Ledesma P.,Luna A.,Maidana H.,Medina C.,Molina D.,Moreno F.,Navarro I.,Núñez B.,Ojeda M.,Ortiz L.,' +
  'Paz G.,Peralta R.,Ponce A.,Quiroga E.,Ramos N.,Ríos J.,Rojas T.,Romero C.,Ruiz M.,Sánchez P.,' +
  'Sosa F.,Suárez L.,Torres D.,Vallejos S.,Vega R.,Vera A.,Villalba G.,Zalazar M.,Aguirre J.,Blanco E.'
).split(',')

const NOMBRES_DEMO: Record<string, string> = {
  A: 'Alberto', B: 'Bruno', C: 'Carla', D: 'Daniel', E: 'Esteban', F: 'Florencia', G: 'Gustavo', H: 'Hernán',
  I: 'Iván', J: 'Julieta', L: 'Lucas', M: 'Martín', N: 'Natalia', P: 'Pablo', R: 'Rodrigo', S: 'Sofía', T: 'Tomás', V: 'Valeria',
}

function demoApi(): Api {
  const month = nextMonthISO()
  let email: string | null = null
  let miNombre = 'Demo U.'
  const TODAS: Permisos = { guardias: 'admin', fiestas: 'admin', hidramap: 'admin' }
  let miPerfil: MiPerfil = { email: '', rol: 'super', estado: 'activo', apps: TODAS }
  const authSubs = new Set<(s: { email: string | null; recovery: boolean }) => void>()
  const countSubs = new Set<(c: Count) => void>()
  const others = new Map<string, string[]>() // guardia -> nombres
  const cupo = new Map<string, number>() // nombre -> guardias que tiene
  let mine: Mine[] = []
  const funciones = new Map<string, Partial<Record<Funcion, string>>>() // guardia -> función -> nombre (en la demo el id es el nombre)
  const MI_ID = 'demo-yo'
  let abierta = true
  const horarios = new Map<string, string>() // guardia|nombre -> horario
  const agregados = new Set<string>() // guardia|nombre cargados por un administrador
  const CHOFERES = [{ id: 1, nombre: 'Vera R.' }, { id: 2, nombre: 'Lugo D.' }, { id: 3, nombre: 'Ortiz F.' }, { id: 4, nombre: 'Suárez M.', suplente: true }]
  const OFICIALES = [{ id: 1, nombre: 'CASTRO Andrés' }, { id: 2, nombre: 'MEDINA Silvia' }, { id: 3, nombre: 'PONCE Gustavo' }, { id: 4, nombre: 'RIVAS Héctor' }]
  const choferCambio = new Map<string, { id: number } | { nombre: string }>()
  const oficialCambio = new Map<string, number>()
  const apertura = new Set<string>()

  // Guardias de Fiestas de demostración
  const fiestas: FiestaGuardia[] = [
    { id: 'NB24', nombre: 'Nochebuena', fecha: '2026-12-24', franja: 'noche', bomberos: 0, familiares: 0 },
    { id: 'NAV25', nombre: 'Navidad', fecha: '2026-12-25', franja: 'dia', bomberos: 0, familiares: 0 },
    { id: 'FA31', nombre: 'Fin de Año', fecha: '2026-12-31', franja: 'noche', bomberos: 0, familiares: 0 },
    { id: 'AN01', nombre: 'Año Nuevo', fecha: '2027-01-01', franja: 'dia', bomberos: 0, familiares: 0 },
  ]
  const fiestasOtros: FiestaDetalle[] = []
  DEMO_PERSONAL.slice(0, 34).forEach((n, i) => {
    const g = fiestas[i % 4]
    const [apellido, inicial] = n.split(' ')
    fiestasOtros.push({ guardia_id: g.id, apellido, nombre: inicial ?? '', legajo: `147/${300 + i}`, dependencia: ['CM', 'Dto 1', 'Dto 2'][i % 3], email: `bombero${300 + i}@ejemplo.com`, familiares: (i * 7) % 5, updated_at: new Date(Date.now() - i * 3_600_000).toISOString() })
  })
  const fiestasMias: Record<string, number> = {}
  let fiestasAbierta = true

  // HidraMap de demostración: hidrantes inventados alrededor del cuartel de Morón
  const hidrantes: Hidrante[] = []
  {
    let s2 = 5
    const r2 = () => ((s2 = (s2 * 9301 + 49297) % 233280) / 233280)
    const estados = ['Operativo', 'Operativo', 'Operativo', 'No operativo', 'No se encuentra'] as const
    for (let i = 0; i < 70; i++) {
      hidrantes.push({
        id: (0x10000000 + Math.floor(r2() * 0xefffffff)).toString(16).slice(0, 8),
        lat: -34.6505 + (r2() - 0.5) * 0.03, lng: -58.6195 + (r2() - 0.5) * 0.04,
        precision_m: 4 + Math.floor(r2() * 20), tipo: r2() < 0.6 ? '63' : '114', estado: estados[Math.floor(r2() * estados.length)],
        foto: null, cargado_por_nombre: DEMO_PERSONAL[Math.floor(r2() * DEMO_PERSONAL.length)],
        created_at: new Date(Date.now() - Math.floor(r2() * 200) * 86_400_000).toISOString(),
        origen: i < 40 ? 'importado' : 'app', mio: false,
      })
    }
    hidrantes.sort((a, b) => b.created_at.localeCompare(a.created_at))
  }

  let seed = 11
  const rnd = () => ((seed = (seed * 9301 + 49297) % 233280) / 233280)
  const slots = monthDays(month).flatMap((d) => (['dia', 'noche'] as ShiftType[]).map((t) => key(d, t)))
  slots.forEach((k) => others.set(k, []))

  const taken = (k: string) => others.get(k)!.length + mine.filter((m) => m.status !== 'cancelled' && key(m.shift_date, m.shift_type) === k).length
  const addTo = (k: string, n: string) => {
    if (taken(k) >= MAX_POR_GUARDIA || (cupo.get(n) ?? 0) >= 8 || others.get(k)!.includes(n)) return false
    others.get(k)!.push(n)
    cupo.set(n, (cupo.get(n) ?? 0) + 1)
    return true
  }
  // Cada bombero inventado ya eligió entre 3 y 6 guardias
  for (const n of DEMO_PERSONAL) {
    const want = 3 + Math.floor(rnd() * 4)
    for (let tries = 0; (cupo.get(n) ?? 0) < want && tries < 40; tries++) addTo(slots[Math.floor(rnd() * slots.length)], n)
  }

  // En la demo, parte de las guardias ya tienen encargado (y algunas ayudante)
  for (const k of slots) {
    const list = others.get(k)!
    if (list.length >= 2 && rnd() < 0.6) {
      const i = Math.floor(rnd() * list.length)
      funciones.set(k, { encargado: list[i], ...(rnd() < 0.5 ? { ayudante: list[(i + 1) % list.length] } : {}) })
    }
  }

  const emit = (k: string) => {
    const [shift_date, shift_type] = k.split('|') as [string, ShiftType]
    countSubs.forEach((cb) => cb({ shift_date, shift_type, taken: taken(k) }))
  }
  const wait = (ms = 250) => new Promise((r) => setTimeout(r, ms))
  const expire = () => {
    const now = Date.now()
    const gone = mine.filter((m) => m.status === 'held' && m.held_until && Date.parse(m.held_until) < now)
    mine = mine.filter((m) => !gone.includes(m))
    gone.forEach((m) => emit(key(m.shift_date, m.shift_type)))
  }

  // De vez en cuando alguien suma o suelta una guardia
  setInterval(() => {
    const k = slots[Math.floor(Math.random() * slots.length)]
    const list = others.get(k)!
    if (Math.random() < 0.7) {
      const n = DEMO_PERSONAL[Math.floor(Math.random() * DEMO_PERSONAL.length)]
      if (!addTo(k, n)) return
    } else if (list.length) {
      const n = list.splice(Math.floor(Math.random() * list.length), 1)[0]
      cupo.set(n, (cupo.get(n) ?? 1) - 1)
      const f = funciones.get(k)
      if (f) for (const fn of ['encargado', 'ayudante'] as Funcion[]) if (f[fn] === n) delete f[fn]
    } else return
    emit(k)
  }, 2500)

  // Listado de usuarios inventado para la pantalla Usuarios
  const DEPS = ['CM', 'Dto 1', 'Dto 2'] as const
  const usuarios: Usuario[] = DEMO_PERSONAL.map((n, i) => {
    const [ap, ini] = n.split(' ')
    const sinTilde = ap.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
    return {
      id: `demo-${i}`,
      email: `${sinTilde}${100 + i}@ejemplo.com`,
      apellido: ap,
      nombre: NOMBRES_DEMO[ini[0]] ?? ini.replace('.', ''),
      legajo: `147/${(203 + i * 7) % 900}`,
      dependencia: DEPS[i % 3],
      rol: i === 4 ? 'admin' : 'usuario',
      estado: (i >= 46 ? 'pendiente' : i === 30 ? 'baja' : 'activo') as Estado,
      apps: (i >= 46 ? {} : { guardias: i === 17 ? 'admin' : 'usuario', ...(i % 4 === 0 ? { hidramap: i === 8 ? 'admin' : 'usuario' } : {}) }) as Permisos,
      guardias: 0,
      created_at: new Date(Date.now() - i * 3_600_000).toISOString(),
    }
  })

  const login = (e: string) => {
    email = e
    if (miPerfil.email !== e)
      miPerfil = { email: e, rol: 'super', estado: 'activo', apps: TODAS, nombre: 'Demo', apellido: 'Usuario', legajo: '147/1', dependencia: 'CM' }
    authSubs.forEach((cb) => cb({ email, recovery: false }))
  }

  return {
    demo: true,
    async getEmail() {
      return email
    },
    onAuth(cb) {
      authSubs.add(cb)
      return () => authSubs.delete(cb)
    },
    async signIn(legajo) {
      await wait()
      login(`legajo${legajo.replace('/', '-')}@ejemplo.com`)
    },
    async signUp(e, _pw, perfil) {
      await wait()
      // En la demo la cuenta nueva entra como superusuario para recorrer todo (en la real queda pendiente)
      miPerfil = { email: e, rol: 'super', estado: 'activo', apps: TODAS, ...perfil }
      miNombre = nombrePlanilla(perfil.apellido, perfil.nombre)
      login(e)
      return { needsConfirm: false }
    },
    async resetPassword() {
      await wait()
    },
    async updatePassword() {
      await wait()
    },
    async signOut() {
      email = null
      mine = []
      authSubs.forEach((cb) => cb({ email: null, recovery: false }))
    },
    async targetMonth() {
      return month
    },
    async cleanup() {
      expire()
    },
    async loadCounts() {
      return slots.map((k) => {
        const [shift_date, shift_type] = k.split('|') as [string, ShiftType]
        return { shift_date, shift_type, taken: taken(k) }
      })
    },
    async loadMine() {
      expire()
      return mine.map((m) => {
        const f = funciones.get(key(m.shift_date, m.shift_type)) ?? {}
        const funcion = f.encargado === MI_ID ? 'encargado' : f.ayudante === MI_ID ? 'ayudante' : null
        return { ...m, funcion: m.status === 'confirmed' ? funcion : null }
      })
    },
    subscribeCounts(cb) {
      countSubs.add(cb)
      return () => countSubs.delete(cb)
    },
    async hold(date, type) {
      await wait()
      expire()
      const k = key(date, type)
      if (!abierta) throw new Error('La anotación de guardias está cerrada')
      if (mine.some((m) => m.status === 'confirmed' && m.origen !== 'admin')) throw new Error('Ya confirmaste tus guardias de este mes. Cualquier cambio lo hace la jefatura.')
      if (taken(k) >= MAX_POR_GUARDIA) throw new Error('Esa guardia ya está completa')
      const until = mine[0]?.held_until ?? new Date(Date.now() + MINUTOS_RETENCION * 60_000).toISOString()
      mine.push({ shift_date: date, shift_type: type, status: 'held', held_until: until, origen: 'usuario' })
      emit(k)
      return until
    },
    async release(date, type) {
      await wait(150)
      mine = mine.filter((m) => !(m.shift_date === date && m.shift_type === type && m.status === 'held'))
      emit(key(date, type))
    },
    async confirm(hs) {
      await wait(500)
      expire()
      if (!mine.some((m) => m.status === 'held')) throw new Error('No tenés guardias para confirmar (puede que se haya vencido el tiempo)')
      mine = mine.map((m) => m.status === 'held'
        ? { ...m, status: 'confirmed', held_until: null, horario: hs[key(m.shift_date, m.shift_type)]?.trim().slice(0, 20) || null }
        : m)
      return mine.filter((m) => m.status === 'confirmed').map(({ shift_date, shift_type }) => ({ shift_date, shift_type })).sort((a, b) =>
        (a.shift_date + a.shift_type).localeCompare(b.shift_date + b.shift_type),
      )
    },
    async sendReport() {
      await wait(900)
    },
    async legajoDisponible(legajo) {
      await wait(150)
      return !usuarios.some((u) => u.legajo === legajo)
    },
    async myProfile() {
      return { ...miPerfil } // en la demo sos superusuario para ver todas las pantallas
    },
    async updateMyProfile(p) {
      await wait()
      if (usuarios.some((u) => u.legajo === p.legajo)) throw new Error(`El legajo ${p.legajo} ya está registrado con otra cuenta`)
      miPerfil = { ...miPerfil, ...p }
      miNombre = nombrePlanilla(p.apellido, p.nombre)
    },
    async listUsers() {
      await wait(300)
      const cuenta = (n: string) => [...others.values()].filter((l) => l.includes(n)).length
      const yo: Usuario = {
        id: 'demo-yo', email: miPerfil.email, nombre: miPerfil.nombre, apellido: miPerfil.apellido,
        legajo: miPerfil.legajo, dependencia: miPerfil.dependencia, rol: miPerfil.rol, estado: miPerfil.estado, apps: miPerfil.apps,
        guardias: mine.filter((m) => m.status === 'confirmed').length, created_at: new Date().toISOString(),
      }
      return [yo, ...usuarios.map((u) => ({ ...u, apps: { ...u.apps }, guardias: cuenta(`${u.apellido} ${u.nombre![0]}.`) }))].sort(
        (a, b) => Number(b.estado === 'pendiente') - Number(a.estado === 'pendiente') || (a.apellido ?? '').localeCompare(b.apellido ?? '', 'es'),
      )
    },
    async setRole(id, rol: Rol) {
      await wait(200)
      if (id === 'demo-yo') {
        if (rol !== 'super' && !usuarios.some((u) => u.rol === 'super')) throw new Error('Tiene que quedar al menos un superusuario')
        miPerfil = { ...miPerfil, rol }
        return
      }
      const u = usuarios.find((x) => x.id === id)
      if (u) u.rol = rol
    },
    async setEstado(id, estado) {
      await wait(200)
      if (id === 'demo-yo') throw new Error('No podés cambiar el estado de tu propia cuenta')
      const u = usuarios.find((x) => x.id === id)
      if (u) u.estado = estado
    },
    async setAppAccess(id, app: AppId, rol: AppRol | null) {
      await wait(200)
      const u = usuarios.find((x) => x.id === id)
      if (!u) return
      if (rol) u.apps[app] = rol
      else delete u.apps[app]
    },
    async loadCalendar() {
      await wait(300)
      const out: CalEntry[] = []
      for (const k of slots) {
        const [shift_date, shift_type] = k.split('|') as [string, ShiftType]
        const f = funciones.get(k) ?? {}
        const people = others.get(k)!.map((n) => ({ id: n, nombre: n.replace(/^manual:/, ''), horario: horarios.get(`${k}|${n}`) ?? null }))
        const yo = mine.find((m) => m.status === 'confirmed' && key(m.shift_date, m.shift_type) === k)
        if (yo) people.push({ id: MI_ID, nombre: miNombre, horario: yo.horario ?? null })
        people
          .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
          .forEach((p) =>
            out.push({
              shift_date, shift_type, user_id: p.id, nombre: p.nombre,
              funcion: f.encargado === p.id ? 'encargado' : f.ayudante === p.id ? 'ayudante' : null,
              horario: p.horario, origen: agregados.has(`${k}|${p.id}`) ? 'admin' : 'usuario', manual: p.id.startsWith('manual:'),
            }),
          )
      }
      return out
    },
    async listHidrantes() {
      await wait(300)
      return hidrantes.map((h) => ({ ...h }))
    },
    async guardarHidrante(c) {
      await wait(700)
      if (c.precision > 30) throw new Error('El GPS todavía no es preciso (hace falta ±30 m o mejor).')
      const id = Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0')
      hidrantes.unshift({
        id, lat: c.lat, lng: c.lng, precision_m: Math.round(c.precision), tipo: c.tipo, estado: c.estado,
        foto: window.URL.createObjectURL(c.foto), cargado_por_nombre: miNombre, created_at: new Date().toISOString(), origen: 'app', mio: true,
      })
      return id
    },
    async fiestasEstado() {
      await wait(250)
      return {
        guardias: fiestas.map((g) => {
          const otros = fiestasOtros.filter((o) => o.guardia_id === g.id)
          const mia = fiestasMias[g.id]
          return { ...g, bomberos: otros.length + (mia !== undefined ? 1 : 0), familiares: otros.reduce((a, o) => a + o.familiares, 0) + (mia ?? 0) }
        }),
        mias: { ...fiestasMias },
        abierta: fiestasAbierta,
      }
    },
    async fiestasReservar(g, n) {
      await wait(300)
      if (!fiestasAbierta) throw new Error('La anotación para las fiestas está cerrada. Consultá con la jefatura.')
      fiestasMias[g] = n
    },
    async fiestasCancelar(g) {
      await wait(300)
      if (!fiestasAbierta) throw new Error('La anotación para las fiestas está cerrada. Consultá con la jefatura.')
      delete fiestasMias[g]
    },
    async fiestasDetalle() {
      await wait(300)
      const mias = Object.entries(fiestasMias).map(([g, n]) => ({ guardia_id: g, apellido: miPerfil.apellido ?? 'Demo', nombre: miPerfil.nombre ?? '', legajo: miPerfil.legajo ?? null, dependencia: miPerfil.dependencia ?? null, email: miPerfil.email, familiares: n, updated_at: new Date().toISOString() }))
      return [...fiestasOtros, ...mias].sort((a, b) => fiestas.findIndex((g) => g.id === a.guardia_id) - fiestas.findIndex((g) => g.id === b.guardia_id) || a.apellido.localeCompare(b.apellido, 'es') || a.nombre.localeCompare(b.nombre, 'es'))
    },
    async fiestasSetAbierta(b) {
      await wait(200)
      fiestasAbierta = b
    },
    async habilitarATodos(app) {
      await wait(300)
      let n = 0
      for (const u of usuarios) if (u.estado === 'activo' && !u.apps[app]) { u.apps[app] = 'usuario'; n++ }
      return n
    },
    async importarHidrantes(filas) {
      await wait(500)
      let n = 0
      for (const f of filas) {
        if (f.id && hidrantes.some((h) => h.id === f.id)) continue
        hidrantes.push({
          id: f.id || Math.floor(Math.random() * 0xffffffff).toString(16).padStart(8, '0'),
          lat: f.lat, lng: f.lng, precision_m: f.precision_m ?? null, tipo: f.tipo, estado: f.estado,
          foto: f.foto_url ?? null, cargado_por_nombre: f.cargado_por_nombre ?? null,
          created_at: f.created_at ?? new Date().toISOString(), origen: 'importado', mio: false,
        })
        n++
      }
      return n
    },
    async listCapas() {
      await wait(200)
      return [{ id: 'jurisdiccion', nombre: 'Jurisdicción y destacamentos', orden: 1, geojson: JURISDICCION_DEMO }]
    },
    async setFuncion(date, type, funcion, userId) {
      await wait(200)
      const k = key(date, type)
      const anotado = userId === MI_ID
        ? mine.some((m) => m.status === 'confirmed' && key(m.shift_date, m.shift_type) === k)
        : !!userId && others.get(k)!.includes(userId)
      if (userId && !anotado) throw new Error('Esa persona no tiene esta guardia confirmada')
      const f = { ...(funciones.get(k) ?? {}) }
      delete f[funcion]
      if (userId) {
        for (const fn of ['encargado', 'ayudante'] as Funcion[]) if (f[fn] === userId) delete f[fn]
        f[funcion] = userId
      }
      funciones.set(k, f)
    },
    async guardiasEstado() {
      return { mes: month, abierta, puede_abrir: true, es_admin: true }
    },
    async setAbierta(a) {
      await wait(200)
      abierta = a
    },
    async misDiasOficial() {
      // En la demostración sos oficial de la segunda semana del mes
      const d = monthDays(month)
      const ini = d.find((x, i) => i > 0 && weekdayIndex(x) === 0) ?? d[0]
      const out: DiaOficial[] = [{ fecha: ini, shift_type: 'noche', semana_inicio: ini, semana_num: 2 }]
      for (let i = 1; i <= 7; i++) {
        const f = d[d.indexOf(ini) + i]
        if (!f) break
        out.push({ fecha: f, shift_type: 'dia', semana_inicio: ini, semana_num: 2 })
        if (i < 7) out.push({ fecha: f, shift_type: 'noche', semana_inicio: ini, semana_num: 2 })
      }
      return out
    },
    async personas() {
      const deps = ['CM', 'CM', 'Dto 1', 'CM', 'Dto 2']
      return [{ user_id: MI_ID, nombre: miNombre, legajo: '147/1', dependencia: 'CM', acceso: true },
        ...DEMO_PERSONAL.map((n, i) => ({ user_id: n, nombre: n, legajo: `147/${300 + i * 7}`, dependencia: deps[i % 5], acceso: i % 9 !== 4 }))]
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'))
    },
    async adminAgregarManual(nombre, date, type, horario) {
      await wait(200)
      const k = key(date, type)
      if (taken(k) >= MAX_POR_GUARDIA) throw new Error('Esa guardia ya está completa')
      const id = `manual:${nombre}`
      others.get(k)!.push(id)
      if (horario) horarios.set(`${k}|${id}`, horario)
      agregados.add(`${k}|${id}`)
      emit(k)
    },
    async adminAgregar(userId, date, type, horario) {
      await wait(200)
      const k = key(date, type)
      if (taken(k) >= MAX_POR_GUARDIA) throw new Error('Esa guardia ya está completa')
      if (userId === MI_ID) {
        if (mine.some((m) => m.status !== 'cancelled' && key(m.shift_date, m.shift_type) === k)) throw new Error('Esa persona ya está en esa guardia')
        mine.push({ shift_date: date, shift_type: type, status: 'confirmed', held_until: null, origen: 'admin', horario })
      } else {
        if (others.get(k)!.includes(userId)) throw new Error('Esa persona ya está en esa guardia')
        others.get(k)!.push(userId)
        if (horario) horarios.set(`${k}|${userId}`, horario)
      }
      agregados.add(`${k}|${userId}`)
      emit(k)
    },
    async adminQuitar(userId, date, type) {
      await wait(200)
      const k = key(date, type)
      if (userId === MI_ID) {
        mine = mine.map((m) => (m.status === 'confirmed' && key(m.shift_date, m.shift_type) === k
          ? { ...m, status: 'cancelled', funcion: null, cancelado_at: new Date().toISOString() } : m))
      } else {
        others.set(k, others.get(k)!.filter((n) => n !== userId))
      }
      const f = funciones.get(k)
      if (f) for (const fn of ['encargado', 'ayudante'] as Funcion[]) if (f[fn] === userId) delete f[fn]
      emit(k)
    },
    async adminMover(userId, from, to) {
      const h = userId === MI_ID
        ? mine.find((m) => m.status === 'confirmed' && m.shift_date === from.date && m.shift_type === from.type)?.horario ?? null
        : horarios.get(`${key(from.date, from.type)}|${userId}`) ?? null
      if (taken(key(to.date, to.type)) >= MAX_POR_GUARDIA) throw new Error('Esa guardia ya está completa')
      await this.adminQuitar(userId, from.date, from.type)
      await this.adminAgregar(userId, to.date, to.type, h)
    },
    async adminSetHorario(userId, date, type, horario) {
      await wait(150)
      const k = key(date, type)
      if (userId === MI_ID) mine = mine.map((m) => (m.status === 'confirmed' && key(m.shift_date, m.shift_type) === k ? { ...m, horario } : m))
      else if (horario) horarios.set(`${k}|${userId}`, horario)
      else horarios.delete(`${k}|${userId}`)
    },
    async extras(m) {
      const choferes = new Map<string, Asignado>()
      const oficiales = new Map<string, Asignado>()
      monthDays(m).forEach((d, i) => {
        ;(['dia', 'noche'] as ShiftType[]).forEach((t) => {
          const c = choferCambio.get(key(d, t))
          const base = CHOFERES[i % 3]
          if (!c) choferes.set(key(d, t), { id: base.id, nombre: base.nombre, manual: false })
          else if ('nombre' in c) choferes.set(key(d, t), { id: null, nombre: c.nombre, manual: true })
          else choferes.set(key(d, t), { id: c.id, nombre: CHOFERES.find((x) => x.id === c.id)?.nombre ?? '', manual: true })
        })
        ;(['dia', 'noche'] as ShiftType[]).forEach((t) => {
          const manual = oficialCambio.get(key(d, t))
          const semana = Math.floor((2 * (i + weekdayIndex(monthDays(m)[0])) + (t === 'noche' ? 1 : 0) - 1) / 14)
          const o = OFICIALES.find((x) => x.id === manual) ?? OFICIALES[((semana % OFICIALES.length) + OFICIALES.length) % OFICIALES.length]
          oficiales.set(key(d, t), { id: o.id, nombre: o.nombre, manual: manual !== undefined })
        })
      })
      return { choferes, oficiales }
    },
    async listas() {
      return { choferes: CHOFERES, oficiales: OFICIALES }
    },
    async setChofer(date, type, cambio) {
      await wait(150)
      if (cambio === null) choferCambio.delete(key(date, type))
      else choferCambio.set(key(date, type), cambio)
    },
    async setOficial(fecha, type, id, alcance) {
      await wait(150)
      const afectados = alcance === 'guardia' ? [key(fecha, type)] : [key(fecha, 'dia'), key(fecha, 'noche')]
      for (const k of afectados) {
        if (id === null) oficialCambio.delete(k)
        else oficialCambio.set(k, id)
      }
    },
    async listApertura() {
      return [...apertura]
    },
    async setPermisoApertura(userId, si) {
      await wait(150)
      if (si) apertura.add(userId)
      else apertura.delete(userId)
    },
  }
}

export const api: Api = URL && KEY ? supabaseApi(URL, KEY) : demoApi()
