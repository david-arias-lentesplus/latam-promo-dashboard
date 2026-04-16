// ============================================================================
// urlResolver — Mapea SKU → URL SEO del producto en lentesplus.com
//
// El sitio no usa SKUs en las URLs sino slugs de marketing. Guardamos la
// relación en data/product-urls.json con formato:
//
//   {
//     "<SKU>": {
//       "url":        "https://www.lentesplus.com/lentes-de-contacto/...",
//       "slug":       "acuvue-oasys-1-day",
//       "producto":   "Acuvue Oasys 1-Day",
//       "fabricante": "Johnson & Johnson",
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

export async function upsertMapping(sku, { url, slug, producto, fabricante }) {
  if (!sku) throw new Error('sku requerido')
  if (!url) throw new Error('url requerida')
  const all = await loadMappings()
  all[sku] = {
    url,
    slug:       slug || slugify(producto || ''),
    producto:   producto || all[sku]?.producto || '',
    fabricante: fabricante || all[sku]?.fabricante || '',
    actualizado: new Date().toISOString(),
  }
  await saveMappings(all)
  return all[sku]
}

export async function bulkUpsert(entries = []) {
  const all = await loadMappings()
  for (const e of entries) {
    if (!e.sku || !e.url) continue
    all[e.sku] = {
      url:        e.url,
      slug:       e.slug || slugify(e.producto || ''),
      producto:   e.producto || all[e.sku]?.producto || '',
      fabricante: e.fabricante || all[e.sku]?.fabricante || '',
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
