// Supabase Edge Function: fiestas-aviso
// Guardias de Fiestas: cada vez que alguien se anota, cambia la cantidad de
// familiares o cancela, le manda por mail el detalle de TODAS sus anotaciones
// actuales. Usa los mismos secretos de Brevo que la función enviar-reporte.
//
// Secretos (Supabase > Edge Functions > Secrets), compartidos con enviar-reporte:
//   BREVO_API_KEY     la API key de Brevo
//   REMITENTE_EMAIL   el mail verificado en Brevo desde el que se envía
//   REMITENTE_NOMBRE  (opcional) ej: "Bomberos Voluntarios de Morón"
// Opcional, solo para Fiestas:
//   FIESTAS_RESPONDER_A  mail al que van las respuestas (por defecto, REMITENTE_EMAIL)
//
// La función lee los datos con la sesión de quien llama, así que solo ve sus
// propias anotaciones (las reglas RLS de la base siguen valiendo).

import { createClient } from 'npm:@supabase/supabase-js@2'

const cors = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Headers': 'authorization, x-client-info, apikey, content-type',
}

const json = (body: unknown, status = 200) =>
  new Response(JSON.stringify(body), { status, headers: { ...cors, 'Content-Type': 'application/json' } })

const esc = (s: unknown) =>
  String(s ?? '').replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]!)

const fecha = (iso: string) => {
  const [y, m, d] = iso.split('-').map(Number)
  const s = new Date(Date.UTC(y, m - 1, d)).toLocaleDateString('es-AR', {
    weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC',
  })
  return s.charAt(0).toUpperCase() + s.slice(1)
}
const franja = (f: string) => (f === 'noche' ? 'noche' : 'día')
const familiaresTxt = (n: number) => (n === 0 ? 'Sin familiares' : n === 1 ? 'Con 1 familiar' : `Con ${n} familiares`)

// Clave pública del proyecto: la anon (legacy) o, si no está, la publishable nueva
const clavePublica = () => {
  const anon = Deno.env.get('SUPABASE_ANON_KEY')
  if (anon) return anon
  try {
    const keys = JSON.parse(Deno.env.get('SUPABASE_PUBLISHABLE_KEYS') ?? '{}')
    return (keys.default ?? Object.values(keys)[0]) as string
  } catch {
    return ''
  }
}

type Guardia = { id: string; nombre: string; fecha: string; franja: string; orden: number }

Deno.serve(async (req) => {
  if (req.method === 'OPTIONS') return new Response('ok', { headers: cors })

  try {
    const supabase = createClient(Deno.env.get('SUPABASE_URL')!, clavePublica(), {
      global: { headers: { Authorization: req.headers.get('Authorization') ?? '' } },
    })

    const { data: { user } } = await supabase.auth.getUser()
    if (!user?.email) return json({ error: 'No autenticado' }, 401)

    let body: { accion?: string; guardia?: string } = {}
    try {
      body = await req.json()
    } catch {
      // sin cuerpo: se manda solo el detalle
    }

    const [perfilRes, guardiasRes, mias] = await Promise.all([
      supabase.from('profiles').select('nombre, apellido, legajo').eq('id', user.id).maybeSingle(),
      supabase.from('fiestas_guardias').select('id, nombre, fecha, franja, orden').order('orden'),
      supabase.from('fiestas_reservas').select('guardia_id, familiares'),
    ])
    if (guardiasRes.error) throw guardiasRes.error
    if (mias.error) throw mias.error
    const guardias = (guardiasRes.data ?? []) as Guardia[]
    // Sin permiso en la app, RLS no devuelve ninguna guardia
    if (!guardias.length) return json({ error: 'No tenés acceso a Guardias de Fiestas' }, 403)

    const perfil = perfilRes.data
    const nombre = perfil?.nombre ? `${perfil.nombre} ${perfil.apellido ?? ''}`.trim() : user.email
    const famDe = new Map((mias.data ?? []).map((r) => [r.guardia_id as string, r.familiares as number]))
    const anotadas = guardias.filter((g) => famDe.has(g.id))

    // Encabezado según lo que acaba de hacer (solo texto; el detalle sale de la base)
    const g = guardias.find((x) => x.id === body.guardia)
    let titulo = 'Tus guardias de fiestas'
    let asunto = `Guardias de Fiestas: ${anotadas.length === 0 ? 'no tenés anotaciones' : anotadas.length === 1 ? '1 anotación' : `${anotadas.length} anotaciones`}`
    if (g && body.accion === 'cancelado') {
      titulo = `Cancelaste tu anotación en ${g.nombre}`
      asunto = `Guardias de Fiestas: cancelaste ${g.nombre}`
    } else if (g && body.accion === 'cambio') {
      titulo = `Cambiaste tu anotación en ${g.nombre}`
      asunto = `Guardias de Fiestas: cambio en ${g.nombre}`
    } else if (g && body.accion === 'anotado') {
      titulo = `Te anotaste en ${g.nombre}`
      asunto = `Guardias de Fiestas: te anotaste en ${g.nombre}`
    }

    const filas = anotadas
      .map((x) => {
        const n = famDe.get(x.id) ?? 0
        return `<tr>
        <td style="padding:10px 12px;border-bottom:1px solid #e3d6cc">
          <strong>${esc(x.nombre)}</strong><br>
          <span style="color:#6b5d55">${esc(fecha(x.fecha))}, ${franja(x.franja)}</span></td>
        <td style="padding:10px 12px;border-bottom:1px solid #e3d6cc;text-align:right;white-space:nowrap">
          ${familiaresTxt(n)}<br><span style="color:#6b5d55">${n + 1 === 1 ? '1 persona' : `${n + 1} personas`} en total</span></td></tr>`
      })
      .join('')

    const detalle = anotadas.length
      ? `<p style="margin:0 0 8px">Estas son todas tus anotaciones hasta ahora:</p>
         <table style="border-collapse:collapse;width:100%;border-top:3px solid #c2571a">${filas}</table>`
      : `<p style="margin:0">En este momento no estás anotado en ninguna guardia de fiestas.</p>`

    const html = `<div style="font-family:Arial,sans-serif;color:#1d1b1a;max-width:520px">
      <div style="background:#c2571a;color:#fff;padding:14px 16px;border-radius:10px 10px 0 0">
        <div style="font-size:13px;opacity:.9">Bomberos Voluntarios de Morón</div>
        <div style="font-size:20px;font-weight:bold">Guardias de Fiestas</div>
      </div>
      <div style="border:1px solid #e3d6cc;border-top:0;border-radius:0 0 10px 10px;padding:16px">
        <h2 style="margin:0 0 4px;font-size:18px">${esc(titulo)}</h2>
        <p style="margin:0 0 16px;color:#6b5d55">${esc(nombre)}${perfil?.legajo ? `, legajo ${esc(perfil.legajo)}` : ''}</p>
        ${detalle}
        <p style="margin:16px 0 0;font-size:13px;color:#6b5d55">Podés cambiarlo o cancelar desde la plataforma mientras la anotación esté abierta. Después, consultá con la jefatura.</p>
      </div>
    </div>`

    const remitente = Deno.env.get('REMITENTE_EMAIL')
    const apiKey = Deno.env.get('BREVO_API_KEY')
    if (!remitente || !apiKey) throw new Error('Faltan los secretos BREVO_API_KEY o REMITENTE_EMAIL')

    const res = await fetch('https://api.brevo.com/v3/smtp/email', {
      method: 'POST',
      headers: { 'api-key': apiKey, 'Content-Type': 'application/json', Accept: 'application/json' },
      body: JSON.stringify({
        sender: { email: remitente, name: Deno.env.get('REMITENTE_NOMBRE') ?? 'Bomberos Voluntarios de Morón' },
        replyTo: { email: Deno.env.get('FIESTAS_RESPONDER_A') ?? remitente },
        to: [{ email: user.email, name: nombre }],
        subject: asunto,
        htmlContent: html,
        tags: ['fiestas'],
      }),
    })
    if (!res.ok) throw new Error(`Brevo respondió ${res.status}: ${await res.text()}`)

    return json({ ok: true, anotaciones: anotadas.length })
  } catch (e) {
    console.error(e)
    return json({ error: (e as Error).message }, 500)
  }
})
