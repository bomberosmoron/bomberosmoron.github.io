import { useCallback, useEffect, useMemo, useState } from 'react'
import { api } from './lib/api'
import type { DiaOficial, Funcion, GuardiasEstado, Mine, ShiftType } from './lib/types'
import {
  dayNumber, key, longDate, mmss, monthDays, monthName, shiftName, weekday, weekdayIndex,
} from './lib/dates'
import { HORARIO, MAX_POR_GUARDIA, MINIMO_COMPONENTES, MINUTOS_RETENCION, NOMBRE_CUARTEL } from './config'

type View = 'elegir' | 'revisar'

const TYPES: ShiftType[] = ['dia', 'noche']
const byDate = (a: Mine, b: Mine) => (a.shift_date + a.shift_type).localeCompare(b.shift_date + b.shift_type)

export default function Roster({ links }: { email: string; links: { label: string; onClick: () => void }[] }) {
  const [estado, setEstado] = useState<GuardiasEstado | null>(null)
  const [counts, setCounts] = useState<Map<string, number>>(new Map())
  const [mine, setMine] = useState<Mine[]>([])
  const [diasOf, setDiasOf] = useState<DiaOficial[]>([])
  const [view, setView] = useState<View>('elegir')
  const [horarios, setHorarios] = useState<Record<string, string>>({})
  const [busy, setBusy] = useState<string | null>(null)
  const [toast, setToast] = useState<{ text: string; kind: 'error' | 'info' } | null>(null)
  const [vencido, setVencido] = useState(false)
  const [now, setNow] = useState(Date.now())
  const [loadError, setLoadError] = useState('')

  const say = (text: string, kind: 'error' | 'info' = 'error') => setToast({ text, kind })
  const month = estado?.mes ?? null

  const reload = useCallback(async (m: string) => {
    await api.cleanup()
    const [c, me, est, sem] = await Promise.all([
      api.loadCounts(m), api.loadMine(m), api.guardiasEstado(), api.misDiasOficial().catch(() => []),
    ])
    setCounts(new Map(c.map((x) => [key(x.shift_date, x.shift_type), x.taken])))
    setMine(me)
    setEstado(est)
    setDiasOf(sem)
  }, [])

  // Carga inicial, tiempo real y refresco al volver a la pestaña
  useEffect(() => {
    let alive = true
    let m = ''
    api
      .guardiasEstado()
      .then(async (est) => {
        m = est.mes
        if (!alive) return
        await reload(est.mes)
      })
      .catch((e) => setLoadError((e as Error).message))

    const off = api.subscribeCounts((c) =>
      setCounts((prev) => new Map(prev).set(key(c.shift_date, c.shift_type), c.taken)),
    )
    const onFocus = () => m && document.visibilityState === 'visible' && reload(m).catch(() => {})
    document.addEventListener('visibilitychange', onFocus)
    const poll = setInterval(onFocus, 30_000)
    return () => {
      alive = false
      off()
      document.removeEventListener('visibilitychange', onFocus)
      clearInterval(poll)
    }
  }, [reload])

  useEffect(() => {
    const t = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(t)
  }, [])

  useEffect(() => {
    if (!toast) return
    const t = setTimeout(() => setToast(null), 4200)
    return () => clearTimeout(t)
  }, [toast])

  const held = useMemo(() => mine.filter((m) => m.status === 'held').sort(byDate), [mine])
  const asignadas = useMemo(() => mine.filter((m) => m.status === 'confirmed' && m.origen === 'admin'), [mine])
  const yaConfirmo = mine.some((m) => m.status === 'confirmed' && m.origen !== 'admin')
  const resumen = useMemo(() => mine.filter((m) => m.status !== 'held').sort(byDate), [mine])
  const heldUntil = held.length ? Math.min(...held.map((h) => Date.parse(h.held_until!))) : null
  const remaining = heldUntil ? heldUntil - now : null

  // Se venció la retención: se liberan los lugares y se avisa con una ventana
  useEffect(() => {
    if (remaining !== null && remaining <= 0 && month) {
      setMine((p) => p.filter((m) => m.status !== 'held'))
      setView('elegir')
      setVencido(true)
      reload(month).catch(() => {})
    }
  }, [remaining, month, reload])

  async function toggle(date: string, type: ShiftType) {
    const k = key(date, type)
    if (busy) return
    const isMine = held.some((h) => key(h.shift_date, h.shift_type) === k)
    setBusy(k)
    try {
      if (isMine) {
        await api.release(date, type)
        setMine((p) => p.filter((m) => !(m.status === 'held' && key(m.shift_date, m.shift_type) === k)))
        setCounts((p) => new Map(p).set(k, Math.max(0, (p.get(k) ?? 1) - 1)))
      } else {
        const until = await api.hold(date, type)
        setMine((p) => [
          ...p.map((m) => (m.status === 'held' ? { ...m, held_until: until } : m)),
          { shift_date: date, shift_type: type, status: 'held', held_until: until, origen: 'usuario' },
        ])
        setCounts((p) => new Map(p).set(k, (p.get(k) ?? 0) + 1))
      }
    } catch (e) {
      say((e as Error).message)
      if (month) reload(month).catch(() => {})
    } finally {
      setBusy(null)
    }
  }

  async function confirm() {
    setBusy('confirmar')
    try {
      const enviar = Object.fromEntries(
        held.map((h) => [key(h.shift_date, h.shift_type), (horarios[key(h.shift_date, h.shift_type)] ?? '').trim()]).filter(([, v]) => v),
      )
      await api.confirm(enviar)
      if (month) await reload(month)
      setView('elegir')
    } catch (e) {
      say((e as Error).message)
      if (month) reload(month).catch(() => {})
      setView('elegir')
    } finally {
      setBusy(null)
    }
  }

  async function abrirCerrar(abierta: boolean) {
    setBusy('apertura')
    try {
      await api.setAbierta(abierta)
      setEstado((e) => (e ? { ...e, abierta } : e))
      say(abierta ? 'La anotación quedó abierta.' : 'La anotación quedó cerrada.', 'info')
    } catch (e) {
      say((e as Error).message)
    } finally {
      setBusy(null)
    }
  }

  if (loadError)
    return (
      <main className="center">
        <p className="msg error">No se pudieron cargar las guardias: {loadError}</p>
        <button className="btn" onClick={() => location.reload()}>Volver a intentar</button>
      </main>
    )
  if (!estado || !month) return <div className="boot" aria-busy="true" />

  const mes = monthName(month)
  const days = monthDays(month)
  const pantalla: 'elegir' | 'revisar' | 'resumen' | 'cerrada' =
    yaConfirmo ? 'resumen'
    : view === 'revisar' && held.length ? 'revisar'
    : estado.abierta || held.length ? 'elegir'
    : resumen.length ? 'resumen'
    : 'cerrada'

  return (
    <div className="shell">
      <header className="top">
        <div className="top-title">
          <h1>
            Guardias de <span className="month">{mes}</span>
          </h1>
          <p className="muted small">{NOMBRE_CUARTEL}</p>
        </div>
        <nav className="top-links">
          {links.map((l) => (
            <button key={l.label} className="link small" onClick={l.onClick}>{l.label}</button>
          ))}
          <button className="link small" onClick={() => api.signOut()}>Salir</button>
        </nav>
      </header>

      {estado.puede_abrir && (
        <div className={`apertura ${estado.abierta ? 'on' : 'off'}`}>
          <span>
            La anotación de {mes} está <strong>{estado.abierta ? 'abierta' : 'cerrada'}</strong>.
          </span>
          <button className="btn small-btn" disabled={busy === 'apertura'} onClick={() => abrirCerrar(!estado.abierta)}>
            {busy === 'apertura' ? '…' : estado.abierta ? 'Cerrar anotación' : 'Abrir anotación'}
          </button>
        </div>
      )}

      {diasOf.length > 0 && (
        <div className="msg info oficial">
          <strong>Sos oficial de semana</strong>
          {semanasDeOficial(diasOf).map((s) => (
            <span key={s.inicio}>Semana {s.num}: {s.texto}</span>
          ))}
        </div>
      )}

      {pantalla === 'cerrada' && (
        <section className="review">
          <h2>La anotación está cerrada</h2>
          <p className="muted">
            Todavía no se pueden elegir las guardias de {mes}. Cuando la jefatura abra la anotación, vas a poder anotarte desde acá.
          </p>
        </section>
      )}

      {pantalla === 'elegir' && (
        <>
          <section className="status" aria-live="polite">
            <div className="tally">
              <span className="big">{held.length}</span>
              <span className="muted">{held.length === 1 ? 'guardia elegida' : 'guardias elegidas'}</span>
            </div>
            {remaining !== null ? (
              <div className={`clock ${remaining < 120_000 ? 'hurry' : ''}`}>
                <span className="big">{mmss(remaining)}</span>
                <span className="muted">para confirmar</span>
              </div>
            ) : (
              <p className="muted small hint">
                Al elegir la primera guardia tenés {MINUTOS_RETENCION} minutos para confirmar. Mientras tanto, tus lugares quedan
                reservados.
              </p>
            )}
          </section>
          <p className="muted small leyenda">
            <span className="vacia-muestra" aria-hidden="true" /> Las guardias con borde naranja tienen menos de {MINIMO_COMPONENTES} integrantes:
            anotate en esas si podés.
          </p>

          <ol className="days">
            {days.map((d) => {
              const wd = weekdayIndex(d)
              return (
                <li key={d} className={`day ${wd === 0 || wd === 6 ? 'weekend' : ''} ${wd === 0 ? 'monday' : ''}`}>
                  <div className="date">
                    <span className="num">{dayNumber(d)}</span>
                    <span className="wd">{weekday(d)}</span>
                  </div>
                  {TYPES.map((t) => {
                    const k = key(d, t)
                    const taken = counts.get(k) ?? 0
                    const isMine = held.some((h) => key(h.shift_date, h.shift_type) === k)
                    const asignada = asignadas.some((h) => key(h.shift_date, h.shift_type) === k)
                    const isFull = taken >= MAX_POR_GUARDIA && !isMine
                    const vacia = !isFull && taken + 1 < MINIMO_COMPONENTES // +1: el chofer
                    const libres = MAX_POR_GUARDIA - taken
                    return (
                      <button
                        key={t}
                        className={`slot ${t} ${isMine || asignada ? 'mine' : ''} ${isFull && !asignada ? 'full' : ''} ${vacia && !isMine ? 'vacia' : ''}`}
                        aria-pressed={isMine}
                        aria-label={`${shiftName(t)} del ${longDate(d)}: ${
                          asignada ? 'asignada por la jefatura' : isMine ? 'elegida por vos' : isFull ? 'completa' : `${libres} lugares libres`
                        }${vacia ? ', le falta gente' : ''}`}
                        disabled={isFull || asignada || busy === k || !estado.abierta}
                        onClick={() => toggle(d, t)}
                      >
                        <span className="slot-name">
                          <ShiftIcon type={t} />
                          {shiftName(t)}
                          {HORARIO[t] && <span className="hours">{HORARIO[t]}</span>}
                        </span>
                        <Bomberitos taken={taken} mine={isMine || asignada} />
                        <span className="slot-state">
                          {busy === k ? '…' : asignada ? 'Asignada' : isMine ? 'Elegida' : isFull ? 'Completa' : libres === 1 ? 'Queda 1' : `${libres} libres`}
                        </span>
                      </button>
                    )
                  })}
                </li>
              )
            })}
          </ol>

          <footer className="dock">
            <button className="btn primary wide" disabled={!held.length} onClick={() => setView('revisar')}>
              {held.length ? `Revisar ${held.length === 1 ? 'mi guardia' : `mis ${held.length} guardias`}` : 'Elegí al menos una guardia'}
            </button>
          </footer>
        </>
      )}

      {pantalla === 'revisar' && (
        <section className="review">
          <h2>Revisá tus guardias</h2>
          <p className="muted">
            Si entrás más tarde o te vas antes, anotá el horario al lado de la guardia (alcanza con los números). Al confirmar se
            guardan y <strong>después no se pueden cambiar</strong>: cualquier cambio lo hace la jefatura.
          </p>
          {remaining !== null && (
            <p className={`clock-inline ${remaining < 120_000 ? 'hurry' : ''}`}>Quedan {mmss(remaining)} para confirmar</p>
          )}
          <ul className="shift-list">
            {held.map((s) => {
              const k = key(s.shift_date, s.shift_type)
              return (
                <li key={k} className={`${s.shift_type} con-horario`}>
                  <ShiftIcon type={s.shift_type} />
                  <span className="when">
                    {longDate(s.shift_date)}
                    <span className="what">{shiftName(s.shift_type)}</span>
                  </span>
                  <label className="horario">
                    <span>Horario</span>
                    <input
                      inputMode="decimal"
                      maxLength={20}
                      placeholder="Ej. 22"
                      value={horarios[k] ?? ''}
                      onChange={(e) => setHorarios((h) => ({ ...h, [k]: e.target.value }))}
                      aria-label={`Horario de ingreso o salida, ${shiftName(s.shift_type).toLowerCase()} del ${longDate(s.shift_date)} (opcional)`}
                    />
                  </label>
                </li>
              )
            })}
          </ul>
          <div className="actions">
            <button className="btn primary wide" disabled={busy === 'confirmar'} onClick={confirm}>
              {busy === 'confirmar' ? 'Confirmando…' : 'Confirmar guardias'}
            </button>
            <button className="btn wide" onClick={() => setView('elegir')}>Seguir eligiendo</button>
          </div>
        </section>
      )}

      {pantalla === 'resumen' && <Resumen mes={mes} items={resumen} />}

      {vencido && (
        <div className="sheet-backdrop centro" onClick={() => setVencido(false)}>
          <section className="aviso" role="alertdialog" aria-modal="true" aria-labelledby="vencido-t" onClick={(e) => e.stopPropagation()}>
            <h2 id="vencido-t">Pasaron los {MINUTOS_RETENCION} minutos</h2>
            <p>Pasaron los {MINUTOS_RETENCION} minutos, tus guardias no fueron guardadas. Volvé a anotarte.</p>
            <button className="btn primary wide" autoFocus onClick={() => setVencido(false)}>Entendido</button>
          </section>
        </div>
      )}

      {toast && (
        <div className={`toast ${toast.kind}`} role="alert" onClick={() => setToast(null)}>
          {toast.text}
        </div>
      )}
    </div>
  )
}

/** Agrupa mis guardias de oficial por semana: "del domingo 27 de diciembre a la noche al domingo 3 de enero de día" */
function semanasDeOficial(dias: DiaOficial[]) {
  const fecha = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString('es-AR', { weekday: 'long', day: 'numeric', month: 'long' })
  const franja = (t: ShiftType) => (t === 'noche' ? 'a la noche' : 'de día')
  const grupos = new Map<string, DiaOficial[]>()
  for (const d of dias) grupos.set(d.semana_inicio, [...(grupos.get(d.semana_inicio) ?? []), d])
  return [...grupos.entries()].map(([inicio, gs]) => {
    const orden = [...gs].sort((a, b) => key(a.fecha, a.shift_type).localeCompare(key(b.fecha, b.shift_type)))
    const a = orden[0]
    const b = orden[orden.length - 1]
    const texto = orden.length === 1
      ? `${fecha(a.fecha)}, ${a.shift_type === 'noche' ? 'nocturna' : 'diurna'}`
      : `del ${fecha(a.fecha)} ${franja(a.shift_type)} al ${fecha(b.fecha)} ${franja(b.shift_type)}`
    return { inicio, num: gs[0].semana_num, texto }
  })
}

/** Un bomberito por lugar: libres en gris, ocupados en color y el tuyo marcado */
function Bomberitos({ taken, mine }: { taken: number; mine: boolean }) {
  const others = taken - (mine ? 1 : 0)
  return (
    <span className="bomberitos" aria-hidden="true">
      {Array.from({ length: MAX_POR_GUARDIA }, (_, i) => (
        <svg key={i} viewBox="0 0 16 20" className={i < others ? 'taken' : mine && i === others ? 'you' : ''}>
          <path d="M3.2 7.4C3.2 4 5.3 1.6 8 1.6s4.8 2.4 4.8 5.8Z" />
          <rect x="1.4" y="6.9" width="13.2" height="1.9" rx="0.95" />
          <circle cx="8" cy="11.2" r="2.5" />
          <path d="M2.6 19.6c0-3.3 2.4-5.2 5.4-5.2s5.4 1.9 5.4 5.2Z" />
        </svg>
      ))}
    </span>
  )
}

const FUNCION_NOMBRE: Record<Funcion, string> = { encargado: 'Encargado', ayudante: 'Ayudante' }

/** Resumen de quien ya confirmó: guardias vigentes, las que cargó la jefatura y las canceladas */
function Resumen({ mes, items }: { mes: string; items: Mine[] }) {
  const vigentes = items.filter((i) => i.status === 'confirmed')
  const dias = vigentes.filter((i) => i.shift_type === 'dia').length
  const noches = vigentes.length - dias
  const enc = vigentes.filter((i) => i.funcion === 'encargado').length
  const ayte = vigentes.filter((i) => i.funcion === 'ayudante').length
  const cambios = items.some((i) => i.origen === 'admin' || i.status === 'cancelled')
  const partes = [
    dias ? `${dias} ${dias === 1 ? 'diurna' : 'diurnas'}` : '',
    noches ? `${noches} ${noches === 1 ? 'nocturna' : 'nocturnas'}` : '',
  ].filter(Boolean)
  const funciones = [
    enc ? `encargado en ${enc === 1 ? '1 guardia' : `${enc} guardias`}` : '',
    ayte ? `ayudante en ${ayte === 1 ? '1 guardia' : `${ayte} guardias`}` : '',
  ].filter(Boolean)

  return (
    <section className="review done">
      <div className="summary-head">
        <span className="big">{vigentes.length}</span>
        <div>
          <h2>{vigentes.length === 1 ? 'guardia' : 'guardias'} en {mes}</h2>
          <p className="muted">{partes.length ? `${partes.join(' y ')}. Están confirmadas y guardadas.` : 'No tenés guardias vigentes.'}</p>
        </div>
      </div>
      {funciones.length > 0 && <p className="msg info">La jefatura te asignó como {funciones.join(' y ')}.</p>}
      {cambios && (
        <p className="muted small">
          <span className="leyenda-admin">Resaltadas</span>: las cargó la jefatura. <s>Tachadas</s>: la jefatura las canceló.
        </p>
      )}
      <ul className="shift-list">
        {items.map((s, i) => {
          const cancelada = s.status === 'cancelled'
          const admin = !cancelada && s.origen === 'admin'
          return (
            <li key={`${key(s.shift_date, s.shift_type)}-${i}`} className={`${s.shift_type} ${cancelada ? 'cancelada' : ''} ${admin ? 'por-admin' : ''}`}>
              <ShiftIcon type={s.shift_type} />
              <span className="when">
                {longDate(s.shift_date)}
                {s.horario && !cancelada && <span className="h-badge">Horario: {s.horario}</span>}
              </span>
              <span className="what">
                {cancelada && <span className="estado-badge cancelada">Cancelado</span>}
                {admin && <span className="estado-badge admin">Asignada por la jefatura</span>}
                {!cancelada && s.funcion && <span className={`role-badge ${s.funcion}`}>{FUNCION_NOMBRE[s.funcion]}</span>}
                {shiftName(s.shift_type)}
              </span>
            </li>
          )
        })}
      </ul>
      <p className="muted small">Si necesitás cambiar alguna, hablá con la jefatura.</p>
    </section>
  )
}

function ShiftIcon({ type }: { type: ShiftType }) {
  return type === 'dia' ? (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <circle cx="10" cy="10" r="4" fill="currentColor" />
      {Array.from({ length: 8 }, (_, i) => {
        const a = (i * Math.PI) / 4
        return (
          <line key={i} x1={10 + Math.cos(a) * 6.5} y1={10 + Math.sin(a) * 6.5} x2={10 + Math.cos(a) * 8.5} y2={10 + Math.sin(a) * 8.5}
            stroke="currentColor" strokeWidth="1.6" strokeLinecap="round" />
        )
      })}
    </svg>
  ) : (
    <svg className="icon" viewBox="0 0 20 20" aria-hidden="true">
      <path d="M13.5 2.5a7.5 7.5 0 1 0 4 13.6A6.5 6.5 0 0 1 13.5 2.5Z" fill="currentColor" />
    </svg>
  )
}
