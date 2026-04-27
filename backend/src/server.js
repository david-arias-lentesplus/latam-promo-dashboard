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
import { scrapeMany, scrapeSingle, closeBrowser, DEBUG_DIR, clearDebugDir } from './scraper.js'
import { scrapeManyMock, scrapeSingleMock } from './mockScraper.js'
import { classify, summarize, resolveTipoPromo } from './classifier.js'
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

// Servimos los screenshots del flujo de carrito como estáticos para que el
// frontend pueda mostrarlos como "evidencia visual" en el log.
app.use('/debug/cart', express.static(DEBUG_DIR, { maxAge: 0 }))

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

// ──────────────────────────────────────────────────────────────────────────
// Formateador del log para los eventos del flujo de carrito. Cada etapa se
// traduce en una entrada comprensible en el drawer de "Log del Scrap" con
// nivel adecuado (ok/warn/error) y los datos relevantes.
//
// Objetivo: el usuario tiene que poder ver, sin abrir DevTools, qué datos
// trajo el scrap del detalle del pedido (subtotal/descuento/impuesto/total).
// ──────────────────────────────────────────────────────────────────────────
const fmtMoney = (n) => (Number.isFinite(n) ? `$${Math.round(n).toLocaleString('es-CO')}` : '—')

const logCartEvent = (batchId, stage, payload = {}) => {
  const base = {
    batchId,
    stage,
    sku:    payload.sku || null,
    nombre: payload.nombre_producto || null,
    url:    payload.url || null,
  }
  switch (stage) {
    case 'cart-flow-start':
      return logEvent('info', 'cart-flow-start', {
        ...base,
        message: `Iniciando flujo de carrito (qty objetivo: ${payload.qtyTarget}).`,
      })
    case 'cart-prescription':
      return logEvent('info', 'cart-prescription', {
        ...base,
        message:
          `Receta — rellenados: ${(payload.filled || []).join(', ') || '—'} · ` +
          `omitidos: ${(payload.skipped || []).join(', ') || '—'}` +
          (payload.failed?.length ? ` · fallaron: ${payload.failed.join(', ')}` : ''),
      })
    case 'cart-qty':
      return logEvent(payload.ok ? 'ok' : 'warn', 'cart-qty', {
        ...base,
        message:
          `Cantidad objetivo ${payload.qtyTarget} → logrado ${payload.qtyAchieved ?? '—'} ` +
          `(via ${payload.via || 'n/a'}${payload.clicks != null ? `, ${payload.clicks} clicks` : ''}).`,
      })
    case 'cart-add-button':
      return logEvent(payload.found ? 'info' : 'warn', 'cart-add-button', {
        ...base,
        message: payload.found
          ? `Botón "Agregar al carrito" localizado${payload.text ? ` ("${payload.text}")` : ''}.`
          : 'No se encontró el botón "Agregar al carrito".',
      })
    case 'cart-added':
      return logEvent(payload.ok ? 'ok' : 'error', 'cart-added', {
        ...base,
        message: payload.ok
          ? 'Producto agregado al carrito.'
          : `No se pudo agregar al carrito: ${payload.error || 'error desconocido'}.`,
      })
    case 'cart-mutation':
      return logEvent(payload.status && payload.status < 400 ? 'ok' : 'warn', 'cart-mutation', {
        ...base,
        message: payload.status
          ? `Mutación GraphQL confirmada (HTTP ${payload.status}).`
          : `Mutación GraphQL NO detectada: ${payload.note || 'timeout'}.`,
        url: payload.url || base.url,
      })
    case 'cart-snapshot':
      return logEvent(payload.error ? 'warn' : 'info', 'cart-snapshot', {
        ...base,
        message: payload.error
          ? `Fallo al tomar screenshot (${payload.label}): ${payload.error}.`
          : `Screenshot de debug: ${payload.label} → /debug/cart/${payload.file}`,
        snapshotFile: payload.file || null,
        snapshotLabel: payload.label,
      })
    case 'cart-navigated':
      return logEvent(payload.finalUrl && !payload.error ? 'info' : 'warn', 'cart-navigated', {
        ...base,
        message:
          `Navegación a carrito — intento: ${payload.tried || '—'}` +
          (payload.status ? ` (HTTP ${payload.status})` : '') +
          (payload.finalUrl ? ` → ${payload.finalUrl}` : '') +
          (payload.note ? ` · ${payload.note}` : '') +
          (payload.error ? ` · error: ${payload.error}` : ''),
      })
    case 'cart-summary': {
      if (payload.error) {
        return logEvent('error', 'cart-summary', {
          ...base,
          message: `Error leyendo el resumen del carrito: ${payload.error}.`,
        })
      }
      const hasTotal = Number.isFinite(payload.total)
      const reasons = [
        `Detalle del pedido extraído desde ${payload.cartUrl || 'carrito'}:`,
        `Subtotal: ${fmtMoney(payload.subtotal)} (raw: ${payload.subtotalRaw || '—'})`,
        `Descuento: ${fmtMoney(payload.discount)} (raw: ${payload.discountRaw || '—'})`,
        `Impuesto: ${fmtMoney(payload.tax)} (raw: ${payload.taxRaw || '—'})`,
        `Total: ${fmtMoney(payload.total)} (raw: ${payload.totalRaw || '—'})`,
      ]
      if (Array.isArray(payload.rawLines) && payload.rawLines.length) {
        reasons.push(`Bloque resumen (primeras líneas): ${payload.rawLines.slice(0, 8).join(' | ')}`)
      }
      if (!hasTotal && payload.debugSummaryText) {
        reasons.push(`Texto del bloque priceSummary (debug): ${payload.debugSummaryText.slice(0, 500)}`)
      }
      return logEvent(hasTotal ? 'ok' : 'warn', 'cart-summary', {
        ...base,
        subtotal: payload.subtotal ?? null,
        discount: payload.discount ?? null,
        tax:      payload.tax ?? null,
        total:    payload.total ?? null,
        reasons,
      })
    }
    case 'cart-flow-end':
      return logEvent(payload.ok ? 'ok' : 'warn', 'cart-flow-end', {
        ...base,
        reasons: payload.reasons || [],
        message: payload.ok
          ? 'Flujo de carrito completado con datos.'
          : `Flujo de carrito terminó sin datos completos${payload.error ? `: ${payload.error}` : ''}.`,
      })
    default:
      return logEvent('info', stage, { ...base, ...payload })
  }
}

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
        // Defensivo: si el CSV no trae "Tipo Promo", inferimos a partir de
        // "Promocion marca", qty_max y descuento_marca. Así el flujo de
        // carrito se dispara correctamente incluso en corridas en batch
        // desde datasets "pelados".
        const tipoPromo = resolveTipoPromo(r.row)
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
      // Eventos en vivo del flujo de carrito (Tier Price / Obsequios / Pack):
      // cada paso del scraper se registra en el log para que el usuario vea
      // exactamente qué datos del detalle del pedido se trajeron.
      onCartEvent: (stage, payload) => logCartEvent(batchId, stage, payload),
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
// ──────────────────────────────────────────────────────────────────────────
// /api/scrap/debug — corre UN solo SKU con trazas completas (screenshots +
// eventos) y devuelve la línea de tiempo en la respuesta, pensado para el
// panel de diagnóstico paso-a-paso del frontend.
//
// Body: { row }            → la fila del CSV (mismo shape que /single)
// Resp: {
//   sku, url, urlInfo,
//   events: [{ stage, payload, ts }],
//   snapshots: [{ label, description, file, url, takenAt }],
//   scrape,                → resultado crudo de scrapeSingle
//   verdict,               → clasificación
//   cart,                  → scrape.data.cart (si aplicó flujo de carrito)
//   elapsedMs,
//   mode,
// }
// ──────────────────────────────────────────────────────────────────────────
app.post('/api/scrap/debug', async (req, res, next) => {
  try {
    const row = req.body?.row
    if (!row) return res.status(400).json({ error: 'row requerido (con sku y datos del CSV)' })
    const started = Date.now()
    const batchId = `debug-${row.sku || 'row'}-${started}`

    // Limpia los PNG del run anterior — la carpeta se satura rápido si no.
    // Ocurre antes de cualquier snap() nuevo, así que sólo borramos historia.
    await clearDebugDir()

    logEvent('info', 'debug-start', {
      batchId,
      sku:    row.sku || null,
      nombre: row.nombre_producto || null,
      tipoPromo:         row.tipo_promo || null,
      tipoPromoResolved: resolveTipoPromo(row) || null,
    })

    // Recolectamos los eventos del scraper en orden cronológico para devolver
    // al frontend. Cada stage (cart-flow-start, cart-prescription, cart-qty,
    // cart-add-button, cart-added, cart-navigated, cart-summary, etc.) queda
    // registrado con su timestamp y payload.
    const events = []
    const snapshots = []

    const urlInfo = await resolveURL(row)
    if (!urlInfo.url) {
      return res.json({
        sku: row.sku || null,
        url: null, urlInfo,
        events:   [{ stage: 'no-url', ts: new Date().toISOString(), payload: { note: 'Este SKU no tiene URL mapeada.' } }],
        snapshots: [],
        scrape:   null,
        verdict:  null,
        cart:     null,
        elapsedMs: Date.now() - started,
        mode:     config.mockMode ? 'mock' : 'live',
      })
    }

    const rule = parsePromo(row)
    const needsCart = (t) => t === 'tier-price' || t === 'obsequios' || t === 'pack'
    const tipoPromo = resolveTipoPromo(row)
    const cartFlow  = needsCart(tipoPromo)
    const qtyTarget = cartFlow
      ? (Number.isFinite(parseFloat(row.qty_max)) ? parseFloat(row.qty_max) : 1)
      : null

    // Recolector compartido de eventos — se usa para todos los intentos.
    // Así el frontend ve la línea de tiempo completa, incluyendo los
    // reintentos `cart-retry` / `cart-retry-exhausted` emitidos por scrapeMany.
    const collectEvent = (stage, payload) => {
      const ts = new Date().toISOString()
      events.push({ stage, ts, payload })
      if (stage === 'cart-snapshot' && payload?.file) {
        snapshots.push({
          label:       payload.label,
          description: payload.description || null,
          file:        payload.file,
          url:         `/debug/cart/${payload.file}`,
          takenAt:     payload.takenAt || Date.now(),
        })
      }
      logCartEvent(batchId, stage, {
        sku: row.sku, nombre_producto: row.nombre_producto, ...payload,
      })
    }

    let scrape
    if (config.mockMode) {
      // En mock no tiene sentido reintentar (es determinístico y rápido).
      scrape = await scrapeSingleMock(urlInfo.url, {
        sku: row.sku,
        nombre_producto: row.nombre_producto,
        selectTierQty: rule.tipo === 'volumen' && !cartFlow ? rule.volumen?.buy : null,
        cartFlow,
        qtyTarget,
        onCartEvent: collectEvent,
      })
    } else {
      // En modo real, delegamos a scrapeMany para heredar la política de
      // reintentos (hasta 3 intentos si no se lee el resumen del carrito).
      // Al construirlo como batch de 1 task con concurrency=1, el usuario
      // ve los mismos eventos `cart-retry` / `cart-retry-exhausted` que en
      // el batch grande.
      const [only] = await scrapeMany([{
        id:  row.sku || 'debug',
        url: urlInfo.url,
        selectTierQty: rule.tipo === 'volumen' && !cartFlow ? rule.volumen?.buy : null,
        cartFlow,
        qtyTarget,
        meta: { sku: row.sku, nombre_producto: row.nombre_producto },
      }], {
        concurrency: 1,
        onCartEvent: collectEvent,
      })
      scrape = only
    }

    const verdict = classify({ row, scrape, urlInfo })
    const cart = scrape?.data?.cart || null

    logEvent(
      verdict?.severity === 'ok' ? 'ok' :
      verdict?.severity === 'error' ? 'error' : 'warn',
      'debug-verdict',
      {
        batchId,
        sku:      row.sku || null,
        verdict:  verdict?.verdict || 'unknown',
        reasons:  verdict?.reasons || [],
        cartOk:   !!cart?.ok,
        elapsedMs: Date.now() - started,
      },
    )

    res.json({
      sku:       row.sku || null,
      url:       urlInfo.url,
      urlInfo,
      events,
      snapshots,
      scrape,
      verdict,
      cart,
      elapsedMs: Date.now() - started,
      mode:      config.mockMode ? 'mock' : 'live',
    })
  } catch (e) {
    logEvent('error', 'debug-error', { message: e?.message || String(e) })
    next(e)
  }
})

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
      const tipoPromo = resolveTipoPromo(row)
      const cartFlow  = needsCart(tipoPromo)
      const qtyTarget = cartFlow
        ? (Number.isFinite(parseFloat(row.qty_max)) ? parseFloat(row.qty_max) : 1)
        : null
      // Usamos scrapeMany (con 1 sola task) para heredar la política de
      // reintentos del flujo de carrito — hasta 3 intentos si no llegamos a
      // leer el resumen. En productos sin cartFlow no hay retry, así que el
      // costo es el mismo que llamar scrapeSingle directo.
      if (config.mockMode) {
        scrape = await single(urlInfo.url, {
          sku: row.sku,
          nombre_producto: row.nombre_producto,
          selectTierQty: rule.tipo === 'volumen' && !cartFlow ? rule.volumen?.buy : null,
          cartFlow,
          qtyTarget,
          onCartEvent: (stage, payload) =>
            logCartEvent(`single-${Date.now()}`, stage, {
              sku: row.sku,
              nombre_producto: row.nombre_producto,
              ...payload,
            }),
        })
      } else {
        const batchId = `single-${row.sku || Date.now()}`
        const [only] = await scrapeMany([{
          id: row.sku || 'row',
          url: urlInfo.url,
          selectTierQty: rule.tipo === 'volumen' && !cartFlow ? rule.volumen?.buy : null,
          cartFlow,
          qtyTarget,
          meta: { sku: row.sku, nombre_producto: row.nombre_producto },
        }], {
          concurrency: 1,
          onCartEvent: (stage, payload) =>
            logCartEvent(batchId, stage, {
              sku: row.sku,
              nombre_producto: row.nombre_producto,
              ...payload,
            }),
        })
        scrape = only
      }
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
