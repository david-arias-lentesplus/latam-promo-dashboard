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
import { parsePromo } from './promoParser.js'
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
// Log en memoria — últimos N eventos del scrape. Se devuelve al front junto
// con cada run para que el usuario vea qué pasó por cada URL. No persiste a
// disco: está pensado para debugging en vivo.
// ──────────────────────────────────────────────────────────────────────────
const MAX_LOG = 1000
const scrapeLog = []
const logEvent = (level, event, payload = {}) => {
  const entry = {
    ts:    new Date().toISOString(),
    level, // 'info' | 'warn' | 'error' | 'ok'
    event, // 'batch-start' | 'row-start' | 'row-ok' | 'row-warn' | 'row-error' | 'batch-end' | ...
    ...payload,
  }
  scrapeLog.push(entry)
  if (scrapeLog.length > MAX_LOG) scrapeLog.splice(0, scrapeLog.length - MAX_LOG)
  return entry
}

const summaryForRow = ({ row, urlInfo, scrape, verdict }) => ({
  sku:          row?.sku || null,
  nombre:       row?.nombre_producto || null,
  url:          urlInfo?.url || null,
  urlSource:    urlInfo?.source || 'none',
  httpStatus:   scrape?.httpStatus ?? null,
  elapsedMs:    scrape?.elapsedMs ?? null,
  verdict:      verdict?.verdict || 'unknown',
  severity:     verdict?.severity || 'warn',
  reasons:      verdict?.reasons || [],
})

app.get('/api/scrap/log', (_req, res) => {
  res.json({ count: scrapeLog.length, entries: scrapeLog.slice(-MAX_LOG) })
})

app.delete('/api/scrap/log', (_req, res) => {
  scrapeLog.length = 0
  res.json({ ok: true })
})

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
// Proxy al CSV "original" en Google Drive.
// El file id viene por env DRIVE_CSV_FILE_ID; si no está configurado,
// usamos el que el usuario proveyó como default.
// ──────────────────────────────────────────────────────────────────────────
const DRIVE_FILE_ID = process.env.DRIVE_CSV_FILE_ID || '1fs86vREGrlU3KNqYPWKw8-qnthNFWoQU'

app.get('/api/rebates-csv', async (_req, res, next) => {
  try {
    const url = `https://drive.usercontent.google.com/download?id=${DRIVE_FILE_ID}&export=download`
    const upstream = await fetch(url, { redirect: 'follow' })
    if (!upstream.ok) {
      return res.status(upstream.status).send(`drive status ${upstream.status}`)
    }
    const text = await upstream.text()
    if (/^\s*<!doctype html/i.test(text) || /^\s*<html/i.test(text)) {
      return res.status(502).send('drive devolvió HTML (archivo no público o confirm dialog)')
    }
    res.setHeader('Content-Type', 'text/csv; charset=utf-8')
    res.setHeader('Cache-Control', 'no-store')
    res.send(text)
  } catch (e) { next(e) }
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

    const batchId = `batch-${Date.now()}`
    logEvent('info', 'batch-start', { batchId, total: rows.length, mode: config.mockMode ? 'mock' : 'live' })

    // Resolver URLs primero
    const resolved = await Promise.all(
      rows.map(async (row) => ({
        row,
        urlInfo: await resolveURL(row),
      }))
    )

    resolved.forEach((r) => {
      if (!r.urlInfo.url) {
        logEvent('warn', 'row-skip-no-url', {
          batchId,
          sku: r.row.sku || null,
          nombre: r.row.nombre_producto || null,
        })
      }
    })

    // Filtrar las que tienen URL para enviar al scraper.
    // Dos flujos:
    //   · Precio tachado / unitario sin tag → selectTierQty (promo volumen)
    //     o sólo lectura de precio (unitario).
    //   · Tier Price / Obsequios / Pack     → flujo de carrito: rellenar
    //     receta, ajustar qty = Qty Max promo, agregar al carrito y leer
    //     el resumen.
    const needsCart = (t) => t === 'tier-price' || t === 'obsequios' || t === 'pack'
    const tasks = resolved
      .filter((r) => r.urlInfo.url)
      .map((r, idx) => {
        const rule     = parsePromo(r.row)
        const tipoPromo = (r.row.tipo_promo || '').trim()
        const cartFlow  = needsCart(tipoPromo)
        return {
          id:  r.row.sku || `row-${idx}`,
          url: r.urlInfo.url,
          // Volumen (selector de tier en la PDP)
          selectTierQty: rule.tipo === 'volumen' && !cartFlow ? rule.volumen?.buy : null,
          // Flujo de carrito
          cartFlow,
          qtyTarget: cartFlow
            ? (Number.isFinite(parseFloat(r.row.qty_max)) ? parseFloat(r.row.qty_max) : 1)
            : null,
          meta: {
            sku:             r.row.sku,
            nombre_producto: r.row.nombre_producto,
            tipo:            rule.tipo,
            tipoPromo,
            volumen:         rule.volumen,
            qtyTarget:       cartFlow
              ? (Number.isFinite(parseFloat(r.row.qty_max)) ? parseFloat(r.row.qty_max) : 1)
              : null,
          },
        }
      })

    logEvent('info', 'scrap-tasks', { batchId, tasks: tasks.length, skipped: rows.length - tasks.length })

    const runner = config.mockMode ? scrapeManyMock : scrapeMany
    const scrapeResults = await runner(tasks, {
      concurrency: config.concurrency,
      onProgress: (done, total, lastResult) => {
        logEvent(lastResult?.ok ? 'ok' : 'warn', 'row-fetched', {
          batchId,
          done,
          total,
          sku:        lastResult?.meta?.sku || null,
          url:        lastResult?.url || null,
          httpStatus: lastResult?.httpStatus ?? null,
          elapsedMs:  lastResult?.elapsedMs ?? null,
          hydrated:   lastResult?.hydrated ?? null,
          error:      lastResult?.error || null,
        })
      },
    })

    // Index por id (sku) para combinar luego
    const byId = new Map(scrapeResults.map((r) => [r.id, r]))

    const results = resolved.map((r, idx) => {
      const id = r.row.sku || `row-${idx}`
      const scrape = byId.get(id) || null
      const verdict = classify({ row: r.row, scrape, urlInfo: r.urlInfo })
      const entry = summaryForRow({ row: r.row, urlInfo: r.urlInfo, scrape, verdict })
      logEvent(
        verdict.severity === 'ok'    ? 'ok'   :
        verdict.severity === 'error' ? 'error' : 'warn',
        'row-verdict',
        { batchId, ...entry },
      )
      return { row: r.row, urlInfo: r.urlInfo, scrape, verdict }
    })

    const summary = summarize(results.map((r) => r.verdict))
    logEvent('info', 'batch-end', { batchId, ...summary })

    res.json({
      mode: config.mockMode ? 'mock' : 'live',
      summary,
      results,
      timestamp: new Date().toISOString(),
    })
  } catch (e) {
    logEvent('error', 'batch-error', { message: e?.message || String(e) })
    next(e)
  }
})

// Scrap de una sola fila (para botones de "re-scrap" individual)
app.post('/api/scrap/single', async (req, res, next) => {
  try {
    const row = req.body?.row
    if (!row) return res.status(400).json({ error: 'row requerido' })
    logEvent('info', 'single-start', { sku: row.sku || null, nombre: row.nombre_producto || null })

    const urlInfo = await resolveURL(row)
    let scrape = null
    if (urlInfo.url) {
      const single = config.mockMode ? scrapeSingleMock : scrapeSingle
      const rule = parsePromo(row)
      const needsCart = (t) => t === 'tier-price' || t === 'obsequios' || t === 'pack'
      const tipoPromo = (row.tipo_promo || '').trim()
      const cartFlow  = needsCart(tipoPromo)
      const qtyTarget = cartFlow
        ? (Number.isFinite(parseFloat(row.qty_max)) ? parseFloat(row.qty_max) : 1)
        : null
      scrape = await single(urlInfo.url, {
        sku: row.sku,
        nombre_producto: row.nombre_producto,
        selectTierQty: rule.tipo === 'volumen' && !cartFlow ? rule.volumen?.buy : null,
        cartFlow,
        qtyTarget,
      })
    } else {
      logEvent('warn', 'row-skip-no-url', { sku: row.sku || null, nombre: row.nombre_producto || null })
    }
    const verdict = classify({ row, scrape, urlInfo })
    const entry = summaryForRow({ row, urlInfo, scrape, verdict })
    logEvent(
      verdict.severity === 'ok'    ? 'ok'   :
      verdict.severity === 'error' ? 'error' : 'warn',
      'single-verdict',
      entry,
    )
    res.json({ row, urlInfo, scrape, verdict, mode: config.mockMode ? 'mock' : 'live' })
  } catch (e) {
    logEvent('error', 'single-error', { message: e?.message || String(e) })
    next(e)
  }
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
