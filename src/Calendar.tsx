import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from './lib/api'
import type { AlcanceOficial, CalEntry, Extras, Funcion, ListaItem, Persona, ShiftType } from './lib/types'
import { dayNumber, key, longDate, monthDays, monthName, shiftName, weekdayIndex } from './lib/dates'
import { LUGARES_CON_CHOFER, MAX_POR_GUARDIA } from './config'

// Filas fijas de cada semana, igual que la planilla de Excel.
// Of. de Semana y Chofer salen de la rotación (o del cambio a mano); encargado, ayudante y personal,
// de los anotados. La columna chica al lado de cada nombre muestra el horario de ingreso o salida.
type Kind = 'of' | 'enc' | 'ayte' | 'chofer' | 'pers'
const ROLES: { label: string; cls: string; kind: Kind }[] = [
  { label: 'Of. De Semana', cls: 'r-of', kind: 'of' },
  { label: 'Enc. Guardia', cls: 'r-enc', kind: 'enc' },
  { label: 'Ayte. Guardia', cls: 'r-ayte', kind: 'ayte' },
  { label: 'Chofer', cls: 'r-chofer', kind: 'chofer' },
]
// Filas de "Personal de Guardia" por semana: 9 fijas (crecen solo si una guardia tiene más)
const FILAS_PERSONAL = 9
const DIAS = ['Domingo', 'Lunes', 'Martes', 'Miércoles', 'Jueves', 'Viernes', 'Sábado']
const TYPES: ShiftType[] = ['dia', 'noche']
const FUNCION_NOMBRE: Record<Funcion, string> = { encargado: 'Encargado', ayudante: 'Ayudante' }

interface Guardia {
  all: CalEntry[]
  enc?: CalEntry
  ayte?: CalEntry
  personal: CalEntry[]
}

const shiftMonth = (m: string, delta: number) => {
  const [y, mo] = m.split('-').map(Number)
  const d = new Date(y, mo - 1 + delta, 1)
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, '0')}-01`
}

export default function Calendar({ onBack }: { onBack: () => void }) {
  const [month, setMonth] = useState<string | null>(null)
  const [entries, setEntries] = useState<CalEntry[] | null>(null)
  const [error, setError] = useState('')
  const [open, setOpen] = useState<{ date: string; type: ShiftType } | null>(null)
  const [openOf, setOpenOf] = useState<{ fecha: string; type: ShiftType } | null>(null)
  const [extras, setExtras] = useState<Extras>({ choferes: new Map(), oficiales: new Map() })
  const [listas, setListas] = useState<{ choferes: ListaItem[]; oficiales: ListaItem[] }>({ choferes: [], oficiales: [] })
  const [personas, setPersonas] = useState<Persona[]>([])
  const [busy, setBusy] = useState<string | null>(null)
  const [toast, setToast] = useState('')

  // silencioso: recarga sin borrar la planilla de la pantalla (después de un cambio)
  const load = useCallback(async (m: string, silencioso = false) => {
    if (!silencioso) setEntries(null)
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
    if (month) load(month)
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

  // Semanas de domingo a sábado
  const weeks = useMemo(() => {
    if (!month) return []
    const days = monthDays(month)
    const cells: (string | null)[] = [...Array(weekdayIndex(days[0])).fill(null), ...days]
    while (cells.length % 7) cells.push(null)
    return Array.from({ length: cells.length / 7 }, (_, i) => cells.slice(i * 7, i * 7 + 7))
  }, [month])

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
    const slots = monthDays(month).length * 2
    const ocupados = entries.length
    const personas = new Set(entries.map((e) => e.user_id)).size
    const sinCubrir = monthDays(month).flatMap((d) => TYPES.map((t) => byShift.get(key(d, t))?.all.length ?? 0)).filter((n) => n === 0).length
    return { ocupados, personas, libres: slots * MAX_POR_GUARDIA - ocupados, sinCubrir }
  }, [month, entries, byShift])

  const filasPersonal = (week: (string | null)[]) =>
    Math.max(FILAS_PERSONAL, ...week.flatMap((d) => (d ? TYPES.map((t) => byShift.get(key(d, t))?.personal.length ?? 0) : [0])))

  const totalFilas = 3 + weeks.reduce((n, w) => n + 1 + ROLES.length + filasPersonal(w), 0)
  // Alto de fila para que todo entre en una hoja A4 apaisada (≈196 mm útiles)
  const rowMm = Math.min(5, 196 / Math.max(totalFilas, 1))

  async function run(id: string, fn: () => Promise<void>, ok?: string) {
    setBusy(id)
    try {
      await fn()
      if (month) await load(month, true)
      if (ok) setToast(ok)
    } catch (e) {
      setToast((e as Error).message)
      if (month) load(month, true)
    } finally {
      setBusy(null)
    }
  }

  function siguientePendiente() {
    const actual = open ? key(open.date, open.type) : ''
    const next = pendientes.find((p) => key(p.date, p.type) > actual) ?? pendientes[0]
    setOpen(next ?? null)
  }

  const mes = month ? monthName(month).toUpperCase() : ''
  const anio = month?.slice(0, 4) ?? ''
  const g = open ? byShift.get(key(open.date, open.type)) : undefined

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
            {stats.ocupados} lugares ocupados por {stats.personas} personas. Quedan {stats.libres} libres
            {stats.sinCubrir > 0 && <>, y <strong className="warn">{stats.sinCubrir === 1 ? '1 guardia sin nadie' : `${stats.sinCubrir} guardias sin nadie`}</strong></>}.
            Solo aparecen las guardias confirmadas.
          </p>
        )}
        {entries && (
          <div className={`enc-status ${pendientes.length ? 'pending' : 'ok'}`}>
            {pendientes.length ? (
              <>
                <span>
                  <strong>{pendientes.length === 1 ? '1 guardia sin encargado' : `${pendientes.length} guardias sin encargado`}.</strong>{' '}
                  Tocá cualquier guardia de la planilla para elegir encargado y ayudante, agregar, quitar o mover personal, cambiar el chofer o el horario. Tocá el oficial para cambiarlo.
                </span>
                <button className="btn primary" onClick={siguientePendiente}>Asignar encargados</button>
              </>
            ) : (
              <span>Todas las guardias con personal tienen encargado. Tocá una guardia para hacer cambios, o el oficial para cambiarlo.</span>
            )}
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
              {DIAS.flatMap((d) => [
                <col key={d + 'a'} className="c-name" />, <col key={d + 'b'} className="c-side" />,
                <col key={d + 'c'} className="c-name" />, <col key={d + 'd'} className="c-side" />,
              ])}
            </colgroup>
            <thead>
              <tr className="p-title">
                <th className="blank" />
                <th colSpan={28}>PLANILLA DE GUARDIA CORRESPONDIENTE AL MES DE {mes} {anio}</th>
              </tr>
              <tr className="p-days">
                <th className="blank" />
                {DIAS.map((d) => <th key={d} colSpan={4}>{d.toUpperCase()}</th>)}
              </tr>
              <tr className="p-shifts">
                <th className="blank" />
                {DIAS.flatMap((d) => [<th key={d + 'd'} colSpan={2}>DIA</th>, <th key={d + 'n'} colSpan={2}>NOCHE</th>])}
              </tr>
            </thead>
            {weeks.map((week, wi) => {
              const n = filasPersonal(week)
              const rows = [...ROLES.map((r) => ({ ...r, idx: -1 })), ...Array.from({ length: n }, (_, idx) => ({ label: 'Personal de Guardia', cls: 'r-pers', kind: 'pers' as Kind, idx }))]
              return (
                <tbody key={wi}>
                  <tr className="p-num">
                    <td className="blank" />
                    {week.map((d, i) => d
                      ? <td key={i} colSpan={4}>{dayNumber(d)}</td>
                      : <td key={i} colSpan={4} className="out" />)}
                  </tr>
                  {rows.map((row, ri) => (
                    <tr key={ri} className={row.cls}>
                      <th scope="row" className="p-label">{row.label}</th>
                      {week.flatMap((d, i) =>
                        TYPES.flatMap((t) => {
                          if (!d)
                            return [<td key={`${i}${t}n`} className="p-name out" />, <td key={`${i}${t}s`} className="p-side out" />]
                          const k = key(d, t)
                          const gs = byShift.get(k)
                          const persona =
                            row.kind === 'enc' ? gs?.enc
                            : row.kind === 'ayte' ? gs?.ayte
                            : row.kind === 'pers' ? gs?.personal[row.idx]
                            : undefined
                          const asignado = row.kind === 'of' ? extras.oficiales.get(k) : row.kind === 'chofer' ? extras.choferes.get(k) : undefined
                          const name = row.kind === 'of' ? corto(asignado?.nombre) : row.kind === 'chofer' ? asignado?.nombre ?? '' : persona?.nombre
                          const falta = row.kind === 'enc' && gs && gs.all.length > 0 && !gs.enc
                          const abierta = row.kind === 'of'
                            ? openOf && key(openOf.fecha, openOf.type) === k
                            : open && key(open.date, open.type) === k
                          return [
                            <td key={`${i}${t}n`} className={`p-name ${falta ? 'falta' : ''} ${abierta ? 'abierta' : ''} ${asignado?.manual ? 'manual' : ''} ${row.kind === 'pers' && !name ? 'libre' : ''}`}>
                              <button
                                className="cell-btn"
                                tabIndex={row.kind === 'enc' || row.kind === 'of' ? 0 : -1}
                                aria-label={row.kind === 'of'
                                  ? `Oficial de semana, ${shiftName(t).toLowerCase()} del ${longDate(d)}: ${asignado?.nombre ?? 'sin asignar'}. Cambiar`
                                  : `${shiftName(t)} del ${longDate(d)}: ver y cambiar el personal`}
                                onClick={() => (row.kind === 'of' ? setOpenOf({ fecha: d, type: t }) : setOpen({ date: d, type: t }))}
                              >
                                {name || (falta ? <span className="no-print">Falta</span> : '')}
                              </button>
                            </td>,
                            <td key={`${i}${t}s`} className={`p-side ${persona?.horario ? 'hh' : ''}`} title={persona?.horario ? `Horario: ${persona.horario}` : undefined}>
                              {persona?.horario ?? ''}
                            </td>,
                          ]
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

      {open && month && (
        <PanelGuardia
          date={open.date}
          type={open.type}
          month={month}
          g={g}
          chofer={extras.choferes.get(key(open.date, open.type))}
          choferes={listas.choferes}
          personas={personas}
          busy={busy}
          run={run}
          onClose={() => setOpen(null)}
          siguiente={pendientes.some((p) => key(p.date, p.type) !== key(open.date, open.type)) ? siguientePendiente : null}
        />
      )}

      {openOf && (
        <PanelOficial
          fecha={openOf.fecha}
          type={openOf.type}
          actual={extras.oficiales.get(key(openOf.fecha, openOf.type))}
          oficiales={listas.oficiales}
          busy={busy}
          run={run}
          onClose={() => setOpenOf(null)}
        />
      )}

      {toast && <div className="toast error no-print" role="alert" onClick={() => setToast('')}>{toast}</div>}
    </div>
  )
}

const DIAS_CORTOS = ['Dom', 'Lun', 'Mar', 'Mié', 'Jue', 'Vie', 'Sáb']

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
  const [modo, setModo] = useState<'buscar' | 'mano'>('buscar')
  const [manual, setManual] = useState('')
  const [horarios, setHorarios] = useState<Record<string, string>>({})
  const [mover, setMover] = useState<Record<string, string>>({})
  const gente = g?.all ?? []
  const completa = gente.length >= MAX_POR_GUARDIA
  const yaEstan = new Set(gente.map((p) => p.user_id))
  const term = filtro.trim().toLowerCase()
  const sinAcento = (x: string) => x.normalize('NFD').replace(/[\u0300-\u036f]/g, '').toLowerCase()
  // Con números busca por legajo (sin el 147/: "320" encuentra 147/320); con letras, por apellido
  const numero = term.replace(/^147\//, '')
  const esLegajo = /^\d+$/.test(numero)
  const candidatos = personas.filter((p) => !yaEstan.has(p.user_id) && term !== '' &&
    (esLegajo ? (p.legajo ?? '').replace(/^147\//, '').replace(/^0+/, '').startsWith(numero.replace(/^0+/, '') || '0') : sinAcento(p.nombre).includes(sinAcento(term))))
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
                    {p.manual ? <span className="tag">Escrito a mano</span> : p.origen === 'admin' && <span className="tag">Cargado por admin</span>}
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
                      {destinos.map((x) => <option key={x.k} value={x.k}>{`${DIAS_CORTOS[weekdayIndex(x.d)]} ${dayNumber(x.d)} · ${x.t === 'dia' ? 'Día' : 'Noche'}`}</option>)}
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
                      onClick={() => window.confirm(p.manual
                        ? `¿Quitar a ${p.nombre} de esta guardia? Se borra de la planilla.`
                        : `¿Quitar a ${p.nombre} de esta guardia? En su resumen va a figurar como cancelada.`)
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
              <div className="ag-tabs" role="tablist">
                <button role="tab" aria-selected={modo === 'buscar'} className={modo === 'buscar' ? 'on' : ''} onClick={() => setModo('buscar')}>Buscar en la plataforma</button>
                <button role="tab" aria-selected={modo === 'mano'} className={modo === 'mano' ? 'on' : ''} onClick={() => setModo('mano')}>Escribir a mano</button>
              </div>
              {modo === 'buscar' ? (
                <>
                  <input type="search" placeholder="Apellido o número de legajo (ej. Gómez o 320)" value={filtro} onChange={(e) => setFiltro(e.target.value)} aria-label="Buscar persona por apellido o legajo" autoFocus />
                  {term ? (
                    candidatos.length === 0 ? (
                      <p className="muted small">No hay nadie registrado con "{filtro}". Podés escribirlo a mano.</p>
                    ) : (
                      <ul className="ag-res" role="listbox" aria-label="Resultados">
                        {candidatos.slice(0, 6).map((p) => (
                          <li key={p.user_id}>
                            <button role="option" aria-selected={agregar === p.user_id} className={agregar === p.user_id ? 'sel' : ''} onClick={() => setAgregar(p.user_id)}>
                              <strong>{p.nombre}</strong>
                              <span>{p.legajo ?? 'sin legajo'}{p.dependencia ? ` · ${p.dependencia}` : ''}</span>
                            </button>
                          </li>
                        ))}
                        {candidatos.length > 6 && <li className="muted small">y {candidatos.length - 6} más: escribí algo más para achicar la búsqueda.</li>}
                      </ul>
                    )
                  ) : (
                    <p className="muted small">Busca entre todas las cuentas activas de la plataforma.</p>
                  )}
                </>
              ) : (
                <>
                  <input value={manual} maxLength={40} placeholder="Apellido e inicial (ej. Pérez J.)" aria-label="Nombre de la persona" onChange={(e) => setManual(e.target.value)} autoFocus />
                  <p className="muted small">Para alguien que no tiene cuenta. Ocupa un lugar y aparece en la planilla como cualquier otro.</p>
                </>
              )}
              <span className="pick-row">
                <input className="h-input" value={horarioNuevo} maxLength={20} placeholder="Horario (opcional)" aria-label="Horario de la persona a agregar"
                  onChange={(e) => setHorarioNuevo(e.target.value)} />
                <button className="btn primary small-btn" disabled={(modo === 'buscar' ? !agregar : manual.trim().length < 2) || busy !== null}
                  onClick={() => {
                    if (modo === 'buscar') {
                      const p = personas.find((x) => x.user_id === agregar)
                      run('agregar', () => api.adminAgregar(agregar, date, type, horarioNuevo.trim() || null), `${p?.nombre ?? 'La persona'} quedó agregada.`)
                      setAgregar('')
                    } else {
                      const n = manual.trim()
                      run('agregar', () => api.adminAgregarManual(n, date, type, horarioNuevo.trim() || null), `${n} quedó agregado a mano.`)
                      setManual('')
                    }
                    setFiltro('')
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
