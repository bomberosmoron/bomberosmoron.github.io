import type { FeatureCollection } from 'geojson'

export type ShiftType = 'dia' | 'noche'

export type Funcion = 'encargado' | 'ayudante'

export interface Mine {
  shift_date: string // YYYY-MM-DD
  shift_type: ShiftType
  status: 'held' | 'confirmed' | 'cancelled'
  held_until: string | null
  funcion?: Funcion | null
  /** 'admin': la cargó un administrador */
  origen?: 'usuario' | 'admin'
  horario?: string | null
  cancelado_at?: string | null
}

/** Estado de la anotación del mes */
export interface GuardiasEstado {
  mes: string // YYYY-MM-01
  abierta: boolean
  puede_abrir: boolean
  es_admin: boolean
}

/** Chofer de una guardia u oficial de una semana, según la rotación o un cambio a mano */
export interface Asignado {
  id: number | null
  nombre: string | null
  manual: boolean
}

export interface Extras {
  choferes: Map<string, Asignado> // key(fecha, franja)
  oficiales: Map<string, Asignado> // key(fecha, franja): la semana empieza el domingo en la nocturna
}

export interface ListaItem {
  id: number
  nombre: string
  /** Chofer suplente: no entra en la rotación */
  suplente?: boolean
}

/** Guardias en que soy oficial de semana */
export interface DiaOficial {
  fecha: string
  shift_type: ShiftType
  semana_inicio: string
  semana_num: number
}

export type AlcanceOficial = 'guardia' | 'dia' | 'semana'

export interface Persona {
  user_id: string
  nombre: string
  legajo: string | null
  dependencia: string | null
  /** Tiene la app Guardias habilitada */
  acceso?: boolean
}

export interface Count {
  shift_date: string
  shift_type: ShiftType
  taken: number
}

export interface Shift {
  shift_date: string
  shift_type: ShiftType
}

export interface CalEntry {
  shift_date: string
  shift_type: ShiftType
  user_id: string
  nombre: string // "Apellido I."
  funcion: Funcion | null
  horario: string | null
  origen: 'usuario' | 'admin'
  /** Nombre escrito a mano por un administrador (persona sin cuenta) */
  manual?: boolean
}

export type Dependencia = 'CM' | 'Dto 1' | 'Dto 2'
/** Rol en la plataforma: admin aprueba cuentas y da permisos; super además nombra administradores */
export type Rol = 'usuario' | 'admin' | 'super'
export type Estado = 'pendiente' | 'activo' | 'baja'
export type AppId = 'guardias' | 'fiestas' | 'hidramap'
/** Rol dentro de cada app */
export type AppRol = 'usuario' | 'admin'
export type Permisos = Partial<Record<AppId, AppRol>>

/** Datos que carga cada persona al registrarse */
export interface Perfil {
  nombre: string
  apellido: string
  legajo: string // "147/123"
  dependencia: Dependencia
}

export interface MiPerfil extends Partial<Perfil> {
  email: string
  rol: Rol
  estado: Estado
  apps: Permisos
}

export interface Usuario extends Partial<Perfil> {
  id: string
  email: string
  rol: Rol
  estado: Estado
  apps: Permisos
  guardias: number // confirmadas en el mes que se está cargando
  created_at: string
}

// ---------- HidraMap ----------
/** Capa de referencia del mapa (jurisdicción, destacamentos). Cada elemento usa las propiedades
 *  nombre, clase ('zona' | 'destacamento') y color. */
export interface CapaMapa {
  id: string
  nombre: string
  orden: number
  geojson: FeatureCollection
}

export type TipoHidrante = '63' | '114'
export type EstadoHidrante = 'Operativo' | 'No operativo' | 'No se encuentra'

export interface Hidrante {
  id: string
  lat: number
  lng: number
  precision_m: number | null
  tipo: TipoHidrante
  estado: EstadoHidrante
  foto: string | null // URL lista para mostrar
  cargado_por_nombre: string | null
  created_at: string
  origen: 'app' | 'importado'
  mio: boolean
}

export interface NuevaCarga {
  lat: number
  lng: number
  precision: number
  lectura: string // ISO, hora de la lectura GPS
  tipo: TipoHidrante
  estado: EstadoHidrante
  foto: Blob
}

/** Fila del historial a importar desde la planilla */
export interface FilaImportada {
  id?: string
  lat: number
  lng: number
  precision_m?: number | null
  tipo: TipoHidrante
  estado: EstadoHidrante
  foto_url?: string | null
  cargado_por_nombre?: string | null
  created_at?: string | null
}

// ---------- Guardias de Fiestas ----------
export interface FiestaGuardia {
  id: string
  nombre: string
  fecha: string // YYYY-MM-DD
  franja: ShiftType
  bomberos: number
  familiares: number
}

export interface FiestasEstado {
  guardias: FiestaGuardia[]
  mias: Record<string, number> // guardia -> familiares
  abierta: boolean
}

export interface FiestaDetalle {
  guardia_id: string
  apellido: string
  nombre: string
  legajo: string | null
  dependencia: string | null
  email: string | null
  familiares: number
  updated_at: string
}

export interface AuthState {
  email: string | null
  recovery: boolean
}

/** Todo lo que la app necesita del backend. Hay una versión real (Supabase) y una de demostración. */
export interface Api {
  demo: boolean
  getEmail(): Promise<string | null>
  onAuth(cb: (s: AuthState) => void): () => void
  /** Ingreso con legajo ("147/123") y clave */
  signIn(legajo: string, password: string): Promise<void>
  signUp(email: string, password: string, perfil: Perfil): Promise<{ needsConfirm: boolean }>
  resetPassword(email: string): Promise<void>
  updatePassword(password: string): Promise<void>
  signOut(): Promise<void>

  targetMonth(): Promise<string> // YYYY-MM-01
  cleanup(): Promise<void>
  loadCounts(month: string): Promise<Count[]>
  loadMine(month: string): Promise<Mine[]>
  subscribeCounts(cb: (c: Count) => void): () => void
  hold(date: string, type: ShiftType): Promise<string>
  release(date: string, type: ShiftType): Promise<void>
  /** horarios: key(fecha, franja) -> texto libre */
  confirm(horarios: Record<string, string>): Promise<Shift[]>
  sendReport(): Promise<void>
  guardiasEstado(): Promise<GuardiasEstado>
  setAbierta(abierta: boolean): Promise<void>
  misDiasOficial(): Promise<DiaOficial[]>

  legajoDisponible(legajo: string): Promise<boolean>
  myProfile(): Promise<MiPerfil>
  updateMyProfile(p: Perfil): Promise<void>
  listUsers(): Promise<Usuario[]>
  setRole(userId: string, rol: Rol): Promise<void>
  setEstado(userId: string, estado: Estado): Promise<void>
  /** rol null quita el acceso a esa app */
  setAppAccess(userId: string, app: AppId, rol: AppRol | null): Promise<void>
  loadCalendar(month: string): Promise<CalEntry[]>

  listHidrantes(): Promise<Hidrante[]>
  /** Sube la foto y guarda la carga. Devuelve el ID del hidrante. */
  guardarHidrante(c: NuevaCarga): Promise<string>
  importarHidrantes(filas: FilaImportada[]): Promise<number>
  /** Capas de referencia del mapa (jurisdicción, destacamentos) */
  listCapas(): Promise<CapaMapa[]>

  fiestasEstado(): Promise<FiestasEstado>
  fiestasReservar(guardia: string, familiares: number): Promise<void>
  fiestasCancelar(guardia: string): Promise<void>
  fiestasDetalle(): Promise<FiestaDetalle[]>
  fiestasSetAbierta(abierta: boolean): Promise<void>
  /** Da permiso de usuario en esa app a todas las cuentas activas que no lo tienen. Devuelve cuántas. */
  habilitarATodos(app: AppId): Promise<number>
  /** userId null quita esa función de la guardia */
  setFuncion(date: string, type: ShiftType, funcion: Funcion, userId: string | null): Promise<void>

  // Cambios del administrador de Guardias
  personas(): Promise<Persona[]>
  adminAgregar(userId: string, date: string, type: ShiftType, horario: string | null): Promise<void>
  /** Persona sin cuenta, escrita a mano */
  adminAgregarManual(nombre: string, date: string, type: ShiftType, horario: string | null): Promise<void>
  adminQuitar(userId: string, date: string, type: ShiftType): Promise<void>
  adminMover(userId: string, from: { date: string; type: ShiftType }, to: { date: string; type: ShiftType }): Promise<void>
  adminSetHorario(userId: string, date: string, type: ShiftType, horario: string | null): Promise<void>
  extras(month: string): Promise<Extras>
  listas(): Promise<{ choferes: ListaItem[]; oficiales: ListaItem[] }>
  /** Otro chofer de la lista (id) o un nombre escrito a mano. null: vuelve a la rotación */
  setChofer(date: string, type: ShiftType, cambio: { id: number } | { nombre: string } | null): Promise<void>
  /** Oficial de una guardia, del día o de toda su semana. id null: vuelve a la rotación */
  setOficial(fecha: string, type: ShiftType, id: number | null, alcance: AlcanceOficial): Promise<void>
  /** Permiso de abrir y cerrar la anotación (lo da el superusuario) */
  listApertura(): Promise<string[]>
  setPermisoApertura(userId: string, si: boolean): Promise<void>
}
