import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from './lib/api'
import type { AlcanceOficial, CalEntry, Extras, Funcion, ListaItem, Persona, ShiftType } from './lib/types'
import { addDays, dayNumber, key, longDate, monthDays, monthName, shiftName, weekdayIndex } from './lib/dates'
import { LUGARES_CON_CHOFER, MAX_POR_GUARDIA, MINIMO_COMPONENTES } from './config'

// Planilla del mes: semanas de domingo a sábado, una columna por franja y las filas
// Chofer, Enc. Guardia, Ayte. Guardia y Personal. Entra en una hoja A4 apaisada.
const DIAS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']
const TYPES: ShiftType[] = ['dia', 'noche']
const FUNCION_NOMBRE: Record<Funcion, string> = { encargado: 'Encargado', ayudante: 'Ayudante' }
const MIN_FILAS_PERSONAL = MAX_POR_GUARDIA - 2

interface Guardia {
  all: CalEntry[]
  enc?: CalEntry
  ayte?: CalEntry
  personal: CalEntry[]
}

type Fila = 'chofer' | 'enc' | 'ayte' | 'pers'
type Abierto = { tipo: 'guardia'; date: string; type: ShiftType } | { tipo: 'oficial'; fecha: string; type: ShiftType }

const shiftMonth = (m: string, delta: number) => {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(y, mo - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

/** Semanas del mes. Si hacen falta 6, los días de la última van a los casilleros vacíos de la primera. */
function semanas(month: string): { sunday: string; days: (string | null)[]; wrapped: boolean[] }[] {
  const days = monthDays(month)
  const cells: (string | null)[] = [...Array(weekdayIndex(days[0])).fill(null), ...days]
  while (cells.length % 7) cells.push(null)
  const weeks = Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))
  const wrapped = weeks.map(() => Array(7).fill(false) as boolean[])
  if (weeks.length > 5) {
    weeks[5].forEach((d, i) => {
      if (d && !weeks[0][i]) {
        weeks[0][i] = d
        wrapped[0][i] = true
      }
    })
    weeks.length = 5
  }
  const first = days[0]
  return weeks.map((w, i) => ({ sunday: addDays(addDays(first, -weekdayIndex(first)), i * 7), days: w, wrapped: wrapped[i] }))
}

export default function Calendar({ onBack }: { onBack: () => void }) {
  const [month, setMonth] = useState<string | null>(null)
  const [entries, setEntries] = useState<CalEntry[] | null>(null)
  const [extras, setExtras] = useState<Extras>({ choferes: new Map(), oficiales: new Map() })
  const [listas, setListas] = useState<{ choferes: ListaItem[]; oficiales: ListaItem[] }>({ choferes: [], oficiales: [] })
  const [personas, setPersonas] = useState<Persona[]>([])
  const [error, setError] = useState('')
  const [open, setOpen] = useState<Abierto | null>(null)
  const [busy, setBusy] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  const load = useCallback(async (m: string) => {
    setError('')
    try {
      const [e, x] = await Promise.all([api.loadCalendar(m), api.extras(m)])
      setEntries(e)
      setExtras(x)
    } catch (e) {
      setError((e as Error).message)
    }
  }, [])

  useEffect(() => {
    api.targetMonth().then((m) => setMonth(m)).catch((e) => setError((e as Error).message))
    api.listas().then(setListas).catch(() => {})
    api.personas().then(setPersonas).catch(() => {})
  }, [])
  useEffect(() => {
    if (month) {
      setEntries(null)
      load(month)
    }
  }, [month, load])
  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(''), 4500)
    return () => clearTimeout(t)
  }, [toast])

  // guardia -> encargado, ayudante y resto del personal
  const byShift = useMemo(() => {
    const map = new Map<string, Guardia>()
    for (const e of entries ?? []) {
      const k = key(e.shift_date, e.shift_type)
      if (!map.has(k)) map.set(k, { all: [], personal: [] })
      const g = map.get(k)!
      g.all.push(e)
      if (e.funcion === 'encargado') g.enc = e
      else if (e.funcion === 'ayudante') g.ayte = e
      else g.personal.push(e)
    }
    return map
  }, [entries])

  const weeks = useMemo(() => (month ? semanas(month) : []), [month])

  const componentes = (d: string, t: ShiftType) =>
    (byShift.get(key(d, t))?.all.length ?? 0) + (extras.choferes.get(key(d, t))?.nombre ? 1 : 0)

  // Guardias con gente pero sin encargado, en orden
  const pendientes = useMemo(() => {
    if (!month) return []
    return monthDays(month).flatMap((d) =>
      TYPES.filter((t) => {
        const g = byShift.get(key(d, t))
        return g && g.all.length > 0 && !g.enc
      }).map((t) => ({ date: d, type: t })),
    )
  }, [month, byShift])

  const stats = useMemo(() => {
    if (!month || !entries) return null
    const personas = new Set(entries.map((e) => e.user_id)).size
    const vacias = monthDays(month).flatMap((d) => TYPES.map((t) => componentes(d, t))).filter((n) => n < MINIMO_COMPONENTES).length
    return { ocupados: entries.length, personas, vacias }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [month, entries, byShift, extras])

  const filasPersonal = (week: (string | null)[]) =>
    Math.max(MIN_FILAS_PERSONAL, ...week.flatMap((d) => (d ? TYPES.map((t) => byShift.get(key(d, t))?.personal.length ?? 0) : [0])))

  const totalFilas = 1 + weeks.reduce((n, w) => n + 3 + 3 + filasPersonal(w.days), 0)
  // Alto de fila para que todo entre en una hoja A4 apaisada (198 mm útiles, menos título y separaciones)
  const rowMm = Math.min(5, 180 / Math.max(totalFilas, 1))

  async function run(id: string, fn: () => Promise<void>, ok?: string) {
    setBusy(id)
    try {
      await fn()
      if (month) await load(month)
      if (ok) setToast(ok)
    } catch (e) {
      setToast((e as Error).message)
      if (month) load(month)
    } finally {
      setBusy(null)
    }
  }

  function siguientePendiente() {
    const actual = open?.tipo === 'guardia' ? key(open.date, open.type) : ''
    const next = pendientes.find((p) => key(p.date, p.type) > actual) ?? pendientes[0]
    setOpen(next ? { tipo: 'guardia', ...next } : null)
  }

  const anio = month?.slice(0, 4) ?? ''

  return (
    <div className="cal-shell" style={{ ['--rh' as string]: `${rowMm.toFixed(2)}mm` }}>
      <header className="cal-bar no-print">
        <button className="link" onClick={onBack}>Volver a mis guardias</button>
        <div className="cal-month">
          <button className="btn icon-btn" aria-label="Mes anterior" onClick={() => month && setMonth(shiftMonth(month, -1))}>‹</button>
          <h1>
            Calendario de <span>{month ? monthName(month) : ''} {anio}</span>
          </h1>
          <button className="btn icon-btn" aria-label="Mes siguiente" onClick={() => month && setMonth(shiftMonth(month, 1))}>›</button>
        </div>
        <div className="cal-actions">
          <button className="btn" onClick={() => month && load(month)}>Actualizar</button>
          <button className="btn primary" onClick={() => window.print()} disabled={!entries}>Imprimir</button>
        </div>
        {stats && (
          <p className="muted small cal-stats">
            {stats.ocupados} lugares ocupados por {stats.personas} personas.
            {stats.vacias > 0 && <> <strong className="warn">{stats.vacias === 1 ? '1 guardia' : `${stats.vacias} guardias`} con menos de {MINIMO_COMPONENTES} integrantes</strong>.</>}{' '}
            Tocá una guardia para agregar, quitar o mover personal, cambiar el chofer o el horario. Tocá el oficial para cambiarlo.
          </p>
        )}
        {entries && pendientes.length > 0 && (
          <div className="enc-status pending">
            <span>
              <strong>{pendientes.length === 1 ? '1 guardia sin encargado' : `${pendientes.length} guardias sin encargado`}.</strong>
            </span>
            <button className="btn primary" onClick={siguientePendiente}>Asignar encargados</button>
          </div>
        )}
        {api.demo && <p className="muted small">En la demostración los nombres son inventados.</p>}
      </header>

      {error && <p className="msg error no-print">{error}</p>}
      {!entries && !error && <p className="muted no-print">Cargando el calendario…</p>}

      {entries && (
        <div className="sheet-scroll">
          <table className="planilla">
            <colgroup>
              <col className="c-label" />
              {DIAS.flatMap((d) => [<col key={d + 'd'} />, <col key={d + 'n'} />])}
            </colgroup>
            <thead>
              <tr className="p-title">
                <th colSpan={15}>
                  <span>Guardias Cuartel Central · {month ? monthName(month) : ''} {anio}</span>
                  <span className="p-leyenda">
                    <i className="lg d" />Diurna <i className="lg n" />Nocturna <b className="enc">Encargado</b> <b className="ayte">Ayudante</b>{' '}
                    <i className="lg v" />Menos de {MINIMO_COMPONENTES} <b className="hh">21</b> = horario
                  </span>
                </th>
              </tr>
            </thead>
            {weeks.map((w, wi) => {
              const n = filasPersonal(w.days)
              return (
                <tbody key={wi} className="p-week">
                  <tr className="p-head">
                    <th className="p-of" />
                    {w.days.map((d, i) => (
                      <th key={i} colSpan={2} className={d ? (w.wrapped[i] ? 'wrapped' : '') : 'out'}>
                        {d ? `${DIAS[i]} ${dayNumber(d)}` : ''}
                      </th>
                    ))}
                  </tr>
                  <tr className="p-sub">
                    <th className="p-label" />
                    {w.days.flatMap((d, i) =>
                      TYPES.map((t) => {
                        if (!d) return <th key={`${i}${t}`} className={`${t} out`} />
                        const c = componentes(d, t)
                        return (
                          <th key={`${i}${t}`} className={`${t} ${c < MINIMO_COMPONENTES ? 'vac' : ''}`}>
                            <span>{t === 'dia' ? 'Día' : 'Noche'}</span>
                            <span>{c}/{LUGARES_CON_CHOFER}</span>
                          </th>
                        )
                      }),
                    )}
                  </tr>
                  <tr className="r-of">
                    <th scope="row" className="p-label">Of. Semana</th>
                    {w.days.flatMap((d, i) =>
                      TYPES.map((t) => {
                        if (!d) return <td key={`${i}${t}`} className={`${t} out`} />
                        const of = extras.oficiales.get(key(d, t))
                        const abierta = open?.tipo === 'oficial' && open.fecha === d && open.type === t
                        return (
                          <td key={`${i}${t}`} className={`${t} ${of?.manual ? 'manual' : ''} ${abierta ? 'abierta' : ''}`}>
                            <button className="cell-btn" onClick={() => setOpen({ tipo: 'oficial', fecha: d, type: t })}
                              aria-label={`Oficial de semana, ${shiftName(t).toLowerCase()} del ${longDate(d)}: ${of?.nombre ?? 'sin asignar'}. Cambiar`}>
                              {corto(of?.nombre)}
                            </button>
                          </td>
                        )
                      }),
                    )}
                  </tr>
                  {(['chofer', 'enc', 'ayte', ...Array<'pers'>(n).fill('pers')] as Fila[]).map((row, ri) => (
                    <tr key={ri} className={`r-${row}`}>
                      <th scope="row" className="p-label">
                        {row === 'chofer' ? 'Chofer' : row === 'enc' ? 'Enc. Guardia' : row === 'ayte' ? 'Ayte. Guardia' : ri === 3 ? 'Personal' : ''}
                      </th>
                      {w.days.flatMap((d, i) =>
                        TYPES.map((t) => {
                          if (!d) return <td key={`${i}${t}`} className={`${t} out`} />
                          const k = key(d, t)
                          const g = byShift.get(k)
                          const ch = extras.choferes.get(k)
                          const e = row === 'enc' ? g?.enc : row === 'ayte' ? g?.ayte : row === 'pers' ? g?.personal[ri - 3] : undefined
                          const nombre = row === 'chofer' ? ch?.nombre ?? '' : e?.nombre ?? ''
                          const falta = row === 'enc' && g && g.all.length > 0 && !g.enc
                          const abierta = open?.tipo === 'guardia' && key(open.date, open.type) === k
                          return (
                            <td key={`${i}${t}`} className={`${t} ${falta ? 'falta' : ''} ${abierta ? 'abierta' : ''} ${row === 'chofer' && ch?.manual ? 'manual' : ''}`}>
                              <button
                                className="cell-btn"
                                tabIndex={row === 'chofer' ? 0 : -1}
                                aria-label={`${shiftName(t)} del ${longDate(d)}: ver y cambiar el personal`}
                                onClick={() => setOpen({ tipo: 'guardia', date: d, type: t })}
                              >
                                {nombre || (falta ? <span className="no-print">Falta</span> : '')}
                                {e?.horario && <span className="hh">{e.horario}</span>}
                              </button>
                            </td>
                          )
                        }),
                      )}
                    </tr>
                  ))}
                </tbody>
              )
            })}
          </table>
        </div>
      )}

      {open?.tipo === 'guardia' && month && (
        <PanelGuardia
          date={open.date}
          type={open.type}
          month={month}
          g={byShift.get(key(open.date, open.type))}
          chofer={extras.choferes.get(key(open.date, open.type))}
          choferes={listas.choferes}
          personas={personas}
          busy={busy}
          run={run}
          onClose={() => setOpen(null)}
          siguiente={pendientes.some((p) => key(p.date, p.type) !== key(open.date, open.type)) ? siguientePendiente : null}
        />
      )}

      {open?.tipo === 'oficial' && (
        <PanelOficial
          fecha={open.fecha}
          type={open.type}
          actual={extras.oficiales.get(key(open.fecha, open.type))}
          oficiales={listas.oficiales}
          busy={busy}
          run={run}
          onClose={() => setOpen(null)}
        />
      )}

      {toast && <div className="toast error no-print" role="alert" onClick={() => setToast('')}>{toast}</div>}
    </div>
  )
}

function PanelGuardia({
  date, type, month, g, chofer, choferes, personas, busy, run, onClose, siguiente,
}: {
  date: string
  type: ShiftType
  month: string
  g: Guardia | undefined
  chofer: { id: number | null; nombre: string | null; manual: boolean } | undefined
  choferes: ListaItem[]
  personas: Persona[]
  busy: string | null
  run: (id: string, fn: () => Promise<void>, ok?: string) => Promise<void>
  onClose: () => void
  siguiente: (() => void) | null
}) {
  const [agregar, setAgregar] = useState('')
  const [filtro, setFiltro] = useState('')
  const [horarioNuevo, setHorarioNuevo] = useState('')
  const [horarios, setHorarios] = useState<Record<string, string>>({})
  const [mover, setMover] = useState<Record<string, string>>({})
  const gente = g?.all ?? []
  const completa = gente.length >= MAX_POR_GUARDIA
  const yaEstan = new Set(gente.map((p) => p.user_id))
  const term = filtro.trim().toLowerCase()
  const candidatos = personas.filter((p) => !yaEstan.has(p.user_id) && (!term || `${p.nombre} ${p.legajo ?? ''}`.toLowerCase().includes(term)))
  const destinos = monthDays(month).flatMap((d) => TYPES.map((t) => ({ k: key(d, t), d, t }))).filter((x) => !(x.d === date && x.t === type))

  return (
    <div className="sheet-backdrop no-print" onClick={onClose}>
      <section className="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="panel-title" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <header>
          <h2 id="panel-title">{longDate(date)}, {shiftName(type).toLowerCase()}</h2>
          <button className="link" onClick={onClose} autoFocus>Cerrar</button>
        </header>
        <p className="muted small">
          {gente.length + (chofer?.nombre ? 1 : 0)} de {LUGARES_CON_CHOFER} lugares, chofer incluido. Los cambios se ven al instante en el resumen de cada persona.
        </p>

        <CampoChofer date={date} type={type} chofer={chofer} choferes={choferes} busy={busy} run={run} />

        {gente.length === 0 ? (
          <p className="muted">Nadie anotado en esta guardia.</p>
        ) : (
          <ul className="pick-list admin">
            {gente.map((p) => {
              const h = horarios[p.user_id] ?? p.horario ?? ''
              const cambiado = h !== (p.horario ?? '')
              return (
                <li key={p.user_id}>
                  <span className={`pick-name ${p.funcion ?? ''}`}>
                    {p.nombre}
                    {p.origen === 'admin' && <span className="tag">Cargado por admin</span>}
                  </span>
                  <span className="pick-funcs">
                    {(['encargado', 'ayudante'] as Funcion[]).map((f) => {
                      const on = p.funcion === f
                      return (
                        <button key={f} className={`pick ${f}`} aria-pressed={on} disabled={busy !== null}
                          onClick={() => run(`${f}|${p.user_id}`, () => api.setFuncion(date, type, f, on ? null : p.user_id))}>
                          {busy === `${f}|${p.user_id}` ? '…' : FUNCION_NOMBRE[f]}
                        </button>
                      )
                    })}
                  </span>
                  <span className="pick-row">
                    <input className="h-input" value={h} maxLength={20} placeholder="Horario" aria-label={`Horario de ${p.nombre}`}
                      onChange={(e) => setHorarios((x) => ({ ...x, [p.user_id]: e.target.value }))} />
                    {cambiado && (
                      <button className="btn small-btn" disabled={busy !== null}
                        onClick={() => run(`h|${p.user_id}`, () => api.adminSetHorario(p.user_id, date, type, h.trim() || null), 'Horario guardado.')}>
                        Guardar
                      </button>
                    )}
                    <select value={mover[p.user_id] ?? ''} aria-label={`Mover a ${p.nombre} a otra guardia`} disabled={busy !== null}
                      onChange={(e) => setMover((x) => ({ ...x, [p.user_id]: e.target.value }))}>
                      <option value="">Mover a…</option>
                      {destinos.map((x) => <option key={x.k} value={x.k}>{`${DIAS[weekdayIndex(x.d)]} ${dayNumber(x.d)} · ${x.t === 'dia' ? 'Día' : 'Noche'}`}</option>)}
                    </select>
                    {mover[p.user_id] && (
                      <button className="btn small-btn" disabled={busy !== null}
                        onClick={() => {
                          const [d, t] = mover[p.user_id].split('|') as [string, ShiftType]
                          run(`m|${p.user_id}`, () => api.adminMover(p.user_id, { date, type }, { date: d, type: t }), `${p.nombre} pasó al ${longDate(d)}, ${shiftName(t).toLowerCase()}.`)
                          setMover((x) => ({ ...x, [p.user_id]: '' }))
                        }}>
                        Mover
                      </button>
                    )}
                    <button className="btn small-btn danger" disabled={busy !== null}
                      onClick={() => window.confirm(`¿Quitar a ${p.nombre} de esta guardia? En su resumen va a figurar como cancelada.`)
                        && run(`q|${p.user_id}`, () => api.adminQuitar(p.user_id, date, type), `${p.nombre} quedó fuera de la guardia.`)}>
                      Quitar
                    </button>
                  </span>
                </li>
              )
            })}
          </ul>
        )}
        {g && g.all.length > 0 && !g.enc && <p className="msg error">Esta guardia todavía no tiene encargado.</p>}

        <fieldset className="agregar">
          <legend>Agregar a alguien</legend>
          {completa ? (
            <p className="muted small">La guardia está completa.</p>
          ) : (
            <>
              <input type="search" placeholder="Buscar por apellido o legajo" value={filtro} onChange={(e) => setFiltro(e.target.value)} aria-label="Buscar persona" />
              <select value={agregar} onChange={(e) => setAgregar(e.target.value)} aria-label="Persona a agregar" size={Math.min(6, Math.max(2, candidatos.length))}>
                {candidatos.map((p) => <option key={p.user_id} value={p.user_id}>{p.nombre}{p.legajo ? ` · ${p.legajo}` : ''}{p.dependencia ? ` · ${p.dependencia}` : ''}</option>)}
              </select>
              <span className="pick-row">
                <input className="h-input" value={horarioNuevo} maxLength={20} placeholder="Horario (opcional)" aria-label="Horario de la persona a agregar"
                  onChange={(e) => setHorarioNuevo(e.target.value)} />
                <button className="btn primary small-btn" disabled={!agregar || busy !== null}
                  onClick={() => {
                    const p = personas.find((x) => x.user_id === agregar)
                    run('agregar', () => api.adminAgregar(agregar, date, type, horarioNuevo.trim() || null), `${p?.nombre ?? 'La persona'} quedó agregada.`)
                    setAgregar('')
                    setHorarioNuevo('')
                  }}>
                  Agregar
                </button>
              </span>
            </>
          )}
        </fieldset>

        <footer>
          {siguiente ? (
            <button className="btn primary wide" onClick={siguiente}>Siguiente guardia sin encargado</button>
          ) : (
            <button className="btn primary wide" onClick={onClose}>Listo</button>
          )}
        </footer>
      </section>
    </div>
  )
}

/** "GONZALEZ Mariano" -> "GONZALEZ M." para que entre en la columna */
function corto(nombre: string | null | undefined) {
  if (!nombre) return ''
  const [ap, nom] = nombre.trim().split(/\s+/)
  return nom ? `${ap} ${nom[0]}.` : ap
}

function CampoChofer({
  date, type, chofer, choferes, busy, run,
}: {
  date: string
  type: ShiftType
  chofer: { id: number | null; nombre: string | null; manual: boolean } | undefined
  choferes: ListaItem[]
  busy: string | null
  run: (id: string, fn: () => Promise<void>, ok?: string) => Promise<void>
}) {
  const libre = chofer?.manual && chofer.id === null
  const [otro, setOtro] = useState(libre ? chofer?.nombre ?? '' : '')
  const [escribir, setEscribir] = useState(!!libre)
  const valor = escribir ? 'otro' : chofer?.manual && chofer.id !== null ? String(chofer.id) : ''
  return (
    <div className="campo">
      <label htmlFor="chofer-sel">Chofer de esta guardia</label>
      <select
        id="chofer-sel"
        value={valor}
        disabled={busy !== null}
        onChange={(e) => {
          const v = e.target.value
          if (v === 'otro') {
            setEscribir(true)
            return
          }
          setEscribir(false)
          run('chofer', () => api.setChofer(date, type, v ? { id: Number(v) } : null), 'Chofer actualizado.')
        }}
      >
        <option value="">Según la rotación{!chofer?.manual && chofer?.nombre ? ` (${chofer.nombre})` : ''}</option>
        {choferes.map((c) => <option key={c.id} value={c.id}>{c.nombre}{c.suplente ? ' (suplente)' : ''}</option>)}
        <option value="otro">Otro: escribir el nombre…</option>
      </select>
      {escribir && (
        <span className="pick-row">
          <input className="h-input ancho" value={otro} maxLength={40} placeholder="Apellido e inicial" aria-label="Nombre del chofer"
            onChange={(e) => setOtro(e.target.value)} />
          <button className="btn small-btn primary" disabled={busy !== null || otro.trim().length < 2}
            onClick={() => run('chofer', () => api.setChofer(date, type, { nombre: otro.trim() }), 'Chofer actualizado.')}>
            Guardar
          </button>
        </span>
      )}
      {choferes.length === 0 && <span className="muted small">Todavía no está cargada la lista de choferes.</span>}
    </div>
  )
}

function PanelOficial({
  fecha, type, actual, oficiales, busy, run, onClose,
}: {
  fecha: string
  type: ShiftType
  actual: { id: number | null; nombre: string | null; manual: boolean } | undefined
  oficiales: ListaItem[]
  busy: string | null
  run: (id: string, fn: () => Promise<void>, ok?: string) => Promise<void>
  onClose: () => void
}) {
  const [id, setId] = useState(actual?.manual && actual.id !== null ? String(actual.id) : '')
  const [alcance, setAlcance] = useState<AlcanceOficial>('semana')
  return (
    <div className="sheet-backdrop no-print" onClick={onClose}>
      <section className="sheet-panel" role="dialog" aria-modal="true" aria-labelledby="of-title" onClick={(e) => e.stopPropagation()}
        onKeyDown={(e) => e.key === 'Escape' && onClose()}>
        <header>
          <h2 id="of-title">Oficial de semana</h2>
          <button className="link" onClick={onClose} autoFocus>Cerrar</button>
        </header>
        <p className="muted">
          {longDate(fecha)}, {shiftName(type).toLowerCase()}: <strong>{actual?.nombre ?? 'sin asignar'}</strong>{actual?.manual ? ' (cambiado a mano)' : ' (según la rotación)'}.
        </p>
        {oficiales.length === 0 ? (
          <p className="msg error">Todavía no está cargada la lista de oficiales de semana.</p>
        ) : (
          <>
            <label className="campo">
              Poner a
              <select value={id} onChange={(e) => setId(e.target.value)}>
                <option value="">El que corresponde por rotación</option>
                {oficiales.map((o) => <option key={o.id} value={o.id}>{o.nombre}</option>)}
              </select>
            </label>
            <fieldset className="agregar">
              <legend>¿Qué se cambia?</legend>
              <label className="check-line"><input type="radio" name="alcance" checked={alcance === 'guardia'} onChange={() => setAlcance('guardia')} /> Solo esta guardia ({shiftName(type).toLowerCase()})</label>
              <label className="check-line"><input type="radio" name="alcance" checked={alcance === 'dia'} onChange={() => setAlcance('dia')} /> El día entero (diurna y nocturna)</label>
              <label className="check-line"><input type="radio" name="alcance" checked={alcance === 'semana'} onChange={() => setAlcance('semana')} /> Toda su semana (del domingo a la noche al domingo siguiente de día)</label>
              <p className="muted small">Las semanas siguientes mantienen el orden de siempre.</p>
            </fieldset>
            <footer>
              <button className="btn primary wide" disabled={busy !== null}
                onClick={() => run('oficial', () => api.setOficial(fecha, type, id ? Number(id) : null, alcance), 'Oficial de semana actualizado.').then(onClose)}>
                Guardar
              </button>
            </footer>
          </>
        )}
      </section>
    </div>
  )
}
