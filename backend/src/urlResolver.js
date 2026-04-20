// ============================================================================
// urlResolver — Mapea SKU → URL SEO del producto en lentesplus.com
//
// El sitio no usa SKUs en las URLs sino slugs de marketing. Guardamos la
// relación en data/product-urls.json con formato:
//
//   {
//     "<SKU>": {
//       "url":        "https://www.lentesplus.com/lentes-de-contacto/...",
//       "url_image":  "https://.../product.png",
//       "slug":       "acuvue-oasys-1-day",
//       "producto":   "Acuvue Oasys 1-Day",
//       "fabricante": "Johnson & Johnson",
//       "tipo":       "Lentes de contacto",
//       "actualizado": "2026-04-16T00:00:00Z"
//     },
//     ...
//   }
//
// Se puede editar manualmente o a través de la API en /api/urls.
// ============================================================================

import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import config from './config.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))
const URLS_FILE = path.resolve(__dirname, '..', 'data', 'product-urls.json')

// Cache en memoria para evitar lecturas de disco en cada scrape
let cache = null
let cacheMtime = 0

const ensureFile = async () => {
  try {
    await fs.access(URLS_FILE)
  } catch {
    await fs.mkdir(path.dirname(URLS_FILE), { recursive: true })
    await fs.writeFile(URLS_FILE, '{}', 'utf8')
  }
}

const loadMappings = async () => {
  await ensureFile()
  const stat = await fs.stat(URLS_FILE)
  if (cache && stat.mtimeMs === cacheMtime) return cache
  const raw = await fs.readFile(URLS_FILE, 'utf8')
  cache = JSON.parse(raw || '{}')
  cacheMtime = stat.mtimeMs
  return cache
}

const saveMappings = async (mappings) => {
  await fs.writeFile(URLS_FILE, JSON.stringify(mappings, null, 2), 'utf8')
  cache = mappings
  const stat = await fs.stat(URLS_FILE)
  cacheMtime = stat.mtimeMs
}

// Slugify como último recurso si no hay mapeo manual. Sólo para "guess":
// el scraper NO usa esto directamente, se queda en unknown si no hay mapeo.
export const slugify = (s = '') =>
  s.toLowerCase()
   .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
   .replace(/[^a-z0-9]+/g, '-')
   .replace(/^-+|-+$/g, '')

// Público: encontrar la URL de una fila del CSV
export async function resolveURL(row) {
  const mappings = await loadMappings()
  const direct = mappings[row.sku]
  if (direct?.url) return { url: direct.url, source: 'manual', mapping: direct }

  // Fallback: intentar un slug construido desde el nombre del producto.
  // Marcamos `source: 'guess'` para que la UI lo muestre y pida corrección.
  if (row.nombre_producto) {
    const slug = slugify(row.nombre_producto)
    const guessed = `${config.scrapeBaseUrl}/lentes-de-contacto/${slug}`
    return { url: guessed, source: 'guess', mapping: null }
  }
  return { url: null, source: 'none', mapping: null }
}

// CRUD ─────────────────────────────────────────────────────────────────────
export async function listMappings() {
  return loadMappings()
}

export async function getMapping(sku) {
  const all = await loadMappings()
  return all[sku] || null
}

export async function upsertMapping(sku, { url, slug, producto, fabricante, url_image, tipo }) {
  if (!sku) throw new Error('sku requerido')
  if (!url) throw new Error('url requerida')
  const all = await loadMappings()
  const prev = all[sku] || {}
  all[sku] = {
    url,
    url_image:  url_image  !== undefined ? url_image  : (prev.url_image  || ''),
    slug:       slug || prev.slug || slugify(producto || ''),
    producto:   producto   || prev.producto   || '',
    fabricante: fabricante || prev.fabricante || '',
    tipo:       tipo       !== undefined ? tipo : (prev.tipo || ''),
    actualizado: new Date().toISOString(),
  }
  await saveMappings(all)
  return all[sku]
}

export async function bulkUpsert(entries = []) {
  const all = await loadMappings()
  for (const e of entries) {
    if (!e.sku || !e.url) continue
    const prev = all[e.sku] || {}
    all[e.sku] = {
      url:        e.url,
      url_image:  e.url_image  !== undefined ? e.url_image  : (prev.url_image  || ''),
      slug:       e.slug || prev.slug || slugify(e.producto || ''),
      producto:   e.producto   || prev.producto   || '',
      fabricante: e.fabricante || prev.fabricante || '',
      tipo:       e.tipo       !== undefined ? e.tipo : (prev.tipo || ''),
      actualizado: new Date().toISOString(),
    }
  }
  await saveMappings(all)
  return all
}

export async function deleteMapping(sku) {
  const all = await loadMappings()
  if (!all[sku]) return false
  delete all[sku]
  await saveMappings(all)
  return true
}
