import type { ShiftType } from './types'

const parse = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  return new Date(y, m - 1, d || 1)
}
const pad = (n: number) => String(n).padStart(2, '0')

export function nextMonthISO(): string {
  // Mes siguiente según la hora de Argentina
  const ar = new Date(new Date().toLocaleString('en-US', { timeZone: 'America/Argentina/Buenos_Aires' }))
  const d = new Date(ar.getFullYear(), ar.getMonth() + 1, 1)
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-01`
}

export function monthEndISO(month: string): string {
  const d = parse(month)
  const n = new Date(d.getFullYear(), d.getMonth() + 1, 1)
  return `${n.getFullYear()}-${pad(n.getMonth() + 1)}-01`
}

export function monthDays(month: string): string[] {
  const d = parse(month)
  const total = new Date(d.getFullYear(), d.getMonth() + 1, 0).getDate()
  return Array.from({ length: total }, (_, i) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(i + 1)}`)
}

export const monthName = (month: string) =>
  parse(month).toLocaleDateString('es-AR', { month: 'long' })

export const dayNumber = (iso: string) => parse(iso).getDate()
export const weekday = (iso: string) =>
  parse(iso).toLocaleDateString('es-AR', { weekday: 'short' }).replace('.', '')
export const weekdayIndex = (iso: string) => parse(iso).getDay() // 0 domingo
const cap = (s: string) => s.charAt(0).toUpperCase() + s.slice(1)
export const longDate = (iso: string) =>
  cap(parse(iso).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' }))

export const shiftName = (t: ShiftType) => (t === 'dia' ? 'Diurna' : 'Nocturna')
export const key = (date: string, type: ShiftType) => `${date}|${type}`

export function mmss(ms: number): string {
  const s = Math.max(0, Math.ceil(ms / 1000))
  return `${Math.floor(s / 60)}:${pad(s % 60)}`
}

const iso = (d: Date) => `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`

/** Suma días a una fecha YYYY-MM-DD */
export function addDays(date: string, n: number): string {
  const d = parse(date)
  d.setDate(d.getDate() + n)
  return iso(d)
}

/** Domingo de la semana de una fecha (las semanas van de domingo a sábado) */
export const sundayOf = (date: string) => addDays(date, -parse(date).getDay())

/** Número de semana del año: la semana 1 es la que tiene el 1 de enero */
export function weekNumber(sunday: string): number {
  const year = parse(addDays(sunday, 6)).getFullYear()
  const first = sundayOf(`${year}-01-01`)
  return Math.round((parse(sunday).getTime() - parse(first).getTime()) / (7 * 86_400_000)) + 1
}

/** "del 3 al 9 de enero" o "del 27 de diciembre al 2 de enero" */
export function weekRange(sunday: string): string {
  const a = parse(sunday)
  const b = parse(addDays(sunday, 6))
  const mes = (d: Date) => d.toLocaleDateString('es-AR', { month: 'long' })
  return a.getMonth() === b.getMonth()
    ? `del ${a.getDate()} al ${b.getDate()} de ${mes(b)}`
    : `del ${a.getDate()} de ${mes(a)} al ${b.getDate()} de ${mes(b)}`
}
