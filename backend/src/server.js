// ============================================================================
// server.js — API Express del backend de scraping.
//
// Endpoints:
//   GET    /api/health                       — ping
//   POST   /api/scrap/run                    — corre un batch (filas del CSV)
//   POST   /api/scrap/single                 — verifica una sola URL/fila
//   GET    /api/urls                         — lista todos los mapeos SKU→URL
//   GET    /api/urls/:sku                    — uno solo
//   PUT    /api/urls/:sku                    — upsert (body: {url, slug?, ...})
//   POST   /api/urls/bulk                    — upsert masivo (body: [{...}])
//   DELETE /api/urls/:sku                    — borrar mapeo
//
// Diseñado para ser llamado desde el frontend Vite (CORS abierto al origen
// configurado). No requiere autenticación: pensado para uso interno detrás
// de la red corporativa o un túnel.
// ============================================================================

import express from 'express'
import cors from 'cors'
import config from './config.js'
import { scrapeMany, scrapeSingle, closeBrowser } from './scraper.js'
import { scrapeManyMock, scrapeSingleMock } from './mockScraper.js'
import { classify, summarize } from './classifier.js'
import {
  resolveURL,
  listMappings,
  getMapping,
  upsertMapping,
  bulkUpsert,
  deleteMapping,
} from './urlResolver.js'

const app = express()
app.use(cors({ origin: config.corsOrigin, credentials: false }))
app.use(express.json({ limit: '5mb' }))

// ──────────────────────────────────────────────────────────────────────────
// Health
// ──────────────────────────────────────────────────────────────────────────
app.get('/api/health', (_req, res) => {
  res.json({
    ok: true,
    mode: config.mockMode ? 'mock' : 'live',
    base: config.scrapeBaseUrl,
    concurrency: config.concurrency,
    timestamp: new Date().toISOString(),
  })
})

// ──────────────────────────────────────────────────────────────────────────
// URLs CRUD
// ──────────────────────────────────────────────────────────────────────────
app.get('/api/urls', async (_req, res, next) => {
  try {
    const all = await listMappings()
    // Convertimos a array para que la UI lo pinte fácil
    const items = Object.entries(all).map(([sku, m]) => ({ sku, ...m }))
    res.json({ count: items.length, items })
  } catch (e) { next(e) }
})

app.get('/api/urls/:sku', async (req, res, next) => {
  try {
    const m = await getMapping(req.params.sku)
    if (!m) return res.status(404).json({ error: 'not-found' })
    res.json({ sku: req.params.sku, ...m })
  } catch (e) { next(e) }
})

app.put('/api/urls/:sku', async (req, res, next) => {
  try {
    const saved = await upsertMapping(req.params.sku, req.body || {})
    res.json({ sku: req.params.sku, ...saved })
  } catch (e) { next(e) }
})

app.post('/api/urls/bulk', async (req, res, next) => {
  try {
    const entries = Array.isArray(req.body) ? req.body : (req.body?.entries || [])
    const saved = await bulkUpsert(entries)
    res.json({ count: Object.keys(saved).length })
  } catch (e) { next(e) }
})

app.delete('/api/urls/:sku', async (req, res, next) => {
  try {
    const ok = await deleteMapping(req.params.sku)
    if (!ok) return res.status(404).json({ error: 'not-found' })
    res.json({ ok: true })
  } catch (e) { next(e) }
})

// ──────────────────────────────────────────────────────────────────────────
// Scrap — batch
//
// body: { rows: [{sku, nombre_producto, fabricante, promocion_marca, ...}] }
// devuelve: { results: [{row, urlInfo, scrape, verdict}], summary }
// ──────────────────────────────────────────────────────────────────────────
app.post('/api/scrap/run', async (req, res, next) => {
  try {
    const rows = Array.isArray(req.body?.rows) ? req.body.rows : []
    if (rows.length === 0) return res.status(400).json({ error: 'rows requerido' })

    // Resolver URLs primero
    const resolved = await Promise.all(
      rows.map(async (row) => ({
        row,
        urlInfo: await resolveURL(row),
      }))
    )

    // Filtrar las que tienen URL para enviar al scraper
    const tasks = resolved
      .filter((r) => r.urlInfo.url)
      .map((r, idx) => ({
        id: r.row.sku || `row-${idx}`,
        url: r.urlInfo.url,
        meta: { sku: r.row.sku, nombre_producto: r.row.nombre_producto },
      }))

    const runner = config.mockMode ? scrapeManyMock : scrapeMany
    const scrapeResults = await runner(tasks, { concurrency: config.concurrency })

    // Index por id (sku) para combinar luego
    const byId = new Map(scrapeResults.map((r) => [r.id, r]))

    const results = resolved.map((r, idx) => {
      const id = r.row.sku || `row-${idx}`
      const scrape = byId.get(id) || null
      const verdict = classify({ row: r.row, scrape, urlInfo: r.urlInfo })
      return { row: r.row, urlInfo: r.urlInfo, scrape, verdict }
    })

    const summary = summarize(results.map((r) => r.verdict))

    res.json({
      mode: config.mockMode ? 'mock' : 'live',
      summary,
      results,
      timestamp: new Date().toISOString(),
    })
  } catch (e) { next(e) }
})

// Scrap de una sola fila (para botones de "re-scrap" individual)
app.post('/api/scrap/single', async (req, res, next) => {
  try {
    const row = req.body?.row
    if (!row) return res.status(400).json({ error: 'row requerido' })
    const urlInfo = await resolveURL(row)
    let scrape = null
    if (urlInfo.url) {
      const single = config.mockMode ? scrapeSingleMock : scrapeSingle
      scrape = await single(urlInfo.url, { sku: row.sku, nombre_producto: row.nombre_producto })
    }
    const verdict = classify({ row, scrape, urlInfo })
    res.json({ row, urlInfo, scrape, verdict, mode: config.mockMode ? 'mock' : 'live' })
  } catch (e) { next(e) }
})

// ──────────────────────────────────────────────────────────────────────────
// Error handler — formato JSON consistente
// ──────────────────────────────────────────────────────────────────────────
app.use((err, _req, res, _next) => {
  console.error('[api] error:', err)
  res.status(500).json({
    error: 'internal',
    message: err && err.message ? err.message : String(err),
  })
})

const server = app.listen(config.port, () => {
  console.log(`[api] backend escuchando en http://localhost:${config.port}`)
  console.log(`[api] modo: ${config.mockMode ? 'MOCK' : 'LIVE (Playwright)'}`)
  console.log(`[api] base de scraping: ${config.scrapeBaseUrl}`)
})

const shutdown = async () => {
  console.log('\n[api] cerrando...')
  await closeBrowser()
  server.close(() => process.exit(0))
  setTimeout(() => process.exit(1), 5000).unref()
}
process.on('SIGINT',  shutdown)
process.on('SIGTERM', shutdown)
