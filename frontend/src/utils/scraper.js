// ============================================================================
// scraper.js (frontend) — Cliente para el backend Playwright + fallback mock.
//
// El backend vive en backend/ y expone /api/scrap/run. En desarrollo Vite
// proxea /api a http://localhost:4000 (ver vite.config.js). En modo 'mock'
// generamos veredictos en cliente para iterar sobre la UI sin levantar
// Chromium.
//
// Veredictos del backend:
//   active | discount-mismatch | missing | out-of-stock |
//   no-url | guess-url | page-error | unknown
//
// Para mantener la API estable con la UI vieja, devolvemos para cada fila:
//   {
//     id,                       // row.id (orig)
//     sku,
//     url,
//     fetchedAt,
//     httpStatus,
//     expected,                 // 'should-be-on' | 'should-be-off' | 'not-yet'
//     verdict,                  // string crudo del backend
//     legacyVerdict,            // 'match-on'|'match-off'|'discrepancy-off'|'discrepancy-on'|'unknown'
//     severity,                 // 'ok' | 'warn' | 'error'
//     reasons: string[],
//     found,                    // detalles ricos del scraper (precios, badges)
//     urlSource,                // 'manual' | 'guess' | 'none'
//     mode,                     // 'mock' | 'remote'
//     notes,
//   }
//
// La función `isDiscrepancy(v)` y `summarize(results)` siguen funcionando
// como antes — internamente entienden tanto el formato nuevo como el viejo.
// ============================================================================

import { getPromoStatus } from './dateUtils'

// ─── Estado esperado a partir del CSV (sigue siendo útil para UI) ──────────
export const getExpectedState = (row) => {
  const status = getPromoStatus(row.fecha_inicio, row.fecha_fin)
  if (status === 'activo' || status === 'expira-pronto') return 'should-be-on'
  if (status === 'pendiente')                            return 'not-yet'
  return 'should-be-off'
}

// ─── Mapeo backend-verdict → legacy-verdict ────────────────────────────────
// Útil para la UI vieja que pinta animate-pulse-red en discrepancy-*.
const toLegacyVerdict = (expected, backendVerdict) => {
  switch (backendVerdict) {
    case 'active':
      return expected === 'should-be-on' ? 'match-on' : 'discrepancy-on'
    case 'missing':
    case 'out-of-stock':
    case 'tier-not-found':
      return expected === 'should-be-on' ? 'discrepancy-off' : 'match-off'
    case 'discount-mismatch':
    case 'pct-mismatch':
    case 'tier-mismatch':
      return 'discrepancy-on'
    case 'no-url':
    case 'guess-url':
    case 'page-error':
    case 'unknown':
    default:
      return 'unknown'
  }
}

// ─── Normaliza la respuesta del backend a la shape que consume la UI ───────
const normalizeBackendResult = (item, idx) => {
  const row = item.row || {}
  const expected = getExpectedState(row)
  const v = item.verdict || {}
  const scrape = item.scrape || {}
  return {
    id:           row.id != null ? row.id : (row.sku || `row-${idx}`),
    sku:          row.sku,
    url:          item.urlInfo?.url || null,
    urlSource:    item.urlInfo?.source || 'none',
    fetchedAt:    new Date().toISOString(),
    httpStatus:   scrape.httpStatus ?? null,
    expected,
    // Datos ricos del clasificador
    expectedRule: v.expected || null,   // { tipo, descuentoPct, volumen, ... }
    observed:     v.observed || v.found || null, // { priceNow, priceMarked, tiers, matchedTier, ... }
    verdict:      v.verdict || 'unknown',
    legacyVerdict: toLegacyVerdict(expected, v.verdict),
    severity:     v.severity || 'warn',
    reasons:      v.reasons || [],
    found:        v.found || v.observed || (scrape.data || null),
    mode:         'remote',
    notes:        (v.reasons && v.reasons[0]) || '',
  }
}

// ─── Mock local (sin backend) ──────────────────────────────────────────────
const mockSingle = (row, idx) => {
  const expected = getExpectedState(row)
  const matched = Math.random() < 0.92
  const backendVerdict = matched
    ? (expected === 'should-be-on' ? 'active' : 'missing')
    : (expected === 'should-be-on' ? 'missing' : 'active')
  return {
    id:           row.id != null ? row.id : (row.sku || `row-${idx}`),
    sku:          row.sku,
    url:          null,
    urlSource:    'mock',
    fetchedAt:    new Date().toISOString(),
    httpStatus:   200,
    expected,
    verdict:      backendVerdict,
    legacyVerdict: toLegacyVerdict(expected, backendVerdict),
    severity:     matched ? 'ok' : 'warn',
    reasons:      [matched ? 'Promoción detectada (mock).' : 'Promoción no detectada (mock).'],
    found:        matched ? { discountPct: row.total_descuento_colP || 20 } : null,
    mode:         'mock',
    notes:        'simulated',
  }
}

// ─── API pública: runScrape(rows, opts) ────────────────────────────────────
export async function runScrape(rows, { mode = 'mock', onProgress, signal } = {}) {
  if (!Array.isArray(rows) || rows.length === 0) return []

  if (mode === 'remote') {
    // El backend procesa todo el batch con un POST bloqueante, pero emite
    // eventos `row-fetched` al log (scrapeLog en memoria) a medida que cada
    // producto se completa. Para dar progreso en vivo, polleamos
    // /api/scrap/log en paralelo y contamos los row-fetched de nuestro
    // batch (identificado por el timestamp de inicio, así no confundimos
    // eventos de batches anteriores).
    //
    // Cuando el POST resuelve, el poller se detiene y se mandan
    // onProgress(N, N, item) por cada resultado final.
    const startedAt = Date.now()
    onProgress?.(0, rows.length, null)

    let batchId = null
    let stopPoller = false

    // Poller — se detiene solo cuando el POST termina o el AbortSignal
    // pide cancelación.
    const pollLog = async () => {
      while (!stopPoller) {
        try {
          const r = await fetch('/api/scrap/log', { cache: 'no-store', signal })
          if (r.ok) {
            const j = await r.json()
            const entries = Array.isArray(j.entries) ? j.entries : []

            // Primero ubicamos el batch-start correspondiente a ESTA corrida.
            // Es el último batch-start cuyo timestamp sea >= startedAt.
            if (!batchId) {
              for (let i = entries.length - 1; i >= 0; i--) {
                const e = entries[i]
                if (e.event === 'batch-start' && new Date(e.ts).getTime() >= startedAt - 500) {
                  batchId = e.batchId
                  break
                }
              }
            }

            if (batchId) {
              let done = 0
              for (const e of entries) {
                if (e.event === 'row-fetched' && e.batchId === batchId) {
                  if (Number.isFinite(e.done)) {
                    done = Math.max(done, e.done)
                  } else {
                    done += 1
                  }
                }
              }
              if (done > 0) {
                onProgress?.(Math.min(done, rows.length), rows.length, null)
              }
            }
          }
        } catch (err) {
          if (err?.name === 'AbortError') return
          // log fetch failed → silencioso, siguiente tick intenta de nuevo
        }
        // Espera 1s entre polls (corto para que el %se mueva rápido).
        await new Promise((res) => setTimeout(res, 1000))
      }
    }

    const pollerPromise = pollLog()

    let resp
    try {
      resp = await fetch('/api/scrap/run', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ rows }),
        signal,
      })
    } catch (err) {
      stopPoller = true
      await pollerPromise.catch(() => {})
      // Backend caído → degradamos a mock con una nota visible.
      console.warn('[scraper] backend no disponible, usando mock', err)
      return runScrape(rows, { mode: 'mock', onProgress, signal })
    } finally {
      stopPoller = true
    }

    await pollerPromise.catch(() => {})

    if (!resp.ok) {
      console.warn('[scraper] backend respondió', resp.status, '- fallback mock')
      return runScrape(rows, { mode: 'mock', onProgress, signal })
    }

    const data = await resp.json()
    const items = Array.isArray(data.results) ? data.results : []
    const normalized = items.map(normalizeBackendResult)

    // Progreso final con datos ricos (cada v).
    normalized.forEach((v, i) => onProgress?.(i + 1, normalized.length, v))
    return normalized
  }

  // mode === 'mock'
  const results = []
  for (let i = 0; i < rows.length; i++) {
    const v = mockSingle(rows[i], i)
    results.push(v)
    // Pequeño delay para que la barra de progreso se vea fluida.
    if (i % 5 === 0) await new Promise((r) => setTimeout(r, 30))
    onProgress?.(i + 1, rows.length, v)
  }
  return results
}

// Verifica una sola fila contra el backend (para botón Sync Web por fila).
export async function scrapSingleRow(row) {
  try {
    const resp = await fetch('/api/scrap/single', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ row }),
    })
    if (!resp.ok) throw new Error(`backend ${resp.status}`)
    const data = await resp.json()
    return normalizeBackendResult(data, 0)
  } catch (err) {
    console.warn('[scraper] single fallback mock', err)
    return mockSingle(row, 0)
  }
}

// ─── Debug paso-a-paso (un solo SKU) ───────────────────────────────────────
// Devuelve { sku, url, events, snapshots, scrape, verdict, cart, elapsedMs }
// para alimentar el ScrapeDebugPanel. NO cae a mock — el endpoint requiere
// el backend Playwright corriendo.
export async function scrapDebugRow(row) {
  const r = await fetch('/api/scrap/debug', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ row }),
  })
  if (!r.ok) {
    const text = await r.text().catch(() => '')
    throw new Error(`backend ${r.status}: ${text || r.statusText}`)
  }
  return r.json()
}

// ─── Scrape log (backend) ──────────────────────────────────────────────────
export async function fetchScrapeLog() {
  try {
    const r = await fetch('/api/scrap/log', { cache: 'no-store' })
    if (!r.ok) return { entries: [] }
    return r.json()
  } catch {
    return { entries: [] }
  }
}

export async function clearScrapeLog() {
  try {
    const r = await fetch('/api/scrap/log', { method: 'DELETE' })
    return r.ok
  } catch { return false }
}

// ─── Helpers para la UI ─────────────────────────────────────────────────────
const DISCREPANCY_BACKEND = new Set([
  'discount-mismatch', 'pct-mismatch',
  'missing', 'out-of-stock', 'page-error',
  'tier-not-found', 'tier-mismatch',
])

export const isDiscrepancy = (v) => {
  if (!v) return false
  if (v.legacyVerdict === 'discrepancy-off' || v.legacyVerdict === 'discrepancy-on') return true
  if (DISCREPANCY_BACKEND.has(v.verdict)) return true
  return false
}

export const summarize = (results = []) => {
  const counts = {}
  let discrepancias = 0
  let alerts = 0
  let ok = 0
  let warnings = 0
  let errors = 0
  let mismatches = 0
  let cartFlowTotal = 0
  let cartFlowOk = 0
  for (const r of results) {
    const k = r.verdict || r.legacyVerdict || 'unknown'
    counts[k] = (counts[k] || 0) + 1
    if (isDiscrepancy(r)) discrepancias++
    if (r.severity === 'error' || r.severity === 'warn') alerts++
    if (r.severity === 'ok') ok++
    else if (r.severity === 'warn')  warnings++
    else if (r.severity === 'error') errors++
    if (k === 'pct-mismatch' || k === 'discount-mismatch' || k === 'tier-mismatch') mismatches++
    // Flujo de carrito — detectable por el verdict (active sólo se emite para
    // tier-price/obsequios/pack) o por el tag tipoPromo en expectedRule.
    const isCart =
      (r.expectedRule?.tipoPromo && ['tier-price', 'obsequios', 'pack'].includes(r.expectedRule.tipoPromo))
      || !!(r.observed?.cart)
    if (isCart) {
      cartFlowTotal++
      if (r.severity === 'ok') cartFlowOk++
    }
  }
  return {
    total: results.length,
    discrepancias,
    alerts,
    ok,
    warnings,
    errors,
    mismatches,
    cartFlowTotal,
    cartFlowOk,
    counts,
  }
}

// ─── CRUD del mapeo de URLs (consumido por la UI de admin) ─────────────────
export async function listUrlMappings() {
  const r = await fetch('/api/urls')
  if (!r.ok) throw new Error(`backend ${r.status}`)
  const j = await r.json()
  return j.items || []
}

export async function upsertUrlMapping(sku, payload) {
  const r = await fetch(`/api/urls/${encodeURIComponent(sku)}`, {
    method: 'PUT',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(payload),
  })
  if (!r.ok) throw new Error(`backend ${r.status}`)
  return r.json()
}

export async function deleteUrlMapping(sku) {
  const r = await fetch(`/api/urls/${encodeURIComponent(sku)}`, { method: 'DELETE' })
  if (!r.ok && r.status !== 404) throw new Error(`backend ${r.status}`)
  return r.ok
}

export async function getBackendHealth() {
  try {
    const r = await fetch('/api/health')
    if (!r.ok) return { ok: false }
    return r.json()
  } catch {
    return { ok: false }
  }
}
