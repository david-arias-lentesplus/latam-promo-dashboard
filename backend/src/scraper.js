// ============================================================================
// scraper.js — Núcleo Playwright para lentesplus.com
//
// El sitio es una SPA React con prerender:
//   1. El HTML inicial llega "vacío" (skeleton del prerender).
//   2. React hidrata, hace requests a la API interna y pinta:
//      - Precio actual y precio antes (tachado)
//      - Badge de descuento (% off)
//      - Banners promocionales del fabricante
//      - Texto largo de la promoción en el detalle
//
// Por eso NO podemos usar fetch + cheerio: hay que esperar a la hidratación.
//
// Estrategia:
//   - Lanzar Chromium headless (singleton, reutilizado entre scrapes)
//   - Para cada URL: nueva pestaña, navigate con waitUntil 'domcontentloaded'
//     + waitForSelector de un elemento que sólo aparece tras hidratar
//     + un pequeño settle delay (los precios se hidratan en una segunda pasada)
//   - Extraer en el contexto de la página con page.evaluate
//   - Cerrar la pestaña, devolver el snapshot
//
// Concurrencia controlada por p-limit (default 3 en config).
// ============================================================================

import { chromium } from 'playwright'
import pLimit from 'p-limit'
import config from './config.js'

let browserPromise = null

// Singleton del navegador. La primera llamada lo arranca; las siguientes lo
// reutilizan. Hay un closeBrowser() para apagarlo limpiamente al hacer SIGTERM.
const getBrowser = async () => {
  if (!browserPromise) {
    browserPromise = chromium.launch({
      headless: true,
      args: [
        '--no-sandbox',
        '--disable-setuid-sandbox',
        '--disable-dev-shm-usage',
      ],
    })
  }
  return browserPromise
}

export const closeBrowser = async () => {
  if (!browserPromise) return
  try {
    const b = await browserPromise
    await b.close()
  } catch {
    /* noop */
  }
  browserPromise = null
}

// ──────────────────────────────────────────────────────────────────────────
// Extractor — corre en el contexto del navegador.
// Devuelve un objeto plano serializable con todo lo relevante de la PDP.
//
// IMPORTANTE: este código se serializa y ejecuta dentro de Chromium, así
// que no puede usar imports ni variables del cierre. Sólo APIs del DOM.
// ──────────────────────────────────────────────────────────────────────────
const extractPagePromo = () => {
  const text = (sel) => {
    const el = document.querySelector(sel)
    return el ? el.textContent.trim().replace(/\s+/g, ' ') : null
  }

  const allText = (sel) =>
    Array.from(document.querySelectorAll(sel))
         .map((e) => e.textContent.trim().replace(/\s+/g, ' '))
         .filter(Boolean)

  const parsePrice = (s) => {
    if (!s) return null
    // "$ 89.900" / "COP 89.900" / "MXN 1,299.00" → 89900 / 1299
    const cleaned = s.replace(/[^\d,.\-]/g, '')
    if (!cleaned) return null
    // Heurística: si tiene ',' y '.', el último separador es decimal.
    let normalized = cleaned
    if (cleaned.includes(',') && cleaned.includes('.')) {
      const lastDot   = cleaned.lastIndexOf('.')
      const lastComma = cleaned.lastIndexOf(',')
      if (lastComma > lastDot) {
        normalized = cleaned.replace(/\./g, '').replace(',', '.')
      } else {
        normalized = cleaned.replace(/,/g, '')
      }
    } else if (cleaned.includes(',')) {
      // Sólo comas → asumimos decimal si hay 2 dígitos al final
      normalized = /,\d{1,2}$/.test(cleaned)
        ? cleaned.replace(',', '.')
        : cleaned.replace(/,/g, '')
    }
    const n = parseFloat(normalized)
    return Number.isFinite(n) ? n : null
  }

  // Intentamos varios selectores comunes en lentesplus (cambian con releases).
  const titleEl =
    document.querySelector('h1[itemprop="name"]') ||
    document.querySelector('h1.product-title') ||
    document.querySelector('h1')

  const priceNowRaw =
    text('[data-test="product-price"]') ||
    text('.product-price__current') ||
    text('.price__current') ||
    text('.price-now') ||
    text('[class*="price"][class*="current"]')

  const priceWasRaw =
    text('[data-test="product-price-old"]') ||
    text('.product-price__old') ||
    text('.price__old') ||
    text('.price-was') ||
    text('[class*="price"][class*="old"]')

  const discountBadge =
    text('[data-test="discount-badge"]') ||
    text('.discount-badge') ||
    text('.badge-discount') ||
    text('[class*="discount"][class*="badge"]')

  // Bloques con copy promocional ("Lleva 2 y paga 1", "20% off", etc.)
  const promoBlocks = [
    ...allText('.promo-banner'),
    ...allText('.product-promo'),
    ...allText('[class*="promotion"]'),
    ...allText('[data-test="promo-text"]'),
  ]

  // Cualquier banner/badge fuera del bloque de precio
  const banners = allText('[class*="banner"]')

  const bodyText =
    document.body && document.body.innerText
      ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 8000)
      : ''

  // Detectores genéricos
  const discountPctMatch = bodyText.match(/(\d{1,2})\s*%\s*(off|de\s*descuento|dto|desc)/i)
  const discountPct = discountPctMatch ? parseInt(discountPctMatch[1], 10) : null

  const stockOut =
    /agotado|sin stock|no disponible|out of stock/i.test(bodyText)

  return {
    title:        titleEl ? titleEl.textContent.trim() : null,
    priceNow:     parsePrice(priceNowRaw),
    priceWas:     parsePrice(priceWasRaw),
    priceNowRaw,
    priceWasRaw,
    discountBadge,
    discountPct,
    promoBlocks,
    banners:      banners.slice(0, 10),
    bodyExcerpt:  bodyText.slice(0, 1500),
    stockOut,
    url:          location.href,
    pageTitle:    document.title,
  }
}

// ──────────────────────────────────────────────────────────────────────────
// scrapeSingle — abre una pestaña, espera hidratación, extrae datos.
// ──────────────────────────────────────────────────────────────────────────
export async function scrapeSingle(url, opts = {}) {
  const timeout = opts.timeout ?? config.navTimeout
  const browser = await getBrowser()
  const ctx = await browser.newContext({
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    viewport: { width: 1366, height: 900 },
    locale:   'es-CO',
  })
  const page = await ctx.newPage()

  // Bloqueamos analytics/ads para acelerar — no afectan el DOM del producto.
  await page.route('**/*', (route) => {
    const u = route.request().url()
    if (
      /google-analytics|googletagmanager|facebook\.net|hotjar|clarity|doubleclick|optimizely|segment\.io/.test(u)
    ) return route.abort()
    return route.continue()
  })

  const started = Date.now()
  const result = {
    url,
    ok:           false,
    httpStatus:   null,
    elapsedMs:    0,
    error:        null,
    hydrated:     false,
    data:         null,
  }

  try {
    const response = await page.goto(url, {
      waitUntil: 'domcontentloaded',
      timeout,
    })
    result.httpStatus = response ? response.status() : null

    // Esperar a que aparezca CUALQUIER señal de hidratación: título de
    // producto, precio o badge. Si nada aparece, asumimos que la URL no
    // resuelve a una PDP válida.
    try {
      await page.waitForSelector(
        'h1, [data-test="product-price"], .product-price__current, .price__current',
        { timeout: Math.min(timeout, 15000) }
      )
      result.hydrated = true
    } catch {
      // Sin selector — seguimos, pero marcamos hydrated=false.
      result.hydrated = false
    }

    // Settle delay: los precios y banners se pintan en un segundo render.
    // 800ms es un buen compromiso entre velocidad y completitud.
    await page.waitForTimeout(800)

    // Si quedó algún XHR pendiente, dale una última oportunidad.
    try {
      await page.waitForLoadState('networkidle', { timeout: 5000 })
    } catch { /* noop */ }

    result.data = await page.evaluate(extractPagePromo)
    result.ok   = !!result.data && (result.hydrated || !!result.data.title)
  } catch (err) {
    result.error = err && err.message ? err.message : String(err)
  } finally {
    result.elapsedMs = Date.now() - started
    await page.close().catch(() => {})
    await ctx.close().catch(() => {})
  }

  return result
}

// ──────────────────────────────────────────────────────────────────────────
// scrapeMany — corre N URLs con concurrencia controlada.
//   tasks: [{ id, url, meta }, ...]   meta es opaco, se devuelve tal cual.
//   onProgress(done, total, lastResult) opcional para streamear.
// ──────────────────────────────────────────────────────────────────────────
export async function scrapeMany(tasks = [], opts = {}) {
  const limit = pLimit(opts.concurrency ?? config.concurrency)
  let done = 0
  const total = tasks.length

  const results = await Promise.all(
    tasks.map((t) =>
      limit(async () => {
        const r = await scrapeSingle(t.url, opts)
        done += 1
        const enriched = { id: t.id, meta: t.meta || null, ...r }
        if (typeof opts.onProgress === 'function') {
          try { opts.onProgress(done, total, enriched) } catch { /* noop */ }
        }
        return enriched
      })
    )
  )

  return results
}

// Apaga el navegador al recibir señales — útil en dev con --watch.
process.on('SIGINT',  closeBrowser)
process.on('SIGTERM', closeBrowser)

export default { scrapeSingle, scrapeMany, closeBrowser }
