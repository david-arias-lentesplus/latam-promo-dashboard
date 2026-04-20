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
//
// Los selectores que nos importan en lentesplus.com hoy son:
//   - .productFullDetail-productPrice-mv4        → precio actual / a pagar
//   - .productFullDetail-marked-rX-              → precio tachado (si hay
//                                                  descuento unitario)
//   - .productFullDetail-tierPricingSection-YXC  → caja de promos por volumen
//     (cada opción con su cantidad de cajas y precio total)
//
// El sufijo hasheado de CSS modules cambia entre builds, así que no usamos
// la clase exacta: hacemos match por prefijo con [class*="..."].
// ──────────────────────────────────────────────────────────────────────────
const extractPagePromo = () => {
  // --- util: leer texto de UN selector --------------------------------------
  const text = (sel) => {
    const el = document.querySelector(sel)
    return el ? el.textContent.trim().replace(/\s+/g, ' ') : null
  }
  const allText = (sel) =>
    Array.from(document.querySelectorAll(sel))
         .map((e) => e.textContent.trim().replace(/\s+/g, ' '))
         .filter(Boolean)

  // Parse flexible de precios (LATAM usa '.' como miles y ',' como decimal).
  const parsePrice = (s) => {
    if (!s) return null
    const cleaned = String(s).replace(/[^\d,.\-]/g, '')
    if (!cleaned) return null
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
      normalized = /,\d{1,2}$/.test(cleaned)
        ? cleaned.replace(',', '.')
        : cleaned.replace(/,/g, '')
    }
    const n = parseFloat(normalized)
    return Number.isFinite(n) ? n : null
  }

  // --- selectores principales (con fallback por si cambia el hash) ---------
  const priceNowEl =
    document.querySelector('[class*="productFullDetail-productPrice-"]') ||
    document.querySelector('[class*="productPrice-"]') ||
    document.querySelector('[data-test="product-price"]') ||
    document.querySelector('.price__current')

  const priceMarkedEl =
    document.querySelector('[class*="productFullDetail-marked-"]') ||
    document.querySelector('[class*="marked-"]') ||
    document.querySelector('[class*="price"][class*="old"]')

  const tierSectionEl =
    document.querySelector('[class*="productFullDetail-tierPricingSection-"]') ||
    document.querySelector('[class*="tierPricingSection-"]') ||
    document.querySelector('[class*="tierPricing-"]')

  const priceNowRaw    = priceNowEl    ? priceNowEl.textContent.trim().replace(/\s+/g, ' ') : null
  const priceMarkedRaw = priceMarkedEl ? priceMarkedEl.textContent.trim().replace(/\s+/g, ' ') : null

  const priceNow    = parsePrice(priceNowRaw)
  const priceMarked = parsePrice(priceMarkedRaw)

  // --- Título del producto --------------------------------------------------
  const titleEl =
    document.querySelector('[class*="productFullDetail-productName-"]') ||
    document.querySelector('h1[itemprop="name"]') ||
    document.querySelector('h1.product-title') ||
    document.querySelector('h1')

  // --- Parseo de tiers (promos por volumen) --------------------------------
  //
  // Cada opción dentro de la sección tiene uno o varios números (cantidad de
  // cajas, ej. "4 cajas") y un precio total. Extraemos cada caja/tile de
  // forma tolerante y luego interpretamos.
  //
  // Estructura típica:
  //   .tierPricingSection-YXC
  //     └─ .tier-<hash>               ← cada opción
  //         ├─ .tierQty-<hash>         "4 cajas"
  //         ├─ .tierTotal-<hash>       "$ 239.700"
  //         ├─ .tierUnit-<hash>        "$ 59.925 c/u"
  //         └─ .tierLabel-<hash>       "Lleva 4 paga 3"
  const parseTierTiles = (container) => {
    if (!container) return []
    // Cada hijo directo suele ser una opción, pero por compatibilidad buscamos
    // también nodos con class que contenga "tier" y sean descendientes.
    const tiles = Array.from(
      container.querySelectorAll('[class*="tier"]:not([class*="tierPricing"]):not([class*="tierSection"])')
    )
    // Si no hay tiles anidados, usamos los hijos directos.
    const candidates = tiles.length > 0 ? tiles : Array.from(container.children)

    const seen = new Set()
    const rows = []
    for (const el of candidates) {
      // Evita contar padre + hijos del mismo tile
      if (seen.has(el)) continue
      const ancestors = []
      let a = el.parentElement
      while (a && a !== container) { ancestors.push(a); a = a.parentElement }
      if (ancestors.some((x) => seen.has(x))) continue

      const fullText = (el.textContent || '').replace(/\s+/g, ' ').trim()
      if (!fullText) continue
      // Heurística: un tile válido menciona cantidad (caja/cajas/lente/und)
      // o precio. Si no, lo saltamos.
      const looksLikeTile =
        /cajas?|unidades?|lentes?|und\b|pack|\$/i.test(fullText) &&
        fullText.length < 300
      if (!looksLikeTile) continue

      // Cantidad: primer número antes de "caja(s)" / "lente(s)" / "und"
      const qtyM = fullText.match(/(\d{1,3})\s*(?:cajas?|lentes?|und(?:\.|s)?|pack|unidades?)/i)
      const qty  = qtyM ? parseInt(qtyM[1], 10) : null

      // Precio total: primer monto grande con $
      const totalM = fullText.match(/\$?\s*\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?/)
      const total  = totalM ? parsePrice(totalM[0]) : null

      // Precio unitario: "… c/u" o "… x unidad"
      const unitM  = fullText.match(/(\$?\s*\d[\d.,]*)\s*(?:c\/u|x\s*u(?:nidad|n\.?)|cada)/i)
      const unit   = unitM ? parsePrice(unitM[1]) : null

      // Copy con la etiqueta "lleva/paga" o "% off"
      const copyM  = fullText.match(/(?:lleva|lleve|paga|pague|\d+\s*%\s*(?:off|dto|desc))[^$]{0,80}/i)
      const label  = copyM ? copyM[0].trim() : null

      const selected = /selected|active|checked/i.test(el.className || '')

      rows.push({ qty, total, unit, label, selected, raw: fullText.slice(0, 200) })
      seen.add(el)
    }

    // Deduplicamos por (qty,total) — algunas plantillas repiten nodos.
    const uniq = []
    const keys = new Set()
    for (const r of rows) {
      const k = `${r.qty}-${r.total}`
      if (keys.has(k)) continue
      keys.add(k)
      uniq.push(r)
    }
    return uniq
  }

  const tiers = parseTierTiles(tierSectionEl)

  // --- Copy promocional (banners, etiquetas sueltas) ------------------------
  const promoBlocks = [
    ...allText('[class*="productFullDetail-promo"]'),
    ...allText('[class*="promoBanner"]'),
    ...allText('[class*="promotion"]'),
    ...allText('[data-test="promo-text"]'),
    ...allText('.promo-banner'),
  ]
  const banners = allText('[class*="banner"]').slice(0, 10)

  const bodyText =
    document.body && document.body.innerText
      ? document.body.innerText.replace(/\s+/g, ' ').slice(0, 8000)
      : ''

  const discountBadge =
    text('[data-test="discount-badge"]') ||
    text('[class*="discountBadge"]') ||
    text('.discount-badge')

  const stockOut =
    /agotado|sin stock|no disponible|out of stock/i.test(bodyText)

  return {
    title:          titleEl ? titleEl.textContent.trim() : null,
    // ── Precios del bloque principal ─────────────────────────────────────
    priceNow,          // precio que está pagando actualmente
    priceMarked,       // precio tachado (si existe)
    priceNowRaw,
    priceMarkedRaw,
    // Compat hacia atrás (clasificador viejo)
    priceWas:      priceMarked,
    priceWasRaw:   priceMarkedRaw,
    // ── Sección de promos por volumen ────────────────────────────────────
    tiers,             // array de opciones con { qty, total, unit, label, selected }
    hasTierSection: !!tierSectionEl,
    // ── Copy / banners ───────────────────────────────────────────────────
    discountBadge,
    promoBlocks,
    banners,
    bodyExcerpt:   bodyText.slice(0, 1500),
    stockOut,
    url:           location.href,
    pageTitle:     document.title,
  }
}

// ──────────────────────────────────────────────────────────────────────────
// Defaults para rellenar la receta. Son los valores que el usuario pidió
// seleccionar por default cuando el producto los exige (lentes de
// contacto graduados: astigmatismo, multifocal, etc.).
//
// Cambiar estos defaults no debería requerir tocar nada más.
// ──────────────────────────────────────────────────────────────────────────
const PRESCRIPTION_DEFAULTS = [
  { selector: '#select-Poder\\(Esfera\\)-izq',  value: '-0.25', label: 'Esfera' },
  { selector: '#select-Cilindro\\(Cyl\\)-izq',  value: '-0.75', label: 'Cilindro' },
  { selector: '#select-Eje\\(Axis\\)-izq',      value: '50',    label: 'Eje' },
  { selector: '#select-Adición\\(Add\\)-izq',   value: '1.50',  label: 'Adición' },
  { selector: '#select-Dominance\\(Dom\\)-izq', value: 'N',     label: 'Dominance' },
]

// Helper: abre el select (dropdown custom) si existe, busca la opción con el
// value pedido en el panel emergente y la clickea. Si no se puede clickear,
// cae a un <select> nativo con el mismo id. Devuelve diagnóstico.
const pickFromCustomSelect = async (page, selector, value, label) => {
  // ¿Existe el botón del dropdown?
  const btn = await page.$(selector)
  if (!btn) return { label, skipped: true, reason: 'no-button' }

  // Intento 1: dropdown custom — click en el botón y después en la opción.
  try {
    await btn.click({ timeout: 2000 })
    // La opción aparece en un popover con texto exacto al valor.
    // Probamos varias formas: [role=option][data-value=...], li con texto, etc.
    const optionXPath = `xpath=//li[normalize-space(.)=${JSON.stringify(value)}] | //*[@role="option"][normalize-space(.)=${JSON.stringify(value)}] | //button[normalize-space(.)=${JSON.stringify(value)}] | //div[normalize-space(.)=${JSON.stringify(value)}][@role]`
    const opt = await page.waitForSelector(optionXPath, { timeout: 2500 }).catch(() => null)
    if (opt) {
      await opt.click({ timeout: 2000 })
      return { label, ok: true, via: 'custom-dropdown' }
    }
  } catch { /* cae al fallback */ }

  // Intento 2: <select> nativo.
  try {
    const nativeSelectSel = selector.replace(/^#/, 'select#')
    const native = await page.$(nativeSelectSel)
    if (native) {
      await native.selectOption({ label: value }).catch(() => native.selectOption(value))
      return { label, ok: true, via: 'native-select' }
    }
  } catch { /* noop */ }

  // Intento 3: forzar click por JS en un elemento con data-value.
  try {
    const clicked = await page.evaluate(({ sel, val }) => {
      const btn = document.querySelector(sel.replace(/\\/g, ''))
      if (btn) btn.click()
      // Espera 200ms en JS puro no es confiable aquí — el caller ya ha
      // reintentado; buscamos directamente la opción visible.
      const opts = Array.from(document.querySelectorAll('[role="option"], li, [data-value]'))
      for (const o of opts) {
        const t = (o.textContent || '').trim()
        const dv = o.getAttribute('data-value') || ''
        if (t === val || dv === val) { o.click(); return true }
      }
      return false
    }, { sel: selector, val: value })
    if (clicked) return { label, ok: true, via: 'js-click' }
  } catch { /* noop */ }

  return { label, ok: false, reason: 'not-interactable' }
}

// Helper: sumar cajas haciendo click en el botón "+". Intenta localizarlo
// por varios selectores típicos del sitio. Se detiene cuando la cantidad
// visible llega a `target` (o cuando la iteración deja de subir).
const incrementQtyTo = async (page, target) => {
  if (!Number.isFinite(target) || target <= 1) return { ok: true, qty: 1, clicks: 0 }
  // Selector del botón "+": probamos varias opciones.
  const plusSel =
    '[class*="productFullDetail-plusButton"], [data-test="qty-plus"], button[aria-label*="increment" i], button[aria-label*="aumentar" i], button[class*="plus"]'
  // Selector del número visible:
  const qtyInputSel =
    'input[name="quantity"], input[class*="quantity"], input[class*="qty"], [data-test="qty-input"]'

  const readQty = async () => {
    return page.evaluate((sel) => {
      const el = document.querySelector(sel)
      if (!el) return null
      const v = el.value ?? el.textContent
      const n = parseInt(String(v).replace(/[^\d]/g, ''), 10)
      return Number.isFinite(n) ? n : null
    }, qtyInputSel)
  }

  const btn = await page.$(plusSel)
  if (!btn) {
    // Intento final: input[type=number] con setter programático.
    try {
      await page.evaluate(
        ({ sel, n }) => {
          const el = document.querySelector(sel)
          if (!el) return false
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
          setter?.call(el, String(n))
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        },
        { sel: qtyInputSel, n: target },
      )
      await page.waitForTimeout(200)
      const q = await readQty()
      return { ok: q === target, qty: q, clicks: 0, via: 'programmatic' }
    } catch {
      return { ok: false, reason: 'no-plus-button' }
    }
  }

  let clicks = 0
  let last = (await readQty()) ?? 1
  while (last < target && clicks < target + 3) {
    try { await btn.click({ timeout: 1500 }) }
    catch {
      // Si el botón se desmonta/redibuja, reintenta consultando de nuevo.
      const b2 = await page.$(plusSel)
      if (!b2) break
      await b2.click({ timeout: 1500 }).catch(() => {})
    }
    clicks += 1
    await page.waitForTimeout(150)
    const q = await readQty()
    if (q == null || q === last) {
      // Sin progreso: no tiene sentido seguir clickeando al infinito.
      if (clicks > target + 2) break
    } else {
      last = q
    }
  }
  return { ok: last === target, qty: last, clicks, via: 'plus-click' }
}

// Extrae los números del resumen del carrito.
const extractCartSummary = () => {
  const text = (sel) => {
    const el = document.querySelector(sel)
    return el ? el.textContent.trim().replace(/\s+/g, ' ') : null
  }
  const parsePrice = (s) => {
    if (!s) return null
    const cleaned = String(s).replace(/[^\d,.\-]/g, '')
    if (!cleaned) return null
    let normalized = cleaned
    if (cleaned.includes(',') && cleaned.includes('.')) {
      const lastDot = cleaned.lastIndexOf('.')
      const lastComma = cleaned.lastIndexOf(',')
      if (lastComma > lastDot) normalized = cleaned.replace(/\./g, '').replace(',', '.')
      else normalized = cleaned.replace(/,/g, '')
    } else if (cleaned.includes(',')) {
      normalized = /,\d{1,2}$/.test(cleaned) ? cleaned.replace(',', '.') : cleaned.replace(/,/g, '')
    }
    const n = parseFloat(normalized)
    return Number.isFinite(n) ? n : null
  }

  // Selectores pedidos por el usuario, con fallback por prefijo de clase
  // (porque CSS modules cambia el sufijo hasheado entre builds).
  const subtotalRaw = text('.priceSummary-subtotalPrice-Wdl')         || text('[class*="priceSummary-subtotalPrice"]')
  const discountRaw = text('.priceSummary-discountQuantity-n4c')      || text('[class*="priceSummary-discountQuantity"]')
  const taxRaw      = text('.priceSummary-taxQuantity-C2O')           || text('[class*="priceSummary-taxQuantity"]')
  const totalRaw    = text('.priceSummary-totalPrice-1Dx')            || text('[class*="priceSummary-totalPrice"]')

  return {
    subtotal:    parsePrice(subtotalRaw),
    discount:    parsePrice(discountRaw),
    tax:         parsePrice(taxRaw),
    total:       parsePrice(totalRaw),
    subtotalRaw, discountRaw, taxRaw, totalRaw,
    cartUrl:     location.href,
  }
}

// ──────────────────────────────────────────────────────────────────────────
// scrapeSingle — abre una pestaña, espera hidratación, extrae datos.
//
// Nota sobre incógnito: browser.newContext() crea un contexto completamente
// aislado (sin cookies, localStorage ni caché compartidos con otras sesiones),
// que es el equivalente a una ventana de incógnito. Como el sitio guarda el
// carrito en el navegador, esto nos garantiza un carrito vacío por cada run.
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
    // incógnito puro: sin storageState — arranca limpio cada vez.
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
        'h1, [class*="productFullDetail-productPrice-"], [data-test="product-price"], .price__current',
        { timeout: Math.min(timeout, 15000) }
      )
      result.hydrated = true
    } catch {
      result.hydrated = false
    }

    // Settle delay: los precios y banners se pintan en un segundo render.
    await page.waitForTimeout(800)
    try {
      await page.waitForLoadState('networkidle', { timeout: 5000 })
    } catch { /* noop */ }

    // 1) Primera extracción — estado "por defecto" de la PDP.
    result.data = await page.evaluate(extractPagePromo)

    // 2) Si nos pidieron validar una promo de volumen ("lleve X pague Y"),
    //    intentamos hacer click en la opción de X cajas y re-extraer.
    //    Esto nos da priceNow/priceMarked actualizados al tier correcto.
    if (opts.selectTierQty && Number.isFinite(opts.selectTierQty)) {
      try {
        const clicked = await page.evaluate((qty) => {
          const section =
            document.querySelector('[class*="productFullDetail-tierPricingSection-"]') ||
            document.querySelector('[class*="tierPricingSection-"]')
          if (!section) return false
          const tiles = Array.from(
            section.querySelectorAll('[class*="tier"]:not([class*="tierPricing"]):not([class*="tierSection"])')
          )
          const candidates = tiles.length > 0 ? tiles : Array.from(section.children)
          for (const el of candidates) {
            const txt = (el.textContent || '').trim()
            // ¿Este tile representa la cantidad buscada?
            const qm = txt.match(/(\d{1,3})\s*(?:cajas?|unidades?|lentes?|pack)/i)
            if (qm && parseInt(qm[1], 10) === qty) {
              el.click()
              // Dispara change/input por si es un <input type=radio>
              const radio = el.querySelector('input[type="radio"], input[type="checkbox"]')
              if (radio) {
                radio.click()
                radio.dispatchEvent(new Event('change', { bubbles: true }))
              }
              return true
            }
          }
          return false
        }, opts.selectTierQty)
        if (clicked) {
          // Dar tiempo a que el precio se actualice
          await page.waitForTimeout(600)
          const dataAfter = await page.evaluate(extractPagePromo)
          result.data = {
            ...result.data,
            // priceNow del tier activo + tiers con `selected` actualizado
            priceNow:    dataAfter.priceNow,
            priceMarked: dataAfter.priceMarked,
            priceNowRaw: dataAfter.priceNowRaw,
            priceMarkedRaw: dataAfter.priceMarkedRaw,
            priceWas:    dataAfter.priceMarked,
            priceWasRaw: dataAfter.priceMarkedRaw,
            tiers:       dataAfter.tiers,
            selectedTierQty: opts.selectTierQty,
          }
        }
      } catch (err) {
        // No bloqueamos el scrape por no poder clickear; queda data sin tier.
        result.data = { ...(result.data || {}), tierClickError: err?.message || String(err) }
      }
    }

    // 3) Flujo de CARRITO — para promos que requieren simular compra
    //    (Tier Price, Obsequios, Pack). Llena la receta, ajusta cantidad,
    //    agrega al carrito y lee el resumen del carrito.
    if (opts.cartFlow) {
      const cart = {
        ok:               false,
        prescriptionFill: [],
        quantity:         null,
        addedToCart:      false,
        summary:          null,
        reasons:          [],
      }
      try {
        // 3.1. Llenar campos de receta cuando existen.
        for (const f of PRESCRIPTION_DEFAULTS) {
          const info = await pickFromCustomSelect(page, f.selector, f.value, f.label)
          cart.prescriptionFill.push(info)
          if (info.ok) await page.waitForTimeout(150)
        }

        // 3.2. Subir cantidad con el botón "+" hasta qtyTarget.
        const qtyTarget = Number.isFinite(opts.qtyTarget) ? opts.qtyTarget : 1
        const qtyRes = await incrementQtyTo(page, qtyTarget)
        cart.quantity = qtyRes
        if (!qtyRes.ok) {
          cart.reasons.push(`No se pudo ajustar la cantidad a ${qtyTarget} cajas (qued\u00f3 en ${qtyRes.qty ?? '—'}).`)
        }

        // 3.3. Click en "Agregar al carrito".
        const addBtnSel = '.productFullDetail-button-mgZ, [class*="productFullDetail-button-"]'
        const addBtn = await page.$(addBtnSel)
        if (!addBtn) {
          cart.reasons.push('No se encontró el botón "Agregar al carrito" en la ficha.')
        } else {
          try {
            await Promise.all([
              page.waitForLoadState('networkidle', { timeout: 8000 }).catch(() => {}),
              addBtn.click({ timeout: 3000 }),
            ])
            cart.addedToCart = true
          } catch (err) {
            cart.reasons.push(`Fallo al hacer click en "Agregar al carrito": ${err?.message || err}.`)
          }
        }

        // 3.4. Navegar al carrito.
        if (cart.addedToCart) {
          try {
            const origin = new URL(url).origin
            await page.goto(origin + '/cart', { waitUntil: 'domcontentloaded', timeout })
            // Esperar el resumen (uno cualquiera de los 4 campos).
            await page.waitForSelector(
              '[class*="priceSummary-totalPrice"], [class*="priceSummary-subtotalPrice"]',
              { timeout: 15000 }
            ).catch(() => {})
            await page.waitForTimeout(500)
            cart.summary = await page.evaluate(extractCartSummary)
          } catch (err) {
            cart.reasons.push(`No se pudo abrir el carrito: ${err?.message || err}.`)
          }
        }

        cart.ok = !!(cart.summary && cart.summary.total)
        result.data = { ...(result.data || {}), cart }
      } catch (err) {
        cart.reasons.push(`Flujo de carrito abortado: ${err?.message || err}.`)
        result.data = { ...(result.data || {}), cart }
      }
    }

    result.ok = !!result.data && (result.hydrated || !!result.data.title)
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
        // Mergear opts globales con campos específicos del task (ej.
        // selectTierQty para volumen, cartFlow/qtyTarget para tier/pack/obsequios).
        const perTaskOpts = { ...opts }
        if (t.selectTierQty)             perTaskOpts.selectTierQty = t.selectTierQty
        if (t.cartFlow)                  perTaskOpts.cartFlow      = true
        if (Number.isFinite(t.qtyTarget)) perTaskOpts.qtyTarget    = t.qtyTarget
        const r = await scrapeSingle(t.url, perTaskOpts)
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
