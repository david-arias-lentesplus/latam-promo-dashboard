import { useEffect, useState } from 'react'

// ---------------------------------------------------------------------------
// useUrlMappings
//
// Carga el índice SKU → { url, url_image, slug, producto, fabricante, tipo }.
//
// Estrategia:
//   1. /api/urls          — backend Express (siempre está al día)
//   2. /url-mappings.json — copia estática publicada por el frontend, sirve
//                           cuando el backend está offline o estamos en un
//                           despliegue sin él.
//
// Devuelve un Map<SKU, mapping> + helpers.
// ---------------------------------------------------------------------------

const API_URL    = '/api/urls'
const STATIC_URL = '/url-mappings.json'

const toMap = (src) => {
  const m = new Map()
  if (!src) return m
  // Formato 1: { SKU: {...}, ... }
  if (!Array.isArray(src) && typeof src === 'object') {
    Object.entries(src).forEach(([sku, v]) => { if (sku) m.set(sku, { sku, ...v }) })
    return m
  }
  // Formato 2: [{ sku, ...}, ...]  (como devuelve /api/urls)
  if (Array.isArray(src)) {
    src.forEach((it) => { if (it?.sku) m.set(it.sku, it) })
  }
  return m
}

export const useUrlMappings = () => {
  const [map, setMap] = useState(() => new Map())
  const [source, setSource] = useState('pending') // 'api' | 'static' | 'none'
  const [loading, setLoading] = useState(true)

  useEffect(() => {
    let cancelled = false

    const load = async () => {
      // Intento 1 — backend
      try {
        const r = await fetch(API_URL)
        if (r.ok) {
          const j = await r.json()
          const built = toMap(j.items || j)
          if (!cancelled && built.size > 0) {
            setMap(built)
            setSource('api')
            setLoading(false)
            return
          }
        }
      } catch {}

      // Intento 2 — archivo estático en /public
      try {
        const r = await fetch(STATIC_URL)
        if (r.ok) {
          const j = await r.json()
          const built = toMap(j)
          if (!cancelled) {
            setMap(built)
            setSource(built.size > 0 ? 'static' : 'none')
            setLoading(false)
            return
          }
        }
      } catch {}

      if (!cancelled) {
        setMap(new Map())
        setSource('none')
        setLoading(false)
      }
    }

    load()
    return () => { cancelled = true }
  }, [])

  return { map, source, loading }
}

// Merge helpers ------------------------------------------------------------

// Inferencia de tipo_producto (categoría de catálogo) a partir del nombre
// cuando la fila no está en el mapeo. Los valores que devuelve deben
// coincidir con los del CSV de catálogo (Lentes de contacto, Solución,
// Gotas, Gafas, Lentes Oftalmicos, etc.).
const inferTipoProducto = (nombre = '') => {
  const n = nombre.toLowerCase()
  if (!n) return ''
  if (/\bgot|colirio|lagrim/.test(n))                              return 'Gotas'
  if (/\bsolu|solucion|solução|renu|biotrue|opti[-\s]?free|boston|ml\b/.test(n))
                                                                     return 'Solución'
  if (/\bgafas?|óculos\s+de\s+sol|sunglasses/.test(n))             return 'Gafas'
  if (/óculos\s+de\s+grau|monturas?|armaz[oó]n|lentes?\s+oftalm/.test(n))
                                                                     return 'Lentes Oftalmicos'
  if (/\bcita\b|servicio|consulta/.test(n))                        return 'Cita'
  if (/\bestuche|cajita|holder|case|embalaje|bolsa/.test(n))       return 'Accesorios'
  // Los lentes de contacto son lo más común — cualquier referencia a
  // marca conocida o a "lentes/lente" cae acá.
  if (/\blent|contacto|contato|acuvue|biofinity|air\s?optix|soflens|dailies|hydraglyde|oasys|avaira|clariti/.test(n))
                                                                     return 'Lentes de contacto'
  return ''
}

// Inyecta url, url_image, slug, tipo_producto del mapeo en cada fila (por SKU).
// Si la fila ya tenía esos campos, se respetan.
export const enrichRowsWithMappings = (rows, map) => {
  return rows.map((r) => {
    const m = map && r.sku ? map.get(r.sku) : null
    // Fuente 1: mapeo del catálogo (fuente de verdad).
    // Fuente 2: inferencia desde el nombre del producto (fallback).
    const tipoFromMap = m?.tipo || ''
    const tipoInferred = tipoFromMap || inferTipoProducto(r.nombre_producto || '')
    return {
      ...r,
      url:        r.url        || m?.url       || '',
      url_image:  r.url_image  || m?.url_image || '',
      slug:       r.slug       || m?.slug      || '',
      tipo_producto: r.tipo_producto || tipoInferred,
      // Ojo: no pisamos nombre_producto / fabricante del CSV; son la fuente de verdad.
    }
  })
}
