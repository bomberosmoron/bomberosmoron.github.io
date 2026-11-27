import { useEffect, useRef } from 'react'
import L from 'leaflet'
import 'leaflet/dist/leaflet.css'
import type { CapaMapa, Hidrante } from '../lib/types'
import { COLOR_ESTADO } from './util'

const CUARTEL: [number, number] = [-34.6505, -58.6195] // Morón

const escapar = (t: string) => t.replace(/[&<>"']/g, (c) => `&#${c.charCodeAt(0)};`)

function base(el: HTMLElement, interactivo: boolean) {
  const map = L.map(el, {
    zoomControl: interactivo,
    dragging: interactivo,
    scrollWheelZoom: interactivo,
    doubleClickZoom: interactivo,
    touchZoom: interactivo,
    boxZoom: interactivo,
    keyboard: interactivo,
    attributionControl: true,
  }).setView(CUARTEL, 14)
  L.tileLayer('https://tile.openstreetmap.org/{z}/{x}/{y}.png', {
    maxZoom: 19,
    attribution: '© OpenStreetMap',
  }).addTo(map)
  return map
}

/** Minimapa de solo lectura con la posición GPS actual */
export function MiniMapa({ lat, lng, precision }: { lat: number | null; lng: number | null; precision: number | null }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const capa = useRef<L.LayerGroup | null>(null)

  useEffect(() => {
    if (!el.current) return
    map.current = base(el.current, false)
    capa.current = L.layerGroup().addTo(map.current)
    return () => {
      map.current?.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    if (!map.current || !capa.current || lat == null || lng == null) return
    capa.current.clearLayers()
    if (precision) L.circle([lat, lng], { radius: precision, color: '#0277bd', weight: 1, fillOpacity: 0.12 }).addTo(capa.current)
    L.circleMarker([lat, lng], { radius: 8, color: '#fff', weight: 3, fillColor: '#0277bd', fillOpacity: 1 }).addTo(capa.current)
    map.current.setView([lat, lng], 18, { animate: false })
  }, [lat, lng, precision])

  return <div ref={el} className="hm-minimap" role="img" aria-label="Tu ubicación en el mapa" />
}

/** Mapa de todos los hidrantes */
export function MapaHidrantes({
  items, onSelect, foco, capas = [], verCapas = true,
}: { items: Hidrante[]; onSelect: (h: Hidrante) => void; foco?: Hidrante | null; capas?: CapaMapa[]; verCapas?: boolean }) {
  const el = useRef<HTMLDivElement>(null)
  const map = useRef<L.Map | null>(null)
  const capa = useRef<L.LayerGroup | null>(null)
  const referencia = useRef<L.LayerGroup | null>(null)
  const primera = useRef(true)
  const hayItems = useRef(false)

  useEffect(() => {
    if (!el.current) return
    map.current = base(el.current, true)
    // Las capas de referencia van en un panel propio, debajo de los hidrantes
    const pane = map.current.createPane('referencia')
    pane.style.zIndex = '350'
    referencia.current = L.layerGroup().addTo(map.current)
    capa.current = L.layerGroup().addTo(map.current)
    return () => {
      map.current?.remove()
      map.current = null
    }
  }, [])

  useEffect(() => {
    if (!map.current || !capa.current) return
    capa.current.clearLayers()
    for (const h of items) {
      L.circleMarker([h.lat, h.lng], { radius: 7, color: '#fff', weight: 2, fillColor: COLOR_ESTADO[h.estado], fillOpacity: 0.95 })
        .on('click', () => onSelect(h))
        .addTo(capa.current)
    }
    hayItems.current = items.length > 0
    if (primera.current && items.length) {
      map.current.fitBounds(L.latLngBounds(items.map((h) => [h.lat, h.lng] as [number, number])), { padding: [24, 24], maxZoom: 16 })
      primera.current = false
    }
  }, [items, onSelect])

  // Jurisdicción, destacamentos y otras capas de referencia
  useEffect(() => {
    if (!map.current || !referencia.current) return
    referencia.current.clearLayers()
    if (!verCapas || capas.length === 0) return
    const grupo = L.featureGroup()
    for (const c of capas) {
      L.geoJSON(c.geojson, {
        pane: 'referencia',
        style: (f) => {
          const color = (f?.properties?.color as string | undefined) ?? '#b3122b'
          return { color, weight: 3, opacity: 0.9, fillColor: color, fillOpacity: 0.07 }
        },
        pointToLayer: (f, latlng) =>
          L.marker(latlng, {
            icon: L.divIcon({ className: 'hm-dest', html: `<span>${escapar(String(f.properties?.nombre ?? ''))}</span>`, iconSize: [0, 0] }),
            keyboard: false,
          }),
        onEachFeature: (f, layer) => {
          if (f.geometry.type !== 'Point' && f.properties?.nombre) layer.bindTooltip(String(f.properties.nombre), { sticky: true })
        },
      }).addTo(grupo)
    }
    grupo.addTo(referencia.current)
    // Sin hidrantes cargados, el mapa arranca mostrando toda la jurisdicción
    if (primera.current && !hayItems.current) {
      const b = grupo.getBounds()
      if (b.isValid()) map.current.fitBounds(b, { padding: [16, 16] })
    }
  }, [capas, verCapas])

  useEffect(() => {
    if (foco && map.current) map.current.setView([foco.lat, foco.lng], Math.max(map.current.getZoom(), 17))
  }, [foco])

  return <div ref={el} className="hm-map" />
}
