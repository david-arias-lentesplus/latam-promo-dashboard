// ============================================================================
// mockScraper.js — Devuelve resultados sintéticos sin abrir el navegador.
// Útil para desarrollar la UI sin que arranque Chromium.
//
// Activado con MOCK_MODE=true en .env.
// ============================================================================

const hash = (s) => {
  let h = 0
  for (let i = 0; i < s.length; i++) h = ((h << 5) - h + s.charCodeAt(i)) | 0
  return Math.abs(h)
}

export async function scrapeSingleMock(url, meta = {}) {
  const seed = hash(url + (meta?.sku || ''))
  const bucket = seed % 10
  const elapsed = 400 + (seed % 1200)

  await new Promise((r) => setTimeout(r, elapsed))

  // Distribución pensada para que la UI vea los distintos veredictos:
  // 70% ok, 10% mismatch, 10% missing, 5% out-of-stock, 5% page-error
  if (bucket < 7) {
    return {
      url,
      ok: true,
      hydrated: true,
      httpStatus: 200,
      elapsedMs: elapsed,
      data: {
        title: meta?.nombre_producto || 'Producto demo',
        priceNow: 79900,
        priceWas: 99900,
        discountBadge: '20% OFF',
        discountPct: 20,
        promoBlocks: ['20% off promoción exclusiva'],
        banners: ['Banner promocional fabricante'],
        bodyExcerpt: 'Demo body text with promo content',
        stockOut: false,
        url,
        pageTitle: meta?.nombre_producto || 'Producto demo',
      },
    }
  }
  if (bucket === 7) {
    return {
      url,
      ok: true,
      hydrated: true,
      httpStatus: 200,
      elapsedMs: elapsed,
      data: {
        title: meta?.nombre_producto || 'Producto demo',
        priceNow: 89900,
        priceWas: 99900,
        discountBadge: '10% OFF',
        discountPct: 10,
        promoBlocks: ['10% off'],
        banners: [],
        bodyExcerpt: '',
        stockOut: false,
        url,
        pageTitle: meta?.nombre_producto || '',
      },
    }
  }
  if (bucket === 8) {
    return {
      url,
      ok: true,
      hydrated: true,
      httpStatus: 200,
      elapsedMs: elapsed,
      data: {
        title: meta?.nombre_producto || 'Producto demo',
        priceNow: 99900,
        priceWas: null,
        discountBadge: null,
        discountPct: null,
        promoBlocks: [],
        banners: [],
        bodyExcerpt: '',
        stockOut: false,
        url,
        pageTitle: meta?.nombre_producto || '',
      },
    }
  }
  if (bucket === 9) {
    return {
      url,
      ok: false,
      hydrated: false,
      httpStatus: 404,
      elapsedMs: elapsed,
      error: 'Página no encontrada (mock)',
      data: null,
    }
  }
  // bucket fallback (no debería llegar)
  return { url, ok: false, hydrated: false, httpStatus: 500, elapsedMs: elapsed, error: 'mock error', data: null }
}

export async function scrapeManyMock(tasks = [], opts = {}) {
  const results = []
  let done = 0
  for (const t of tasks) {
    const r = await scrapeSingleMock(t.url, t.meta || {})
    const enriched = { id: t.id, meta: t.meta || null, ...r }
    results.push(enriched)
    done += 1
    if (typeof opts.onProgress === 'function') {
      try { opts.onProgress(done, tasks.length, enriched) } catch { /* noop */ }
    }
  }
  return results
}

export default { scrapeSingleMock, scrapeManyMock }
