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
import fs from 'node:fs/promises'
import path from 'node:path'
import { fileURLToPath } from 'node:url'
import config from './config.js'

// Carpeta donde guardamos screenshots de debug del flujo de carrito.
// Se accede desde el frontend vía /debug/cart/<file>.png.
const __filename = fileURLToPath(import.meta.url)
const __dirname  = path.dirname(__filename)
export const DEBUG_DIR = path.resolve(__dirname, '..', 'data', 'debug-cart')
await fs.mkdir(DEBUG_DIR, { recursive: true }).catch(() => {})

// Borra TODOS los PNG de runs anteriores. La carpeta de debug se satura
// rápido cuando se corren muchos debuggings seguidos, así que el endpoint
// /api/scrap/debug llama a esto antes de empezar un nuevo run para dejar
// SÓLO las imágenes del último debug.
//
// El borrado es best-effort: errores individuales no tiran el run.
export const clearDebugDir = async () => {
  try {
    const entries = await fs.readdir(DEBUG_DIR)
    await Promise.all(
      entries
        .filter((f) => /\.(png|jpg|jpeg|webp|webm|mp4)$/i.test(f))
        .map((f) => fs.unlink(path.join(DEBUG_DIR, f)).catch(() => {}))
    )
  } catch {
    // La carpeta puede no existir aún — no es un error.
  }
}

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
// `fieldId` es el id visible del trigger en el DOM (SIN prefijo `select-`).
// Ejemplo real: <div id="Poder(Esfera)-izq"> … al clickearlo el sitio
// inyecta un div.selectCustom-wrapperAllOptions-XXX con una tabla de <td>
// que son las opciones.
//
// Cambiar estos defaults no debería requerir tocar nada más.
// ──────────────────────────────────────────────────────────────────────────
const PRESCRIPTION_DEFAULTS = [
  { fieldId: 'Poder(Esfera)-izq',  value: '-0.25', label: 'Esfera' },
  { fieldId: 'Cilindro(Cyl)-izq',  value: '-0.75', label: 'Cilindro' },
  { fieldId: 'Eje(Axis)-izq',      value: '50',    label: 'Eje' },
  { fieldId: 'Adición(Add)-izq',   value: '1.50',  label: 'Adición' },
  { fieldId: 'Dominance(Dom)-izq', value: 'N',     label: 'Dominance' },
]

// Texto placeholder — si el trigger del custom-select todavía lo muestra
// significa que el usuario (o el scraper) no eligió nada y el botón
// "Agregar al carrito" queda deshabilitado. Lo detectamos por texto
// normalizado para evitar problemas con mayúsculas/acentos.
const isPlaceholderValue = (text) => {
  if (text == null) return true
  const t = String(text).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim()
  return (
    t === ''
    || t === 'elegir'
    || t === 'seleccionar'
    || t === 'seleccione'
    || t.startsWith('elegir')
    || t.startsWith('seleccion')
    || t === '--'
  )
}

// Escapa los caracteres que en CSS tienen significado especial dentro de un
// id. Usado para armar `#Poder\(Esfera\)-izq` a partir del id crudo.
const cssEscape = (s) =>
  String(s).replace(/([\(\)\[\]\\:!'"\.\+\*\?<=>~,;|&@#^$/\s])/g, '\\$1')

// Slug corto para nombrar archivos de screenshot por campo.
const slugify = (s) =>
  String(s).toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 32)

// Normaliza valores numéricos del dropdown para comparar textos.
// Convierte "−0,25" / " -0.25 " / "-0.25" todos a "-0.25".
const normDropdownText = (x) =>
  String(x == null ? '' : x)
    .replace(/\s+/g, '')
    .replace(/[\u2212\u2012\u2013\u2014]/g, '-') // minus/en-dash → hyphen
    .replace(/,/g, '.')
    .trim()

// Helper: abre el select custom del sitio, clickea la opción <td> cuyo texto
// coincida con `value`, y cae a un <select> nativo si existe.
//
// El sitio (lentesplus.com) usa un dropdown custom que funciona así:
//   1. El trigger es un elemento con id `Poder(Esfera)-izq` (o similar).
//      NO es un <select>: es un <div> clickeable.
//   2. Al hacer click, el sitio INYECTA un nuevo div con clase
//      `selectCustom-wrapperAllOptions-XXX` (sufijo hasheado de CSS Modules).
//   3. Dentro de ese wrapper hay una `<table><tbody><tr><td>…</td>…</table>`
//      donde cada `td` es una opción. El texto del `td` es el valor visible
//      (ej. "-0.25", "50", "N").
//   4. Al clickear el td, el wrapper desaparece y el trigger muestra el
//      valor elegido. Sólo entonces se habilita "Agregar al carrito".
//
// Intentos en orden:
//   a) Click en trigger → esperar wrapper → click td por texto.
//   b) Si no hay wrapper: buscar table/tr/td dentro del propio trigger.
//   c) Fallback a <select> nativo (por si el tema cambia).
//
// Emite snapshots por campo si `snap` está disponible.
const pickFromCustomSelect = async (page, field, { snap } = {}) => {
  const { fieldId, value, label } = field
  const idSel           = '#' + cssEscape(fieldId)
  const idSelPrefixed   = '#select-' + cssEscape(fieldId)
  const labelSlug       = slugify(label || fieldId)

  // a) Localizar el trigger — probamos id crudo, con prefijo `select-`, y
  //    cualquier elemento con data-test que referencie el fieldId.
  let trigger = null
  let triggerSel = null
  for (const s of [idSel, idSelPrefixed]) {
    const el = await page.$(s).catch(() => null)
    if (el) { trigger = el; triggerSel = s; break }
  }
  if (!trigger) {
    // Última chance: buscar por atributo que contenga el fieldId.
    const loose = await page.$(`[id*=${JSON.stringify(fieldId)}]`).catch(() => null)
    if (loose) { trigger = loose; triggerSel = `[id*="${fieldId}"]` }
  }
  if (!trigger) return { label, skipped: true, reason: 'no-trigger', fieldId }

  // Snapshot ANTES de abrir — útil para ver si el campo es opcional o ya
  // tiene un valor seleccionado.
  if (snap) await snap(`01-receta-${labelSlug}-closed`, `${label}: dropdown cerrado (antes de abrir)`)

  // Traer a la vista (algunos triggers quedan bajo el fold).
  await trigger.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {})

  // b) Click para abrir el dropdown. Usamos `.click()` primero; si Playwright
  //    no puede (elemento oculto, etc.) hacemos click por JS.
  let opened = false
  try {
    await trigger.click({ timeout: 2000 })
    opened = true
  } catch {
    try {
      await page.evaluate((sel) => {
        const el = document.querySelector(sel)
        if (el) {
          el.scrollIntoView({ block: 'center' })
          el.click()
          // A veces el handler escucha en el hijo directo (ícono/caret).
          const inner = el.querySelector('[class*="selectCustom-trigger"], [class*="selectCustom-input"], [class*="select__control"]')
          if (inner) inner.click()
        }
      }, triggerSel)
      opened = true
    } catch { /* seguirá al fallback */ }
  }

  // Esperar que aparezca el wrapper dinámico de opciones.
  const WRAPPER_SEL = '[class*="selectCustom-wrapperAllOptions-"], [class*="selectCustom-wrapperAllOptions"], [class*="wrapperAllOptions-"]'
  const wrapperHandle = opened
    ? await page.waitForSelector(WRAPPER_SEL, { timeout: 2000, state: 'attached' }).catch(() => null)
    : null

  if (snap) {
    await snap(
      `01-receta-${labelSlug}-open`,
      wrapperHandle
        ? `${label}: dropdown abierto (wrapperAllOptions visible)`
        : `${label}: no se pudo abrir el dropdown — sin wrapperAllOptions`,
    )
  }

  // c) Click en el td cuyo texto matchee `value`. Buscamos con normalización
  //    (espacios, signos minus unicode, coma/punto decimal).
  //
  //    IMPORTANTE (ABR-26): el click se hace con `page.mouse` (mouse REAL)
  //    sobre las coordenadas del td, NO con `o.click()` dentro de evaluate.
  //
  //    Motivo: el custom-select de PWA Studio escucha `onMouseDown` en las
  //    opciones (patrón común en React para preservar foco). Un `.click()`
  //    sintético dispara `click` pero NO `mousedown`, así que el handler
  //    onMouseDown nunca corre → el estado interno del form queda SIN la
  //    selección, aunque el texto visible del trigger cambie. Resultado:
  //    la mutación `addProductsToCart` va sin `selected_options` válidos y
  //    el backend devuelve 200 + carrito vacío.
  //
  //    Al usar `page.mouse.move/down/up` Playwright dispara la secuencia
  //    completa (`pointermove → pointerdown → mousedown → pointerup →
  //    mouseup → click`) igual que un humano moviendo el cursor.
  if (wrapperHandle) {
    // Fase 1 (dentro del browser): localizar el td matching y marcarlo
    // con un id provisional, devolvemos su boundingBox.
    const located = await page.evaluate(({ val }) => {
      const norm = (x) => String(x == null ? '' : x)
        .replace(/\s+/g, '')
        .replace(/[\u2212\u2012\u2013\u2014]/g, '-')
        .replace(/,/g, '.')
        .trim()
      const target = norm(val)

      // Preferencia: el último wrapper inyectado (si hay varios abiertos, por
      // algún motivo el más reciente es el que corresponde al último click).
      const wrappers = Array.from(document.querySelectorAll(
        '[class*="selectCustom-wrapperAllOptions-"], [class*="wrapperAllOptions-"]'
      ))
      const root = wrappers[wrappers.length - 1]
      if (!root) return { ok: false, reason: 'no-wrapper-in-dom' }

      const tds = Array.from(root.querySelectorAll('td'))
      const options = tds.length
        ? tds
        : Array.from(root.querySelectorAll('li, [role="option"], [data-value], div'))

      const sample = options.slice(0, 30).map((o) => (o.textContent || '').trim().slice(0, 20))
      for (const o of options) {
        const t = norm(o.textContent || '')
        const dv = norm(o.getAttribute?.('data-value') || '')
        if (t === target || dv === target) {
          o.scrollIntoView?.({ block: 'center' })
          const rect = o.getBoundingClientRect()
          // Etiqueta temporal para que, si algo cambia entre esta función y
          // la siguiente (navegación, cierre), podamos re-localizar el mismo
          // nodo desde Node via data-attr.
          o.setAttribute('data-scraper-pick', '1')
          return {
            ok: true,
            via: tds.length ? 'custom-td' : 'custom-option',
            text: (o.textContent || '').trim(),
            samples: sample,
            bbox: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
          }
        }
      }
      return { ok: false, reason: 'option-not-matched', samples: sample }
    }, { val: value }).catch((err) => ({ ok: false, reason: 'evaluate-failed', error: err?.message || String(err) }))

    // Fase 2 (desde Node): mouse real sobre las coords del td. Si el
    // click real falla o cambia el DOM, caemos a un `o.click()` sintético
    // como safety net.
    let picked = located
    if (located?.ok && located.bbox && located.bbox.w > 0 && located.bbox.h > 0) {
      const { x, y, w, h } = located.bbox
      const cx = x + w / 2
      const cy = y + h / 2
      try {
        // Pequeña pausa para que PWA Studio registre el hover (onMouseEnter).
        await page.mouse.move(cx - 20, cy - 8, { steps: 4 })
        await page.waitForTimeout(60)
        await page.mouse.move(cx, cy, { steps: 6 })
        await page.waitForTimeout(80)
        // Secuencia completa: pointerdown/mousedown → pointerup/mouseup → click.
        await page.mouse.down()
        await page.waitForTimeout(70)
        await page.mouse.up()
      } catch (err) {
        // Si mouse real fallara (raro — con bbox válido siempre debería andar),
        // usamos un fallback JS para no dejar el flujo atascado.
        picked = {
          ok: false,
          reason: 'mouse-real-threw',
          error: err?.message || String(err),
          fallbackSource: located,
        }
        try {
          const jsClicked = await page.evaluate(() => {
            const el = document.querySelector('[data-scraper-pick="1"]')
            if (!el) return false
            el.click()
            return true
          })
          if (jsClicked) picked = { ...located, ok: true, via: `${located.via}-js-fallback` }
        } catch { /* noop */ }
      }
      // Limpiamos el marker para no ensuciar el DOM en intentos siguientes.
      try {
        await page.evaluate(() => {
          document.querySelectorAll('[data-scraper-pick="1"]').forEach((el) => el.removeAttribute('data-scraper-pick'))
        })
      } catch { /* noop */ }
    }

    if (snap) {
      await snap(
        `01-receta-${labelSlug}-after`,
        picked?.ok
          ? `${label}: seleccionado "${picked.text}" (target=${value})`
          : `${label}: no se pudo seleccionar (${picked?.reason || 'unknown'})`,
      )
    }

    if (picked?.ok) {
      // Dar un tick para que el UI cierre el dropdown y valide el estado.
      await page.waitForTimeout(150)
      return { label, ok: true, via: picked.via, text: picked.text, fieldId }
    }

    // Si llegamos acá con wrapper abierto pero sin match, cerramos el
    // dropdown con un Escape para no dejar el overlay tapando otros clicks.
    await page.keyboard.press('Escape').catch(() => {})

    // Fallback a <select> nativo antes de rendirnos.
  }

  // d) Fallback: <select> nativo (si el tema cambiara).
  try {
    for (const nat of [`select#${cssEscape(fieldId)}`, `select#select-${cssEscape(fieldId)}`]) {
      const native = await page.$(nat).catch(() => null)
      if (native) {
        const picked = await native.selectOption(value).catch(async () => {
          return await native.selectOption({ label: String(value) }).catch(() => null)
        })
        if (picked) return { label, ok: true, via: 'native-select', fieldId }
      }
    }
  } catch { /* noop */ }

  // e) Último recurso — click por JS directo sobre cualquier td/opcion cuyo
  //    texto coincida, sin importar el wrapper (puede que el popover sea un
  //    portal adjunto al body).
  try {
    const clicked = await page.evaluate(({ val }) => {
      const norm = (x) => String(x == null ? '' : x)
        .replace(/\s+/g, '')
        .replace(/[\u2212\u2012\u2013\u2014]/g, '-')
        .replace(/,/g, '.')
        .trim()
      const target = norm(val)
      const candidates = Array.from(document.querySelectorAll(
        '[class*="selectCustom-wrapperAllOptions-"] td, ' +
        '[class*="wrapperAllOptions-"] td, ' +
        '[role="listbox"] li, [role="option"], li[data-value], [data-value]'
      ))
      for (const o of candidates) {
        const t = norm(o.textContent || '')
        const dv = norm(o.getAttribute?.('data-value') || '')
        if (t === target || dv === target) { o.click(); return true }
      }
      return false
    }, { val: value })
    if (clicked) {
      if (snap) await snap(`01-receta-${labelSlug}-after`, `${label}: seleccionado via JS-fallback (target=${value})`)
      return { label, ok: true, via: 'js-click', fieldId }
    }
  } catch { /* noop */ }

  return { label, ok: false, reason: 'not-interactable', fieldId }
}

// Lee el texto visible actualmente mostrado por el trigger de un custom-select.
// Esto es lo que el sitio considera "el valor seleccionado": si dice "Elegir"
// o está vacío, el botón Agregar al carrito queda deshabilitado.
const readSelectTriggerText = async (page, fieldId) => {
  return await page.evaluate((id) => {
    const idSel      = '#' + id.replace(/([\(\)\[\]\\:!'"\.\+\*\?<=>~,;|&@#^$/\s])/g, '\\$1')
    const prefixed   = '#select-' + id.replace(/([\(\)\[\]\\:!'"\.\+\*\?<=>~,;|&@#^$/\s])/g, '\\$1')
    let el = document.querySelector(idSel) || document.querySelector(prefixed)
    if (!el) {
      // Last-resort loose lookup.
      const loose = Array.from(document.querySelectorAll('[id*="' + id.split('(')[0] + '"]'))
      el = loose.find((x) => x.id && x.id.includes(id)) || loose[0] || null
    }
    if (!el) return null
    // Buscamos el sub-elemento que lleva el valor dentro del trigger. PWA
    // Studio lo pone en un span dentro del div, pero cualquiera de estos suele
    // reflejar el estado visible.
    const inner =
      el.querySelector('[class*="selectCustom-customInputName"]') ||
      el.querySelector('[class*="selectCustom-trigger"]') ||
      el.querySelector('[class*="selectCustom-input"]') ||
      el.querySelector('[class*="customSelect-customInputName"]') ||
      el
    return (inner.innerText || inner.textContent || '').trim().slice(0, 120)
  }, fieldId).catch(() => null)
}

// Fallback independiente de ids: busca TODO botón (o div clickeable con
// rol de trigger) cuyo texto visible sea "Elegir" / placeholder y lo
// llena con el PRIMER td disponible del wrapper de opciones. Está pensado
// como red de seguridad cuando nuestros `PRESCRIPTION_DEFAULTS` no
// cubren todos los campos (p.ej. productos con campos extra que no
// mapeamos por id) o cuando los valores por defecto no existen en la
// lista (el primer td siempre existe).
//
// Corresponde literalmente al pedido del usuario:
//   · trigger: /html/body/.../div/button  (texto = "Elegir")
//   · valor:   /html/body/.../div/div/div/table/tbody/tr[1]/td[1]
//
// Se ejecuta en loop hasta que no queden botones con placeholder o se
// agoten los `maxPasses` (evita loop infinito si algo raro pasa).
const fillAllElegirButtons = async (page, { snap, maxPasses = 6 } = {}) => {
  const results = []
  let totalFilled = 0

  for (let pass = 0; pass < maxPasses; pass++) {
    // Ubicamos el primer trigger que aún muestra placeholder. Buscamos en
    // el formulario de PDP (section > div > button) sin depender de ids —
    // el usuario indicó que la estructura es div.../button.
    const trigger = await page.evaluate(() => {
      const norm = (x) => String(x == null ? '' : x).toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ').trim()
      const isPh = (t) => {
        const n = norm(t)
        return (
          n === '' || n === 'elegir' || n === 'seleccionar' ||
          n === 'seleccione' || n.startsWith('elegir') ||
          n.startsWith('seleccion') || n === '--'
        )
      }
      // Cualquier <button> dentro de un <form> cuyo texto (trim) sea
      // placeholder. Preferimos los que están dentro de <section>.
      const buttons = Array.from(document.querySelectorAll(
        'form section button, form button'
      ))
      for (const b of buttons) {
        // Descartamos botones de add-to-cart / compartir / wishlist:
        // miramos el texto ignorando íconos.
        const txt = (b.innerText || b.textContent || '').trim()
        if (!isPh(txt)) continue
        // Marcamos el botón para poder ubicarlo de nuevo desde Node.
        b.setAttribute('data-scraper-elegir', '1')
        // Ancla en el DOM para scroll y click.
        return {
          text: txt.slice(0, 40),
          tag:  b.tagName.toLowerCase(),
        }
      }
      // No quedan botones placeholder.
      return null
    }).catch(() => null)

    if (!trigger) break

    // Clickeamos el botón marcado y esperamos la tabla de opciones. Si en
    // vez de table aparece un wrapper custom-select, aún sirve: buscamos
    // el primer td o primer opción.
    try {
      await page.click('[data-scraper-elegir="1"]', { timeout: 2500 })
    } catch {
      try {
        await page.evaluate(() => {
          const b = document.querySelector('[data-scraper-elegir="1"]')
          if (b) { b.scrollIntoView({ block: 'center' }); b.click() }
        })
      } catch { /* noop */ }
    }

    // Esperamos a que aparezca una tabla/listbox asociada. El sitio
    // normalmente inyecta: `div > div > div > table > tbody > tr > td`
    // según la XPath que nos dio David.
    const TABLE_SEL =
      '[data-scraper-elegir="1"] ~ div table tbody tr td, ' +
      '[data-scraper-elegir="1"] + div table tbody tr td, ' +
      '[class*="wrapperAllOptions"] table tbody tr td, ' +
      '[class*="wrapperAllOptions"] td, ' +
      '[role="listbox"] [role="option"]'
    const firstOption = await page
      .waitForSelector(TABLE_SEL, { timeout: 2500, state: 'attached' })
      .catch(() => null)

    if (snap) {
      await snap(
        `01-receta-elegir-pass${pass + 1}-open`,
        `Pass ${pass + 1}: trigger "Elegir" abierto ("${trigger.text}")` +
        (firstOption ? ' — opciones visibles' : ' — SIN opciones visibles'),
      )
    }

    if (!firstOption) {
      // No hay tabla de opciones; desmarcamos el trigger y seguimos con
      // los otros.
      await page.evaluate(() => {
        const b = document.querySelector('[data-scraper-elegir="1"]')
        if (b) b.removeAttribute('data-scraper-elegir')
      }).catch(() => {})
      results.push({ pass: pass + 1, ok: false, reason: 'no-options', text: trigger.text })
      continue
    }

    // Click JS-forzado sobre el primer td/option.
    const picked = await page.evaluate(() => {
      const cand = document.querySelector(
        '[class*="wrapperAllOptions"] table tbody tr td, ' +
        '[class*="wrapperAllOptions"] td, ' +
        '[role="listbox"] [role="option"]'
      )
      if (!cand) return null
      cand.scrollIntoView?.({ block: 'center' })
      cand.click()
      return (cand.innerText || cand.textContent || '').trim().slice(0, 40)
    }).catch(() => null)

    // Limpiamos la marca para el siguiente pass.
    await page.evaluate(() => {
      const b = document.querySelector('[data-scraper-elegir="1"]')
      if (b) b.removeAttribute('data-scraper-elegir')
    }).catch(() => {})

    if (snap) {
      await snap(
        `01-receta-elegir-pass${pass + 1}-after`,
        picked
          ? `Pass ${pass + 1}: seleccionado primer td "${picked}"`
          : `Pass ${pass + 1}: no se pudo clickear el primer td`,
      )
    }

    results.push({
      pass:      pass + 1,
      ok:        !!picked,
      triggerText: trigger.text,
      chosen:    picked || null,
    })

    if (picked) totalFilled += 1

    // Dar un tick para que el UI cierre el dropdown y vuelva a render.
    await page.waitForTimeout(200)
  }

  return { totalFilled, passes: results }
}

// Verifica que TODOS los campos marcados como "ok" sigan mostrando un valor
// real (no "Elegir"). Los que quedaron sin valor los reintentamos una vez.
// Devuelve el listado actualizado de `cart.prescriptionFill` y un flag
// `allValidated` que indica si quedó algo sin valor.
const verifyPrescriptionSelects = async (page, fills, { snap } = {}) => {
  const results = []
  let allValidated = true
  for (const f of fills) {
    // Si el scraper ya marcó el campo como skipped (no existe en esta PDP),
    // no hay nada que validar.
    if (f.skipped) { results.push(f); continue }
    const text = await readSelectTriggerText(page, f.fieldId)
    const hasValue = !isPlaceholderValue(text)
    results.push({ ...f, triggerText: text, validated: hasValue })
    if (!hasValue) allValidated = false
  }

  if (!allValidated && snap) {
    await snap('01a-receta-validation-fail',
      'Al menos un campo de receta quedó en "Elegir" — Agregar al carrito estará deshabilitado.',
    )
  }
  return { fills: results, allValidated }
}

// ──────────────────────────────────────────────────────────────────────────
// DOUBLE CHECK "listo para agregar al carrito".
//
// Síntoma reportado por el usuario: aunque rellenamos los selects de receta
// (esfera, cilindro, etc.) y `verifyPrescriptionSelects` ve valores distintos
// de "Elegir" en el TEXTO VISIBLE, a veces el sitio NO registra internamente
// la selección (el `onChange` no disparó, Apollo no aceptó la mutación local,
// etc.). Resultado: el botón "Agregar al carrito" queda `disabled` y el click
// real no hace nada.
//
// La señal de verdad sobre "la ficha está lista" es el propio botón:
// si sigue deshabilitado después del fill, algo falló. Este helper hace
// un loop de refuerzo:
//
//   1. Reverifica cada select (texto ≠ placeholder).
//   2. Localiza el botón Add-to-Cart y lee disabled / aria-disabled / class.
//   3. Si algún select quedó en placeholder → lo RE-LLENA con `pickFromCustomSelect`.
//   4. Si los selects están OK pero el botón sigue disabled → dispara eventos
//      sintéticos de blur en cada select (para forzar que el form revalide)
//      y espera 600ms a que React re-evalúe el estado del botón.
//   5. Loop hasta 3 pasadas; devuelve { ready, passes, fills, btnState }.
//
// El caller decide si intenta el click aunque no esté 100% ready — preferimos
// intentar a abortar ciegamente, pero el evento `cart-add-doublecheck` deja
// constancia en el timeline.
// ──────────────────────────────────────────────────────────────────────────
const readAddToCartButtonState = async (page) => {
  // Copiamos la lógica de findAddToCartButton pero devolvemos el estado
  // en lugar del handle. Así podemos preguntar por `disabled` aunque el
  // botón mute de ref entre polls.
  return await page.evaluate(() => {
    const norm = (s) => (s || '').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ').trim()
    const INCLUDE = [
      'agregar al carrito', 'añadir al carrito', 'anadir al carrito',
      'agregar al carro', 'añadir al carro', 'anadir al carro',
      'comprar ahora', 'add to cart', 'buy now',
    ]
    const BLOCK = [
      'wishlist', 'favorit', 'lista de deseo', 'guardar',
      'compartir', 'share', 'aumentar', 'disminuir',
      'cerrar', 'continuar comprando', 'ir al carrito', 'ver carrito',
    ]
    // Preferir el selector específico del sitio.
    let btn = document.querySelector(
      'section[class*="productFullDetail-cartActions"] > div > button, ' +
      'section[class*="productFullDetail-cartActions"] button'
    )
    if (!btn) {
      const cands = Array.from(document.querySelectorAll(
        'button, [role="button"], [class*="productFullDetail-button"], [class*="productFullDetail-addToCart"]'
      ))
      for (const b of cands) {
        const t = norm((b.innerText || b.textContent || '').trim())
        if (!t || t.length > 60) continue
        if (BLOCK.some((bad) => t.includes(bad))) continue
        if (INCLUDE.some((n) => t.includes(n))) { btn = b; break }
      }
    }
    if (!btn) return { found: false }
    const cls = String(btn.className || '')
    const rect = btn.getBoundingClientRect()
    return {
      found: true,
      text: (btn.innerText || btn.textContent || '').trim().slice(0, 60),
      disabledAttr:    btn.hasAttribute('disabled'),
      ariaDisabled:    btn.getAttribute('aria-disabled') === 'true',
      hasDisabledClass: /\b(?:is-?)?disabled\b/i.test(cls) || /--disabled/.test(cls),
      width:           rect.width,
      height:          rect.height,
      visible:         rect.width > 0 && rect.height > 0,
    }
  }).catch(() => ({ found: false, error: true }))
}

const ensureReadyToAdd = async (
  page,
  { fills, snap = null, emit = null, maxPasses = 3, forceExtraRefill = false } = {},
) => {
  const fillsRef = Array.isArray(fills) ? [...fills] : []
  let btnState = null
  let pendingFields = []
  for (let pass = 0; pass < maxPasses; pass++) {
    // (a) Reverificar selects
    const verified = await verifyPrescriptionSelects(page, fillsRef, { snap: null })
    for (let i = 0; i < verified.fills.length; i++) fillsRef[i] = verified.fills[i]
    pendingFields = verified.fills.filter((f) => !f.skipped && f.validated === false)

    // (b) Leer el estado del botón Add-to-Cart
    btnState = await readAddToCartButtonState(page)
    const btnDisabled = !btnState.found || btnState.disabledAttr ||
                        btnState.ariaDisabled || btnState.hasDisabledClass
    const ready = pendingFields.length === 0 && btnState.found && !btnDisabled

    emit?.('cart-add-doublecheck', {
      pass: pass + 1,
      pendingFields: pendingFields.map((f) => f.label || f.fieldId),
      button: {
        found:            btnState.found,
        text:             btnState.text || null,
        disabledAttr:     !!btnState.disabledAttr,
        ariaDisabled:     !!btnState.ariaDisabled,
        hasDisabledClass: !!btnState.hasDisabledClass,
      },
      ready,
    })

    if (ready) return { ready: true, passes: pass + 1, fills: fillsRef, btnState }

    // (c) Re-fill de los que aún están en placeholder.
    if (pendingFields.length > 0) {
      for (const f of pendingFields) {
        const def = PRESCRIPTION_DEFAULTS.find((d) => d.fieldId === f.fieldId)
        if (!def) continue
        const info = await pickFromCustomSelect(page, def, { snap })
        const idx  = fillsRef.findIndex((x) => x.fieldId === f.fieldId)
        if (idx >= 0) fillsRef[idx] = { ...info, doubleCheckPass: pass + 1 }
        if (info.ok) await page.waitForTimeout(220)
      }
      // Tras re-fill adicional: barrido de "Elegir" por si aparecieron
      // campos que no están en PRESCRIPTION_DEFAULTS.
      try { await fillAllElegirButtons(page, { snap, maxPasses: 3 }) } catch { /* noop */ }
    } else if (btnDisabled) {
      // (d) Los selects están OK pero el botón sigue disabled: fuerza un
      //     blur en cada select para que React dispare onBlur/onChange y
      //     re-evalúe la validación del form. A veces alcanza con un click
      //     fuera del form.
      try {
        await page.evaluate(() => {
          document.querySelectorAll('[class*="customSelect"] button, form button[id]').forEach((el) => {
            try {
              el.dispatchEvent(new Event('blur', { bubbles: true }))
              el.dispatchEvent(new Event('change', { bubbles: true }))
            } catch { /* noop */ }
          })
          // Un click en el body (área vacía) puede gatillar close-on-outside.
          document.body?.click?.()
        })
        await page.waitForTimeout(700)
      } catch { /* noop */ }
    }

    if (forceExtraRefill) {
      // Modo paranoico: además del re-fill, corremos el sweep general.
      try { await fillAllElegirButtons(page, { snap, maxPasses: 3 }) } catch { /* noop */ }
    }
  }

  // Tras maxPasses, devolvemos lo último leído.
  return { ready: false, passes: maxPasses, fills: fillsRef, btnState, pendingFields }
}

// Helper: localiza el botón "Agregar al carrito" de forma robusta.
// lentesplus.com usa una clase con sufijo hasheado que cambia entre builds
// (ej. productFullDetail-button-mgZ / -aBc / -Zy2). Además hay botones con
// esa misma raíz que NO son "Agregar al carrito" (wishlist, compartir, etc.).
//
// Estrategia por orden:
//   1. Selectores específicos por atributo (data-test, aria-label).
//   2. Buscar por texto: "Agregar al carrito", "Añadir al carrito",
//      "Comprar ahora", "Add to cart" (con acentos/mayúsculas tolerantes).
//   3. Fallback: cualquier [class*="productFullDetail-button-"] cuyo texto
//      contenga "carrito"/"comprar".
//
// Devuelve el elementHandle o null si no se encontró.
//
// El orden de preferencia es: atributos semánticos > clase productFullDetail-
// cartTrigger / addToCart > botones cuyo texto coincide literalmente con
// "Agregar al carrito" / "Añadir al carrito" / "Comprar ahora". Hacemos la
// búsqueda en el DOM para evitar falsos positivos (wishlist, +/−, etc.)
// usando comparación por TEXTO EXACTO normalizado, no includes — antes el
// regex `/\+|-/` descartaba cualquier texto con guion y se perdía el botón.
const findAddToCartButton = async (page) => {
  // 0) Selector exacto del sitio (reportado por el usuario):
  //    section.productFullDetail-cartActions-XXX > div > button
  //    El sufijo es un hash de CSS Modules; usamos [class*="..."].
  const bySection = await page.$(
    'section[class*="productFullDetail-cartActions"] > div > button, ' +
    'section[class*="productFullDetail-cartActions"] button'
  )
  if (bySection) return bySection

  // 1) Atributos semánticos
  const byAttr = await page.$(
    'button[data-test*="add-to-cart" i], ' +
    'button[aria-label*="carrito" i], button[aria-label*="cart" i], button[aria-label*="comprar" i], ' +
    'button[class*="addToCart" i], button[class*="cartTrigger" i]'
  )
  if (byAttr) return byAttr

  // 2) Búsqueda por texto dentro del DOM
  const handle = await page.evaluateHandle(() => {
    const norm = (s) => (s || '').toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
      .replace(/\s+/g, ' ').trim()
    // Textos que SÍ debe tener el botón (match por inclusión).
    const INCLUDE = [
      'agregar al carrito', 'añadir al carrito', 'anadir al carrito',
      'agregar al carro', 'añadir al carro', 'anadir al carro',
      'comprar ahora', 'add to cart', 'buy now',
    ]
    // Textos cortos que, si son EXACTOS (no sólo contenidos), también valen.
    const EXACT = ['agregar', 'añadir', 'anadir', 'comprar']
    // Textos que descalifican al botón (wishlist, share, quantity +/−, etc.).
    const BLOCK = [
      'wishlist', 'favorit', 'lista de deseo', 'guardar',
      'compartir', 'share',
      'aumentar', 'disminuir', 'increment', 'decrement',
      'cerrar', 'continuar comprando', 'ir al carrito', 'ver carrito',
    ]

    const btns = Array.from(document.querySelectorAll(
      'button, [role="button"], a[class*="button"], ' +
      '[class*="productFullDetail-button"], [class*="productFullDetail-addToCart"], ' +
      '[class*="productFullDetail-cartTrigger"]'
    ))
    let best = null
    for (const b of btns) {
      const raw = (b.innerText || b.textContent || '').trim()
      const t = norm(raw)
      if (!t || t.length > 60) continue
      if (BLOCK.some((bad) => t.includes(bad))) continue
      if (t === '+' || t === '-' || t === '−') continue
      if (INCLUDE.some((n) => t.includes(n))) return b
      if (EXACT.includes(t) && !best) best = b
    }
    return best
  })
  const el = handle.asElement()
  return el || null
}

// ──────────────────────────────────────────────────────────────────────────
// Click ROBUSTO sobre el botón Agregar al Carrito.
//
// Filosofía (reformulada tras feedback del usuario):
//
//   El sitio (lentesplus.com, Magento PWA Studio) tiene protecciones
//   anti-bot: la mutación GraphQL `addProductsToCart` NO se dispara desde
//   código que inyecta eventos sintéticos — sólo desde interacciones
//   reales de usuario. Observado: aunque veamos `addProductsToCart 200`
//   en la red, si el click no vino de un mouse real, el backend no
//   persiste el line item y `/cart` queda vacío.
//
//   Entonces: SIMULAMOS un click de mouse REAL con `page.mouse`
//   (move → down → up con delays humanos), usando las coordenadas de
//   centro del botón. Esto es lo más cercano a un click de usuario que
//   Playwright puede generar.
//
//   Señal de éxito ÚNICA y confiable: **la URL cambia a /cart** (o algún
//   alias). Cuando el click sí registra en el backend, el sitio redirige
//   automáticamente al carrito por sí solo — no necesitamos navegar
//   manualmente. Si no hay redirect → el click no funcionó → fail.
//
//   NO usamos detección por GraphQL, ni por badge, ni por toast: esas
//   señales pueden aparecer por otros motivos (hydration, polling) y nos
//   dieron falsos positivos.
//
// Devuelve:
//   { ok, via, attempts, navigatedTo, error }
// ──────────────────────────────────────────────────────────────────────────
const clickAddToCartRobust = async (page, addBtn, { snap, emit } = {}) => {
  const attempts = []
  const startUrl = page.url()

  // Heurística: ¿esta URL ya es de carrito?
  const isCartUrl = (u) => {
    try {
      const p = new URL(u).pathname.toLowerCase()
      return /\/(cart|carrito|checkout\/cart|checkout)(?:\/|$)/.test(p)
    } catch { return false }
  }

  // ── DESCONGELAR ANTES DEL CLICK ─────────────────────────────────────────
  //
  // El freeze protege la PDP de reloads del banner geo/cookies mientras
  // llenamos receta y clickeamos. Antes de intentar el click lo bajamos:
  //
  //   · Para que la mutación GraphQL `addProductsToCart` no pelee con
  //     ningún override residual.
  //   · Para que el redirect automático a /cart que dispara el sitio tras
  //     la mutación exitosa pueda ejecutarse sin interferencia.
  //
  // El caller ya desactivó el freeze antes de entrar acá, pero por
  // seguridad lo volvemos a bajar acá también — es idempotente.
  try {
    await page.evaluate(() => { window.__scraper_frozen = false })
    emit?.('cart-unfreeze', { at: 'before-add-click' })
  } catch { /* noop */ }

  // Helper: espera hasta `ms`ms a que la URL cambie a un path de carrito.
  //
  // Decisión (ABR-26, a pedido del usuario):
  //   "el scrap no debe direccionar al carrito esto lo debe hacer la
  //    página automáticamente sin acciones externas".
  //
  // El ÚNICO criterio de éxito es que el SITIO redirija la URL a /cart
  // (o alias: /carrito, /checkout/cart, /checkout) por su cuenta tras la
  // mutación GraphQL. Ya no aceptamos el drawer del mini-carrito como
  // señal secundaria — eso requería que el scraper después clickeara el
  // link "Ir al carrito", y el usuario pidió sacar ese paso.
  //
  // Si el sitio no redirige en la ventana de espera → el producto NO
  // quedó agregado en el backend → fallo real → scrapeMany reintenta.
  const waitForCartRedirect = async (ms) => {
    const deadline = Date.now() + ms
    while (Date.now() < deadline) {
      const cur = page.url()
      if (cur !== startUrl && isCartUrl(cur)) {
        return { how: 'url-redirect', url: cur }
      }
      await new Promise((r) => setTimeout(r, 250))
    }
    return null
  }

  // 1) Verificación rápida del estado del botón. Si está disabled/covered
  //    hacemos un barrido de modales antes de clickear — pero ya NO
  //    abortamos si sigue así: el click real va a ir igual, porque a veces
  //    aria-disabled es residual y se desbloquea al interactuar.
  const readiness = await addBtn.evaluate((el) => {
    const style = window.getComputedStyle(el)
    const rect  = el.getBoundingClientRect()
    const disabledAttr = el.hasAttribute('disabled') || el.getAttribute('aria-disabled') === 'true'
    const visible = rect.width > 0 && rect.height > 0 && style.visibility !== 'hidden' && style.display !== 'none'
    const clickable = style.pointerEvents !== 'none'
    const cx = rect.left + rect.width / 2
    const cy = rect.top  + rect.height / 2
    const top = document.elementFromPoint(cx, cy)
    const covered = !!top && top !== el && !el.contains(top)
    return {
      disabledAttr, visible, clickable, covered,
      text: (el.innerText || el.textContent || '').trim().slice(0, 60),
      bbox: { x: rect.left, y: rect.top, w: rect.width, h: rect.height },
      topElementTag: top ? top.tagName + (top.className ? '.' + String(top.className).split(' ').slice(0, 2).join('.') : '') : null,
    }
  }).catch(() => null)
  if (readiness) emit?.('cart-add-readiness', readiness)
  if (readiness && (readiness.disabledAttr || readiness.covered)) {
    try { await dismissBlockingModals(page, { snap }); await page.waitForTimeout(250) } catch {}
  }

  // 2) Simulación de click REAL con page.mouse. Sliced en 3 estrategias,
  //    en orden de "más humano" a "más agresivo".
  const strategies = [
    {
      // ESTRATEGIA PRINCIPAL — mouse real con delays humanos.
      // Esto es lo que pide el usuario: "simular el click" como si fuera
      // un humano moviendo el cursor hasta el botón y presionando.
      via: 'mouse-real',
      fn: async () => {
        // Llevar el botón al viewport (sin forzar overlap con headers).
        await addBtn.scrollIntoViewIfNeeded({ timeout: 1500 }).catch(() => {})
        await page.waitForTimeout(120)
        const box = await addBtn.boundingBox()
        if (!box || box.width < 1 || box.height < 1) {
          throw new Error('boundingBox inválido (botón sin dimensiones)')
        }
        const cx = box.x + box.width / 2
        const cy = box.y + box.height / 2
        // Movimiento del mouse con pasos — dispara hover y transiciones.
        await page.mouse.move(cx - 40, cy - 20, { steps: 6 })
        await page.waitForTimeout(50)
        await page.mouse.move(cx, cy, { steps: 8 })
        await page.waitForTimeout(90)
        // down / up con un "hold" corto (80ms, típico de un click humano).
        await page.mouse.down()
        await page.waitForTimeout(80)
        await page.mouse.up()
      },
    },
    {
      // Segunda tanda: el mismo patrón pero tras un barrido extra de
      // modales y un scroll explícito — por si un sticky header estaba
      // tapando el botón en el primer intento.
      via: 'mouse-real-after-dismiss',
      fn: async () => {
        try { await dismissBlockingModals(page, { snap }) } catch {}
        await addBtn.evaluate((el) => el.scrollIntoView({ block: 'center', behavior: 'instant' }))
        await page.waitForTimeout(200)
        const box = await addBtn.boundingBox()
        if (!box) throw new Error('boundingBox null tras scroll')
        const cx = box.x + box.width / 2
        const cy = box.y + box.height / 2
        await page.mouse.move(cx, cy, { steps: 10 })
        await page.waitForTimeout(120)
        await page.mouse.down()
        await page.waitForTimeout(90)
        await page.mouse.up()
      },
    },
    {
      // Fallback Playwright — click() de alto nivel, que también simula
      // mouse real. Usado sólo si las dos anteriores no producen redirect.
      via: 'pw-click',
      fn: async () => {
        await addBtn.click({ timeout: 4000 })
      },
    },
  ]

  // 3) Intentamos cada estrategia UNA vez. Tras cada click, esperamos
  //    hasta 20s a que el sitio redirija a /cart (o a que se abra el
  //    drawer del minicart). Si vemos eso → éxito real. Si no → probamos
  //    la siguiente.
  //
  //    20s porque PWA Studio (lentesplus.com) puede demorar entre:
  //      · la mutación GraphQL `addProductsToCart`
  //      · la invalidación de cache de Apollo
  //      · la navegación de react-router a /cart
  //    especialmente si el site está cargado o la red lenta. 8s nos
  //    estaba dando falsos negativos.
  let lastError = null
  let navResult = null
  for (const s of strategies) {
    try {
      // Idempotente: re-asegurar que el freeze está bajo antes de cada
      // intento de click. Si una estrategia previa disparó un redirect
      // parcial a un nuevo documento, el init-script arranca de nuevo
      // con `__scraper_frozen = false` y el flag ya está como queremos,
      // pero no hace daño setearlo explícito.
      try { await page.evaluate(() => { window.__scraper_frozen = false }) } catch {}
      await s.fn()
      attempts.push({ via: s.via, clicked: true })
      emit?.('cart-add-click-attempt', {
        via: s.via, attempt: attempts.length, clicked: true,
      })
      navResult = await waitForCartRedirect(20000)
      emit?.('cart-add-click-attempt', {
        via: s.via, attempt: attempts.length, clicked: true,
        confirmed: !!navResult,
        confirmedBy: navResult?.how || null,
        redirectedTo: navResult?.url || null,
      })
      if (navResult) break
    } catch (err) {
      lastError = err?.message || String(err)
      attempts.push({ via: s.via, clicked: false, error: lastError })
      emit?.('cart-add-click-attempt', {
        via: s.via, attempt: attempts.length, clicked: false,
        confirmed: false, error: lastError,
      })
    }
  }

  // Sin redirect = click no registró en el backend. La URL sigue en el
  // PDP. Es un fallo real; `scrapeMany` reintentará desde cero (fresh
  // browser context) y ahí el site tratará nuestra sesión como nueva.
  if (!navResult) {
    return {
      ok: false,
      via: 'none',
      attempts,
      navigatedTo: null,
      error:
        lastError
          ? `El click se ejecutó (${attempts.length} intento(s)) pero el sitio no redirigió al carrito en 20s: ${lastError}.`
          : `Hicimos ${attempts.length} intento(s) de click con una ventana de 20s cada uno y el sitio nunca redirigió al carrito. ` +
            `El backend no registró el producto — el click no se validó como interacción humana.`,
    }
  }

  return {
    ok: true,
    via: attempts.find((a) => a.clicked)?.via || 'unknown',
    attempts,
    navigatedTo: navResult.url,
    confirmedBy: navResult,
  }
}

// Helper: sumar cajas clickeando el botón "+" hasta que el valor visible
// iguale `target`. El DOM real de lentesplus.com (reportado por el
// usuario) es así:
//
//   div.pdpglasses-wrapperQuantities-XXX
//     └ div
//         └ div
//             ├ div:nth-child(1)   ← botón "-"
//             ├ div:nth-child(2)   ← VALOR VISIBLE (ej. "1", "4")
//             └ div:nth-child(3)   ← botón "+"  (click repetido aquí)
//
// El sufijo `-XXX` es un hash de CSS Modules, por eso usamos
// `[class*="pdpglasses-wrapperQuantities"]`. La comparación es por el
// TEXTO del div:nth-child(2), no por el value de un input.
//
// Devolvemos diagnóstico: qty final, clicks hechos, vía (selector usado)
// y un snapshot-ready `samples` cuando no encontramos el control.
const incrementQtyTo = async (page, target, { snap } = {}) => {
  if (!Number.isFinite(target) || target <= 1) {
    return { ok: true, qty: 1, clicks: 0, via: 'no-op' }
  }

  const WRAPPER = '[class*="pdpglasses-wrapperQuantities"]'
  const VALUE_SEL = `${WRAPPER} > div > div > div:nth-child(2)`
  const PLUS_SEL  = `${WRAPPER} > div > div > div:nth-child(3)`

  // Fallbacks (por si el tema cambia o hay un "−"/"+" alternativo).
  const VALUE_FALLBACKS = [
    VALUE_SEL,
    `${WRAPPER} div:nth-child(2)`,
    '[data-test="qty-input"]',
    'input[name="quantity"]',
    'input[class*="quantity"]',
    'input[class*="qty"]',
  ]
  const PLUS_FALLBACKS = [
    PLUS_SEL,
    `${WRAPPER} div:nth-child(3)`,
    '[class*="plusButton"]',
    '[data-test="qty-plus"]',
    'button[aria-label*="increment" i]',
    'button[aria-label*="aumentar" i]',
    'button[class*="plus"]',
  ]

  // Lee la cantidad visible (primero por el selector literal del sitio,
  // después por los fallbacks). Acepta texto ("4") o value ("4").
  const readQty = async () => {
    return page.evaluate((selectors) => {
      for (const sel of selectors) {
        const el = document.querySelector(sel)
        if (!el) continue
        const raw = el.value ?? el.innerText ?? el.textContent ?? ''
        const n = parseInt(String(raw).replace(/[^\d]/g, ''), 10)
        if (Number.isFinite(n)) return { n, sel }
      }
      return { n: null, sel: null }
    }, VALUE_FALLBACKS)
  }

  // Busca el primer botón "+" disponible y lo clickea. Usa click real de
  // Playwright si pudimos encontrarlo vía `page.$`, si no cae a click por
  // JS dentro de la página.
  const clickPlus = async () => {
    for (const sel of PLUS_FALLBACKS) {
      const h = await page.$(sel).catch(() => null)
      if (h) {
        await h.scrollIntoViewIfNeeded({ timeout: 1000 }).catch(() => {})
        try {
          await h.click({ timeout: 1500 })
          return { ok: true, via: sel }
        } catch { /* fallthrough to JS click */ }
        const jsOk = await page.evaluate((s) => {
          const el = document.querySelector(s)
          if (!el) return false
          el.click()
          // Algunos temas escuchan el mousedown directamente.
          el.dispatchEvent(new MouseEvent('mousedown', { bubbles: true }))
          el.dispatchEvent(new MouseEvent('mouseup', { bubbles: true }))
          el.dispatchEvent(new MouseEvent('click', { bubbles: true }))
          return true
        }, sel)
        if (jsOk) return { ok: true, via: `${sel} (js)` }
      }
    }
    return { ok: false, reason: 'no-plus-button' }
  }

  // Estado inicial
  let { n: current } = await readQty()
  if (current == null) current = 1
  if (snap) await snap('01-qty-initial', `Cantidad inicial leída: ${current} (target=${target})`)

  if (current === target) {
    return { ok: true, qty: current, clicks: 0, via: 'already-at-target' }
  }

  let clicks = 0
  let viaUsed = null
  // Cota amplia: no más de target*2+4 clicks para evitar loops infinitos.
  const maxClicks = Math.max(target * 2 + 4, 10)

  while (current < target && clicks < maxClicks) {
    const r = await clickPlus()
    if (!r.ok) {
      // Último recurso: setter programático de un input numérico si existe.
      const prog = await page.evaluate(
        ({ sel, n }) => {
          const el = document.querySelector(sel)
          if (!el) return false
          const setter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, 'value')?.set
          setter?.call(el, String(n))
          el.dispatchEvent(new Event('input', { bubbles: true }))
          el.dispatchEvent(new Event('change', { bubbles: true }))
          return true
        },
        { sel: 'input[name="quantity"], input[class*="qty"]', n: target },
      ).catch(() => false)
      if (prog) {
        await page.waitForTimeout(200)
        const { n: q } = await readQty()
        return { ok: q === target, qty: q ?? null, clicks, via: 'programmatic' }
      }
      break
    }
    viaUsed = r.via
    clicks += 1
    await page.waitForTimeout(180)
    const next = await readQty()
    if (next.n == null) {
      // No logramos leer — seguimos clickeando pero con tope.
      continue
    }
    if (next.n === current && clicks > target + 2) {
      // Sin progreso sostenido: abortamos para no clickear al infinito.
      break
    }
    current = next.n
  }

  if (snap) {
    await snap(
      '01-qty-after',
      `Cantidad tras ${clicks} click(s): ${current ?? '—'} / target ${target}`,
    )
  }

  return {
    ok:     current === target,
    qty:    current,
    clicks,
    via:    viaUsed || 'plus-click',
    target,
  }
}

// Extrae los números del resumen del carrito.
//
// Estrategia: primero intentamos los selectores "conocidos" por prefijo
// (porque CSS modules renombra el sufijo hasheado entre builds). Si alguno
// no aparece, caemos a una búsqueda semántica por la LABEL del row (ej.
// una fila con "Subtotal" a la izquierda y "$ 239.700" a la derecha).
//
// También devolvemos un `rawLines` con el dump del bloque `priceSummary`
// para que el log del evento permita depurar si el sitio cambió de DOM.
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

  // 1) Selectores conocidos (con fallback por prefijo)
  let subtotalRaw = text('.priceSummary-subtotalPrice-Wdl')    || text('[class*="priceSummary-subtotalPrice"]')   || text('[class*="subtotalPrice"]')
  let discountRaw = text('.priceSummary-discountQuantity-n4c') || text('[class*="priceSummary-discountQuantity"]')|| text('[class*="discountQuantity"]') || text('[class*="discount"]')
  let taxRaw      = text('.priceSummary-taxQuantity-C2O')      || text('[class*="priceSummary-taxQuantity"]')     || text('[class*="taxQuantity"]')
  let totalRaw    = text('.priceSummary-totalPrice-1Dx')       || text('[class*="priceSummary-totalPrice"]')      || text('[class*="totalPrice"]')

  // 2) Fallback semántico por label → buscamos un nodo que contenga el
  //    texto "Subtotal", "Descuento", "Impuesto", "Total" y extraemos el
  //    primer monto ($ NNN.NNN) dentro del nodo o de su hermano adyacente.
  const findByLabel = (labels) => {
    const norm = (s) => (s || '').toString().toLowerCase()
      .normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/\s+/g, ' ').trim()
    const root = document.querySelector('[class*="priceSummary"], [class*="cartSummary"], [class*="orderSummary"]')
      || document.body
    const nodes = Array.from(root.querySelectorAll('*'))
    for (const el of nodes) {
      const t = norm(el.textContent || '')
      if (!t) continue
      if (labels.some((l) => t.includes(l))) {
        // buscamos monto en el mismo nodo o en su siguiente hermano
        const m = (el.textContent || '').match(/\$?\s*-?\s*\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?/)
        if (m) return m[0]
        const sib = el.nextElementSibling
        if (sib) {
          const ms = (sib.textContent || '').match(/\$?\s*-?\s*\d{1,3}(?:[.,]\d{3})+(?:[.,]\d{2})?/)
          if (ms) return ms[0]
        }
      }
    }
    return null
  }
  if (!subtotalRaw) subtotalRaw = findByLabel(['subtotal'])
  if (!discountRaw) discountRaw = findByLabel(['descuento', 'ahorro', 'discount'])
  if (!taxRaw)      taxRaw      = findByLabel(['impuesto', 'iva', 'tax'])
  if (!totalRaw)    totalRaw    = findByLabel(['total a pagar', 'total'])

  // 3) Dump de líneas del bloque resumen (para el log de eventos)
  const summaryBlock =
    document.querySelector('[class*="priceSummary"]') ||
    document.querySelector('[class*="cartSummary"]')  ||
    document.querySelector('[class*="orderSummary"]')
  const rawLines = summaryBlock
    ? (summaryBlock.innerText || '').split('\n').map((x) => x.trim()).filter(Boolean).slice(0, 20)
    : []

  // 4) Line-items del carrito — IMPORTANTE:
  //    span.product-price dentro de cada <li> de la lista de productos del
  //    carrito muestra el TOTAL DE LÍNEA (precio × qty), sin IVA ni
  //    descuentos. Ese es el valor "limpio" que David pidió usar para calcular
  //    el % de descuento.
  //
  //    NO multiplicamos por qty: `lineItemSubtotal` = SUMA directa de los
  //    span.product-price de cada línea.
  const parseQty = (s) => {
    if (!s) return null
    const m = String(s).match(/(\d+)/)
    return m ? parseInt(m[1], 10) : null
  }
  const itemsRoot =
    document.querySelector('[class*="cartPage-items_container"]') ||
    document.querySelector('[class*="cart-items_container"]')     ||
    document.querySelector('[class*="cartPage-body"]')
  const itemLis = itemsRoot
    ? Array.from(itemsRoot.querySelectorAll('li'))
    : []
  const lineItems = itemLis.map((li) => {
    // Selector exacto que David dio:
    //   li > div.product-details-* > span.product-price-*
    // Con fallbacks para otras variantes del tema/PWA Studio.
    const priceEl =
      li.querySelector('[class*="product-details"] [class*="product-price"]') ||
      li.querySelector('[class*="productDetails"] [class*="productPrice"]')   ||
      li.querySelector('[class*="product-price"]')                             ||
      li.querySelector('[class*="productPrice"]')                              ||
      li.querySelector('[data-test="product-price"]')
    const priceRaw = priceEl ? (priceEl.textContent || '').trim() : null
    const qtyEl =
      li.querySelector('[class*="product-quantity"] input, [class*="product-quantity"] select') ||
      li.querySelector('input[name*="quantity" i], input[type="number"]')
    const qtyText = qtyEl
      ? (qtyEl.value || qtyEl.textContent || qtyEl.getAttribute('aria-valuenow') || '')
      : ((li.querySelector('[class*="quantity"]') || {}).textContent || '')
    const nameEl = li.querySelector('[class*="product-details"] a, [class*="productName"], h2, h3')
    return {
      priceRaw,
      // Ese valor YA es el total de la línea (precio × qty).
      lineTotal: parsePrice(priceRaw),
      qtyRaw:  qtyText || null,
      qty:     parseQty(qtyText),
      name:    nameEl ? (nameEl.textContent || '').trim().slice(0, 200) : null,
    }
  }).filter((it) => it.lineTotal != null || it.qty != null)

  // Subtotal sin IVA = sumatoria directa de los line-totals.
  //   · NO multiplicamos por qty — cada span ya es el total de la línea.
  //   · Si la línea no trae precio parseable la ignoramos.
  let lineItemSubtotal = null
  if (lineItems.length > 0) {
    let acc = 0
    let any = false
    for (const it of lineItems) {
      if (it.lineTotal == null) continue
      acc += it.lineTotal
      any = true
    }
    lineItemSubtotal = any ? acc : null
  }

  // Precio por caja = lineTotal ÷ qty de la primera línea. Es lo que usa el
  // clasificador para calcular subtotales esperados cuando la PDP no expuso
  // priceNow.
  let lineItemUnitPrice = null
  if (lineItems.length > 0 && lineItems[0].lineTotal != null) {
    const q = Number.isFinite(lineItems[0].qty) && lineItems[0].qty > 0 ? lineItems[0].qty : 1
    lineItemUnitPrice = lineItems[0].lineTotal / q
  }

  return {
    subtotal:    parsePrice(subtotalRaw),
    discount:    parsePrice(discountRaw),
    tax:         parsePrice(taxRaw),
    total:       parsePrice(totalRaw),
    subtotalRaw, discountRaw, taxRaw, totalRaw,
    rawLines,
    // Datos derivados de la lista de productos del carrito (sin IVA):
    lineItems,
    lineItemSubtotal,       // SUMA de line-totals, NO × qty.
    lineItemUnitPrice,      // lineTotal[0] / qty[0] — sólo para diagnóstico.
    lineItemQty: lineItems[0]?.qty ?? null,
    cartUrl:     location.href,
    pageTitle:   document.title,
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
// ──────────────────────────────────────────────────────────────────────────
// Detección de país/locale a partir de la URL de producto.
//
// lentesplus.com sirve las tiendas por prefijo de path: /co, /cl, /mx, /pe,
// /ec. Si creamos el contexto del browser con un locale que NO corresponde
// a la tienda, el sitio:
//   · Dispara un modal de "¿Queres mantener la tienda X o ir a Y?", que
//     bloquea los clicks hasta cerrarlo.
//   · Puede redirigir silenciosamente /cl/... → /co/... por geo-IP, dejando
//     al scraper con una PDP colombiana para un SKU chileno y haciendo
//     fallar la lectura del resumen del carrito (precios en COP en vez de
//     CLP, items distintos, etc).
//
// Por eso derivamos el locale del primer segmento de la URL y también
// fijamos una geolocalización consistente para que la detección de geo-IP
// en el front del sitio no pelee con el locale.
// ──────────────────────────────────────────────────────────────────────────
const LOCALE_BY_COUNTRY = {
  co: { locale: 'es-CO', tz: 'America/Bogota',     geo: { latitude:  4.7110, longitude: -74.0721 } },
  cl: { locale: 'es-CL', tz: 'America/Santiago',   geo: { latitude: -33.4489, longitude: -70.6693 } },
  mx: { locale: 'es-MX', tz: 'America/Mexico_City',geo: { latitude: 19.4326, longitude: -99.1332 } },
  pe: { locale: 'es-PE', tz: 'America/Lima',       geo: { latitude: -12.0464, longitude: -77.0428 } },
  ec: { locale: 'es-EC', tz: 'America/Guayaquil',  geo: { latitude:  -0.1807, longitude: -78.4678 } },
  ar: { locale: 'es-AR', tz: 'America/Argentina/Buenos_Aires', geo: { latitude: -34.6037, longitude: -58.3816 } },
}

const localeConfigFromUrl = (url) => {
  try {
    const u = new URL(url)
    const seg = (u.pathname.split('/').filter(Boolean)[0] || '').toLowerCase()
    if (LOCALE_BY_COUNTRY[seg]) return { country: seg, ...LOCALE_BY_COUNTRY[seg] }
  } catch { /* noop */ }
  // Default a Colombia (histórico del proyecto) cuando no podemos inferir.
  return { country: 'co', ...LOCALE_BY_COUNTRY.co }
}

// Cierra modales iniciales bloqueantes (cookies, geo-modal de país,
// newsletter) que aparecen en la primera visita. Si no los cerramos, todos
// los clicks posteriores (abrir selects, agregar al carrito) caen sobre
// la capa del overlay y no tienen efecto.
//
// Estrategia: localizar botones por texto normalizado (sin acentos, lower)
// matching una lista acotada de CTAs conocidas. Repetimos hasta 3 pasadas
// por si el sitio encadena modales (cookies → geo → newsletter).
const dismissBlockingModals = async (page, { snap } = {}) => {
  const dismissed = []
  for (let pass = 0; pass < 3; pass++) {
    const hit = await page.evaluate(() => {
      const norm = (s) => (s || '').toLowerCase()
        .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
        .replace(/\s+/g, ' ').trim()

      // Textos esperados en botones de dismiss. "mantener en" cubre el
      // modal de país ("mantener en chile", "mantener en colombia", etc).
      const CTAS = [
        'entendido', 'aceptar', 'acepto', 'acepto todas', 'aceptar todas',
        'de acuerdo', 'continuar', 'cerrar', 'ok',
        'mantener', 'mantener en chile', 'mantener en colombia',
        'mantener en mexico', 'quedarme aqui', 'quedarme aquí',
        'si, quedarme', 'si quedarme', 'no, gracias', 'no gracias',
        'permitir', 'permitir seleccion',
      ]
      const EXACT = new Set(CTAS)
      const START = CTAS.filter((c) => c.length >= 6)

      // Candidatos: cualquier elemento clickable dentro de un contenedor
      // que parezca modal/overlay. Si el sitio usa role=dialog lo
      // priorizamos, si no caemos a botones sueltos.
      const roots = [
        ...Array.from(document.querySelectorAll('[role="dialog"], [aria-modal="true"], [class*="modal"], [class*="Modal"], [class*="overlay"], [class*="Overlay"], [class*="cookie"], [class*="Cookie"], [class*="countryModal"], [class*="country-modal"], [class*="geoPopup"]')),
        document.body,
      ]

      for (const root of roots) {
        if (!root) continue
        const buttons = Array.from(root.querySelectorAll('button, a[role="button"], [role="button"]'))
        for (const b of buttons) {
          const t = norm(b.innerText || b.textContent || b.getAttribute('aria-label') || '')
          if (!t) continue
          if (EXACT.has(t) || START.some((s) => t === s || t.startsWith(s + ' '))) {
            b.click()
            return t.slice(0, 40)
          }
        }
      }
      return null
    }).catch(() => null)

    if (!hit) break
    dismissed.push(hit)
    // Damos un tick para que la animación de cierre termine y el siguiente
    // modal (si lo hay) monte.
    await page.waitForTimeout(400)
  }

  // Fallback duro: si aún hay algo tipo overlay cubriendo el body, le
  // mandamos ESC un par de veces.
  if (dismissed.length === 0) {
    const covered = await page.evaluate(() => {
      const ov = document.querySelector('[role="dialog"], [aria-modal="true"], [class*="cookie"]')
      return !!ov && ov.offsetHeight > 40
    }).catch(() => false)
    if (covered) {
      await page.keyboard.press('Escape').catch(() => {})
      await page.waitForTimeout(200)
      await page.keyboard.press('Escape').catch(() => {})
    }
  }

  if (snap && dismissed.length > 0) {
    await snap('00a-modals-dismissed', `Modales cerrados: ${dismissed.join(' → ')}`)
  }
  return dismissed
}

export async function scrapeSingle(url, opts = {}) {
  const timeout = opts.timeout ?? config.navTimeout
  const browser = await getBrowser()
  const { country, locale, tz, geo } = localeConfigFromUrl(url)

  // Tag de run — se comparte entre screenshots y video. Lo declaramos acá
  // (antes del cartFlow block) para poder usarlo en el nombre del video.
  const runTag = `${(opts.sku || 'row').replace(/[^a-z0-9]/gi, '_')}-${Date.now()}`

  // Grabación de video ACTIVA sólo para flujo de carrito. Evita overhead de
  // disco/CPU en los scrapes normales (Tier, volumen, obsequio no-cart).
  // Playwright crea un .webm por página; lo renombramos al cerrar el
  // contexto para que sea consistente con los screenshots.
  const ctxOpts = {
    userAgent:
      'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) ' +
      'AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0 Safari/537.36',
    viewport: { width: 1366, height: 900 },
    locale,              // antes: 'es-CO' hardcoded → rompía Chile, México, etc.
    timezoneId: tz,
    geolocation: geo,
    permissions: ['geolocation'],
    // incógnito puro: sin storageState — arranca limpio cada vez.
  }
  if (opts.cartFlow) {
    ctxOpts.recordVideo = {
      dir: DEBUG_DIR,
      size: { width: 1366, height: 900 },
    }
    // PWA Studio instala un service worker agresivo que dispara re-hidrataciones
    // en segundo plano y puede provocar reloads que vacían el carrito.
    // Lo bloqueamos por completo — no necesitamos capacidades offline / push
    // para un scrape de ~30s.
    ctxOpts.serviceWorkers = 'block'
  }
  const ctx = await browser.newContext(ctxOpts)

  // ── BLOQUEADOR DE RELOADS ───────────────────────────────────────────────
  //
  // El usuario reportó que tanto la PDP como /cart se recargan solas,
  // perdiendo el estado del carrito. Las causas típicas en PWA Studio:
  //
  //   · `window.location.reload()` disparado por el banner de país/geo.
  //   · `location.href = '/co/...'` cuando el sitio detecta nueva sesión.
  //   · `location.replace()` tras cambios de idioma / moneda.
  //   · `history.go(0)` desde el router cuando Apollo invalida cache.
  //   · Service worker que fuerza skipWaiting + clients.claim (bloqueado
  //     arriba con serviceWorkers: 'block').
  //
  // Este init-script instala proxies sobre todas esas APIs. Por defecto
  // están inactivas (para no romper la navegación legítima); el scraper
  // las activa poniendo `window.__scraper_frozen = true` en los momentos
  // donde CUALQUIER reload es un error:
  //
  //   · Tras hidratación de la PDP (para que el modal de geo no nos bote
  //     mientras llenamos receta y clickeamos Agregar al carrito).
  //   · Tras llegar a /cart (para que la re-hidratación no vacíe el summary).
  //
  // Las navegaciones a /cart SIEMPRE pasan (whitelist por URL) para que
  // el auto-redirect del click funcione.
  //
  // IMPORTANTE — STEALTH (ABR-26):
  //   Para evitar que el sitio detecte los proxies vía `toString()`,
  //   cada función patcheada copia el `toString` de la original así
  //   `Location.prototype.reload.toString()` devuelve "function reload()
  //   { [native code] }" igual que en un browser limpio.
  //   Además NO redefinimos `window.location` entero (eso era lo más
  //   detectable); sólo patcheamos los métodos del prototipo.
  if (opts.cartFlow) {
    await ctx.addInitScript(() => {
      // Array accesible desde Node via page.evaluate para diagnóstico.
      window.__scraper_blockedReloads = []
      window.__scraper_frozen = false

      const isCartLike = (u) => {
        const s = String(u || '')
        return /\/(cart|carrito|checkout\/cart|checkout)(?:\/|$|\?|#)/i.test(s)
      }

      // Helper: clona el toString de la función original para que el
      // override sea indistinguible de la nativa en feature-detection.
      const makeStealth = (patched, original) => {
        try {
          patched.toString = () => original.toString()
          patched.toString.toString = () => original.toString.toString()
        } catch { /* noop */ }
        return patched
      }

      // ────────────────────────────────────────────────────────────────
      // STEALTH DURO (ABR-26):
      //
      //   Síntoma a combatir (Tier Price):
      //     · El botón "Agregar al carrito" se habilita, el click registra
      //       en React (label → "Agregando…"), pero el sitio redirige a
      //       /cart VACÍO.
      //
      //   Hipótesis: Magento Commerce (backend) detecta señales de
      //   automatización y el endpoint `addProductsToCart` responde 200
      //   con `cart.items = []` (silent-drop típico de Akamai Bot Mgr).
      //
      //   Estas señales son el "fingerprint" que delata a un browser
      //   automatizado. Las enmascaramos acá, ANTES de que cualquier
      //   script del sitio corra, para que en el primer tick del JS del
      //   sitio ya lo veamos como un Chrome común.
      //
      //   NO es puppeteer-extra-plugin-stealth (no podemos instalar otro
      //   paquete ahora), pero cubre las detecciones más básicas: webdriver,
      //   chrome.runtime, languages, plugins, Permissions.notifications.
      // ────────────────────────────────────────────────────────────────

      // (S1) navigator.webdriver — el más fácil de detectar. Chrome real
      //      devuelve `false` (no `undefined`). Playwright lo deja en `true`.
      try {
        Object.defineProperty(Navigator.prototype, 'webdriver', {
          get: () => false,
          configurable: true,
        })
      } catch { /* noop */ }

      // (S2) window.chrome — objeto presente en Chrome real, ausente en
      //      headless. Lo creamos con `runtime` mínimo para que no se note.
      try {
        if (!window.chrome) {
          window.chrome = {
            runtime: {},
            loadTimes: function () {},
            csi: function () {},
            app: { isInstalled: false, InstallState: {}, RunningState: {} },
          }
        } else if (!window.chrome.runtime) {
          window.chrome.runtime = {}
        }
      } catch { /* noop */ }

      // (S3) navigator.plugins — Chrome real devuelve un PluginArray con
      //      3+ plugins (PDF viewer, native client, etc). Headless lo deja
      //      vacío. Falsificamos el length para parecer un navegador con PDF.
      try {
        const fakePlugins = [
          { name: 'PDF Viewer',            filename: 'internal-pdf-viewer',   description: 'Portable Document Format' },
          { name: 'Chrome PDF Viewer',     filename: 'internal-pdf-viewer',   description: 'Portable Document Format' },
          { name: 'Chromium PDF Viewer',   filename: 'internal-pdf-viewer',   description: 'Portable Document Format' },
          { name: 'Microsoft Edge PDF Viewer', filename: 'internal-pdf-viewer', description: 'Portable Document Format' },
          { name: 'WebKit built-in PDF',   filename: 'internal-pdf-viewer',   description: 'Portable Document Format' },
        ]
        Object.defineProperty(Navigator.prototype, 'plugins', {
          get: () => {
            const arr = fakePlugins.slice()
            arr.item = (i) => arr[i] || null
            arr.namedItem = (n) => arr.find((p) => p.name === n) || null
            arr.refresh = () => {}
            return arr
          },
          configurable: true,
        })
        Object.defineProperty(Navigator.prototype, 'mimeTypes', {
          get: () => {
            const mimes = [{ type: 'application/pdf', suffixes: 'pdf', description: '' }]
            mimes.item = (i) => mimes[i] || null
            mimes.namedItem = (n) => mimes.find((m) => m.type === n) || null
            return mimes
          },
          configurable: true,
        })
      } catch { /* noop */ }

      // (S4) navigator.languages — Playwright a veces lo deja como un único
      //      idioma; navegadores reales suelen tener 2+ (primario + fallback).
      try {
        Object.defineProperty(Navigator.prototype, 'languages', {
          get: () => ['es-CO', 'es', 'en-US', 'en'],
          configurable: true,
        })
      } catch { /* noop */ }

      // (S5) Permissions API — en headless, `navigator.permissions.query`
      //      devuelve `denied` para notifications mientras `Notification.permission`
      //      dice `default`. Ese desajuste es un red-flag clásico. Lo alineamos.
      try {
        const origQuery = navigator.permissions && navigator.permissions.query
        if (origQuery) {
          const patched = function (params) {
            if (params && params.name === 'notifications') {
              return Promise.resolve({ state: Notification.permission, onchange: null })
            }
            return origQuery.apply(this, [params])
          }
          try { navigator.permissions.query = makeStealth(patched, origQuery) } catch { /* noop */ }
        }
      } catch { /* noop */ }

      // (S6) WebGL vendor/renderer — algunos anti-bots leen estos strings
      //      y en headless devuelven "Brian Paul"/"Mesa OffScreen" o "Google
      //      Inc."/"SwiftShader", delatando el entorno. Devolvemos valores
      //      plausibles de un Mac común (UA ya simula Mac).
      try {
        const getParamProto = WebGLRenderingContext.prototype.getParameter
        const patched = function (parameter) {
          // UNMASKED_VENDOR_WEBGL / UNMASKED_RENDERER_WEBGL (extensiones).
          if (parameter === 37445) return 'Intel Inc.'
          if (parameter === 37446) return 'Intel Iris OpenGL Engine'
          return getParamProto.apply(this, [parameter])
        }
        WebGLRenderingContext.prototype.getParameter = makeStealth(patched, getParamProto)
      } catch { /* noop */ }

      // (1) Location.prototype.reload — el caso más común.
      try {
        const origReload = Location.prototype.reload
        const patched = function (...args) {
          if (window.__scraper_frozen) {
            window.__scraper_blockedReloads.push({
              kind: 'reload', ts: Date.now(), url: location.href,
            })
            return
          }
          return origReload.apply(this, args)
        }
        Location.prototype.reload = makeStealth(patched, origReload)
      } catch { /* noop */ }

      // (2) Location.prototype.replace — usado por redirects tras login.
      try {
        const origReplace = Location.prototype.replace
        const patched = function (url, ...args) {
          if (window.__scraper_frozen && !isCartLike(url)) {
            window.__scraper_blockedReloads.push({
              kind: 'replace', url: String(url || ''), ts: Date.now(),
            })
            return
          }
          return origReplace.apply(this, [url, ...args])
        }
        Location.prototype.replace = makeStealth(patched, origReplace)
      } catch { /* noop */ }

      // (3) Location.prototype.assign — similar a replace pero sin reemplazar history.
      try {
        const origAssign = Location.prototype.assign
        const patched = function (url, ...args) {
          if (window.__scraper_frozen && !isCartLike(url)) {
            window.__scraper_blockedReloads.push({
              kind: 'assign', url: String(url || ''), ts: Date.now(),
            })
            return
          }
          return origAssign.apply(this, [url, ...args])
        }
        Location.prototype.assign = makeStealth(patched, origAssign)
      } catch { /* noop */ }

      // (4) Setter de location.href — REMOVIDO (ABR-26).
      //     Antes hacíamos Object.defineProperty(window, 'location', {...})
      //     que reemplaza la propiedad entera del window. Eso era la pieza
      //     más detectable de todo el init-script: cualquier anti-bot
      //     compara `Object.getOwnPropertyDescriptor(window, 'location')`
      //     contra el descriptor esperado y nos delataba.
      //
      //     Los patches (1)-(3) sobre Location.prototype.* ya cubren
      //     `window.location.reload()`, `window.location.replace(...)` y
      //     `window.location.assign(...)` que son las 3 formas más comunes
      //     de reload. Queda sin cubrir el caso `window.location = '...'`
      //     literal, pero en PWA Studio eso casi nunca ocurre (React usa
      //     history.push, no location directa).

      // (5) history.go(0) — recarga via History API.
      try {
        const origGo = History.prototype.go
        const patched = function (n) {
          if (window.__scraper_frozen && (n === 0 || n === undefined)) {
            window.__scraper_blockedReloads.push({ kind: 'history-go-0', ts: Date.now() })
            return
          }
          return origGo.apply(this, [n])
        }
        History.prototype.go = makeStealth(patched, origGo)
      } catch { /* noop */ }

      // (6) Meta refresh — algunos sites insertan <meta http-equiv="refresh">
      //     dinámicamente tras geo-lookup. Observamos el <head> y borramos.
      try {
        const mo = new MutationObserver(() => {
          if (!window.__scraper_frozen) return
          const metas = document.head?.querySelectorAll('meta[http-equiv="refresh" i]')
          metas?.forEach((m) => {
            window.__scraper_blockedReloads.push({
              kind: 'meta-refresh', content: m.getAttribute('content'), ts: Date.now(),
            })
            m.remove()
          })
        })
        const attach = () => {
          if (document.head) mo.observe(document.head, { childList: true, subtree: false })
          else setTimeout(attach, 50)
        }
        attach()
      } catch { /* noop */ }
    })
  }

  const page = await ctx.newPage()

  // Bloqueamos analytics/ads para acelerar — no afectan el DOM del producto.
  await page.route('**/*', (route) => {
    const u = route.request().url()
    if (
      /google-analytics|googletagmanager|facebook\.net|hotjar|clarity|doubleclick|optimizely|segment\.io/.test(u)
    ) return route.abort()
    return route.continue()
  })

  // ── Tracking de navegaciones y pestañas abiertas por el contexto ────────
  //
  // El usuario reportó: el sitio redirige correctamente a /cart con el
  // producto visible, pero después algo (re-hidratación de PWA Studio,
  // apertura de una nueva pestaña, o un reload forzado por el propio
  // site.js) hace que /cart termine vacío y perdamos el resumen.
  //
  // Acá registramos TODAS las navegaciones del frame principal, cualquier
  // apertura de nueva pestaña, y los reloads. `activePage` siempre apunta
  // al último page handle activo — si el sitio abre el carrito en una tab
  // nueva, actualizamos la referencia para seguir trabajando sobre esa.
  const navHistory = []
  let activePage  = page
  const recordNav = (kind, extra = {}) => {
    const entry = { ts: Date.now(), kind, url: extra.url || null, ...extra }
    navHistory.push(entry)
    // Emitimos al timeline del panel de debug para que el usuario vea
    // exactamente CUÁNDO el sitio redirige, abre una pestaña nueva o
    // recarga la página (que es el síntoma que nos vació el /cart).
    if (typeof opts.onCartEvent === 'function') {
      try {
        opts.onCartEvent('cart-nav-change', {
          url:             extra.url || null,
          navKind:         kind,
          sku:             opts.sku || null,
          nombre_producto: opts.nombre_producto || null,
        })
      } catch { /* noop */ }
    }
  }
  if (opts.cartFlow) {
    page.on('framenavigated', (frame) => {
      if (frame === page.mainFrame()) {
        recordNav('framenavigated', { url: frame.url() })
      }
    })
    page.on('load', () => {
      recordNav('load', { url: page.url() })
    })
    ctx.on('page', (newPage) => {
      recordNav('new-page', { url: newPage.url() })
      // Si el sitio abre /cart en una pestaña nueva (target=_blank o
      // window.open), pasamos a trabajar con esa pestaña. Esperamos su
      // primer load para poder leer la URL real.
      newPage.waitForLoadState('domcontentloaded', { timeout: 8000 })
        .then(() => {
          const u = newPage.url()
          recordNav('new-page-loaded', { url: u })
          if (/\/(cart|carrito|checkout)/i.test(u)) {
            activePage = newPage
            recordNav('switched-active-page', { url: u })
          }
        })
        .catch(() => {})
    })

    // ── LOGGER PASIVO DE GRAPHQL (ABR-26) ───────────────────────────────
    //
    // Diagnóstico sin intervención: escuchamos TODAS las respuestas HTTP
    // y capturamos el body de las que sean `addProductsToCart` u operaciones
    // relacionadas al cart. Con esto, en el próximo run tenemos evidencia
    // concreta de por qué el cart queda vacío:
    //
    //   · HTTP 200 + data.addProductsToCart.cart.items = [] → bot-detection
    //     silent-drop. La mutación se aceptó pero el backend descartó el
    //     item. Solución: más stealth (ya añadido), rotar UA, etc.
    //
    //   · HTTP 200 + errors: [...] → error real con mensaje. El backend
    //     nos dice qué faltó (ej. "selected_options required", "invalid cart_id").
    //
    //   · HTTP 4xx/5xx → falla de red o auth. Nos indica cart_id expirado
    //     o problema de sesión.
    //
    // NO modificamos la respuesta ni el request: solo leemos el body y
    // emitimos al timeline del debug panel. Si parsear el body falla, lo
    // registramos con el raw truncado.
    const isCartMutation = (body) => {
      if (!body) return false
      const s = String(body)
      return /addProductsToCart|addProductToCart|addSimpleProductsToCart|addConfigurableProductsToCart|addBundleProductsToCart|createEmptyCart|addProductsToRequisitionList/i.test(s)
    }
    ctx.on('response', async (response) => {
      try {
        const req = response.request()
        const url = req.url()
        if (!/\/graphql(\?|$)/i.test(url)) return
        // Filtramos también por método (las queries suelen ir por GET y no
        // nos interesan para el cart; las mutations van por POST).
        const method = req.method()
        const postBody = req.postData() || ''
        const bodyLooksCart = isCartMutation(postBody) || isCartMutation(url)
        if (!bodyLooksCart) return
        const status = response.status()
        let jsonBody = null
        let rawPreview = null
        try {
          jsonBody = await response.json()
        } catch {
          try {
            const txt = await response.text()
            rawPreview = (txt || '').slice(0, 800)
          } catch { /* noop */ }
        }
        // Intentamos identificar la operación dentro del post body: Apollo
        // suele mandar `{ operationName, query, variables }`. Extraemos para
        // que el evento en el timeline diga "addProductsToCart" o lo que sea.
        let operationName = null
        let variables     = null
        try {
          const parsed = JSON.parse(postBody)
          const arr = Array.isArray(parsed) ? parsed : [parsed]
          operationName = arr.map((p) => p?.operationName).filter(Boolean).join('+') || null
          variables     = arr[0]?.variables || null
        } catch { /* postBody no es JSON (multipart u otros) */ }
        // Resumir el cart resultante si viene en la respuesta.
        let resultSummary = null
        try {
          const root = jsonBody?.data || (Array.isArray(jsonBody) ? jsonBody[0]?.data : null)
          const cartLike =
            root?.addProductsToCart?.cart ||
            root?.addProductToCart?.cart ||
            root?.addSimpleProductsToCart?.cart ||
            root?.addConfigurableProductsToCart?.cart ||
            root?.addBundleProductsToCart?.cart ||
            null
          if (cartLike) {
            resultSummary = {
              total_quantity: cartLike.total_quantity ?? null,
              items_count:    Array.isArray(cartLike.items) ? cartLike.items.length : null,
              items_skus:     Array.isArray(cartLike.items)
                ? cartLike.items.map((i) => i?.product?.sku || i?.sku || null).filter(Boolean).slice(0, 5)
                : null,
            }
          }
          // user_errors (Magento los mete en la raíz de la mutation, no dentro
          // del cart). Muy útil para ver el rechazo concreto.
          const userErrors =
            root?.addProductsToCart?.user_errors ||
            root?.addProductToCart?.user_errors ||
            null
          if (userErrors && userErrors.length) {
            resultSummary = resultSummary || {}
            resultSummary.user_errors = userErrors.slice(0, 5)
          }
          // Errores a nivel GraphQL (raíz del JSON).
          const rootErrors = jsonBody?.errors || (Array.isArray(jsonBody) ? jsonBody[0]?.errors : null)
          if (rootErrors && rootErrors.length) {
            resultSummary = resultSummary || {}
            resultSummary.graphql_errors = rootErrors.map((e) => ({
              message: e?.message?.slice?.(0, 240) || null,
              path:    e?.path || null,
            })).slice(0, 5)
          }
        } catch { /* noop */ }
        if (typeof opts.onCartEvent === 'function') {
          try {
            opts.onCartEvent('cart-graphql-mutation', {
              operationName,
              method,
              status,
              url,
              variables:     variables ? JSON.stringify(variables).slice(0, 400) : null,
              resultSummary,
              rawPreview,
              sku:             opts.sku || null,
              nombre_producto: opts.nombre_producto || null,
            })
          } catch { /* noop */ }
        }
      } catch { /* noop — nunca queremos que el logger tire el flujo */ }
    })
  }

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

    // 🧊 FREEZE TEMPRANO: activamos el bloqueador de reloads NI BIEN el DOM
    //    está listo, antes de que React hidrate y antes de que aparezca el
    //    modal de geo. Nuestro target URL ya incluye el locale correcto
    //    (/co, /cl, /mx, etc.) así que NO necesitamos el auto-redirect por
    //    country-detection — si el sitio lo intenta, lo bloqueamos.
    //    Las navegaciones a /cart SIEMPRE pasan (whitelist en el init-script),
    //    así que el auto-redirect del click "Agregar al carrito" sigue OK.
    if (opts.cartFlow) {
      try {
        await page.evaluate(() => { window.__scraper_frozen = true })
      } catch { /* página todavía no hidrató suficiente — se re-activa abajo */ }
    }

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

    // Cierre de modales bloqueantes (cookies, país, newsletter). Esto es
    // CRÍTICO en /cl/ porque lentesplus suele mostrar el modal geo al
    // primer render; si no lo cerramos, los clicks en los selects de
    // receta caen encima del overlay y el flujo de carrito nunca arranca.
    try {
      const initialDismissed = await dismissBlockingModals(page, { snap: null })
      if (initialDismissed.length > 0) {
        // Mini settle para que el layout reflowee tras el cierre del modal.
        await page.waitForTimeout(300)
        result.modalsDismissed = initialDismissed
      }
    } catch { /* noop */ }

    // 🧊 FREEZE: activamos el bloqueador de reloads ahora que la PDP ya
    //   hidrató y los modales iniciales (geo/cookies) ya fueron cerrados.
    //   A partir de acá, cualquier `location.reload()`, `location.replace(...)`,
    //   `location.href = ...` o `history.go(0)` que el sitio intente disparar
    //   queda registrado en `window.__scraper_blockedReloads` y NO sucede.
    //   Las navegaciones a /cart siguen pasando (whitelist por URL), así que
    //   el auto-redirect del click "Agregar al carrito" funciona sin cambios.
    if (opts.cartFlow) {
      try {
        await page.evaluate(() => { window.__scraper_frozen = true })
      } catch { /* el evaluate puede fallar si la página reloaded — reintentamos abajo */ }
    }

    // 1) Extracción PDP — SÓLO si el flujo no es de carrito. Para Tier Price /
    //    Obsequios / Pack el precio no vive en la PDP (está en el carrito),
    //    así que saltarnos este paso:
    //      (a) evita falsos "no hay precio tachado" que rompían el flujo,
    //      (b) nos ahorra esperas y re-renders innecesarios,
    //      (c) garantiza que llegamos al cart flow aunque el extractor PDP
    //          fallara por selectores distintos entre temas.
    //    Aún así grabamos datos mínimos (título, URL) para trazabilidad.
    if (opts.cartFlow) {
      try {
        const pdpMin = await page.evaluate(() => {
          const titleEl =
            document.querySelector('[class*="productFullDetail-productName-"]') ||
            document.querySelector('h1[itemprop="name"]') ||
            document.querySelector('h1.product-title') ||
            document.querySelector('h1')
          return {
            title:     titleEl ? titleEl.textContent.trim().replace(/\s+/g, ' ') : null,
            pageTitle: document.title,
            url:       location.href,
            pdpSkippedReason: 'cart-flow',
          }
        })
        result.data = pdpMin
      } catch (err) {
        // Ni siquiera podemos leer el título — no bloqueamos: seguimos al cart.
        result.data = { pdpSkippedReason: 'cart-flow', pdpReadError: err?.message || String(err) }
      }
    } else {
      // Flujo normal (precio tachado, volumen-en-PDP): extraemos todo y si
      // algo falla lo aislamos para no matar el scrape.
      try {
        result.data = await page.evaluate(extractPagePromo)
      } catch (err) {
        result.data = { pdpReadError: err?.message || String(err) }
      }

      // 2) Volumen "lleve X pague Y" en la PDP (sin cart flow): click tier + re-extract.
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
              const qm = txt.match(/(\d{1,3})\s*(?:cajas?|unidades?|lentes?|pack)/i)
              if (qm && parseInt(qm[1], 10) === qty) {
                el.click()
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
            await page.waitForTimeout(600)
            const dataAfter = await page.evaluate(extractPagePromo)
            result.data = {
              ...result.data,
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
          result.data = { ...(result.data || {}), tierClickError: err?.message || String(err) }
        }
      }
    }

    // 3) Flujo de CARRITO — para promos que requieren simular compra
    //    (Tier Price, Obsequios, Pack). Llena la receta, ajusta cantidad,
    //    agrega al carrito, espera la confirmación de la API y lee el
    //    resumen del carrito.
    //
    //    `opts.onCartEvent(stage, payload)` es opcional y, si está presente,
    //    el scraper lo llama en cada paso para que el caller (server.js)
    //    pueda emitir entradas en el log de eventos en vivo.
    if (opts.cartFlow) {
      // runTag declarado arriba (mismo para screenshots + video).
      const emit = (stage, payload = {}) => {
        if (typeof opts.onCartEvent === 'function') {
          try { opts.onCartEvent(stage, { url, sku: opts.sku || null, nombre_producto: opts.nombre_producto || null, ...payload }) }
          catch { /* noop */ }
        }
      }

      // Guarda una screenshot y emite el path como evento. Si el archivo
      // no se puede crear, no bloqueamos el flujo. `description` es legible
      // para el panel de debug (ej. "Antes de click Agregar al carrito").
      const snap = async (label, description = null, { fullPage = false } = {}) => {
        const file = path.join(DEBUG_DIR, `${runTag}-${label}.png`)
        const takenAt = Date.now()
        // Usamos `activePage` — si el sitio abrió /cart en una pestaña nueva,
        // queremos el screenshot de ESA pestaña, no la original vacía.
        const tgt = (typeof activePage !== 'undefined' && activePage) ? activePage : page
        try {
          await tgt.screenshot({ path: file, fullPage })
          const rec = {
            label,
            description,
            file: path.basename(file),
            takenAt,
          }
          cart.snapshots.push(rec)
          emit('cart-snapshot', rec)
          return rec
        } catch (err) {
          const rec = {
            label,
            description,
            error: err?.message || String(err),
            takenAt,
          }
          cart.snapshots.push(rec)
          emit('cart-snapshot', rec)
          return rec
        }
      }

      const cart = {
        ok:               false,
        prescriptionFill: [],
        quantity:         null,
        addedToCart:      false,
        addBtnFound:      false,
        mutationSeen:     false,   // true si Playwright vio la mutation addProductsToCart
        mutationStatus:   null,
        cartUrl:          null,
        summary:          null,
        reasons:          [],
        snapshots:        [],
        // Estados visibles de los campos de receta + qty ANTES del add-to-cart.
        // Útil para depurar "los datos no se diligenciaron".
        preAddSnapshot:   null,
      }

      emit('cart-flow-start', { qtyTarget: opts.qtyTarget ?? 1 })

      try {
        // 3.0. Snapshot inicial de la PDP — qué ve el scraper al llegar.
        await snap('00-initial-pdp', 'PDP recién cargada, antes de tocar nada')

        // 3.0.b. Modal geo/cookies puede haber aparecido tras el settle
        //        delay (se monta en un segundo render en Chile/México).
        //        Volvemos a barrer antes de tocar selects para asegurar
        //        que ningún overlay nos esté comiendo los clicks.
        try {
          const pre = await dismissBlockingModals(page, { snap })
          if (pre.length > 0) {
            emit('cart-modals-dismissed', { at: 'pre-receta', dismissed: pre })
          }
        } catch { /* noop */ }

        // 3.1. Llenar campos de receta cuando existen.
        //
        // Tomamos un snapshot ANTES y DESPUÉS de cada campo (via el helper
        // `snap` pasado a pickFromCustomSelect). El helper sólo se ejecuta
        // si el campo realmente existe, así que los fields inexistentes
        // no ensucian la galería de debug.
        for (const f of PRESCRIPTION_DEFAULTS) {
          const info = await pickFromCustomSelect(page, f, { snap })
          cart.prescriptionFill.push(info)
          emit('cart-prescription-field', {
            label:  info.label,
            fieldId: info.fieldId || f.fieldId,
            value:  f.value,
            ok:     !!info.ok,
            via:    info.via || null,
            reason: info.reason || null,
            text:   info.text || null,
          })
          if (info.ok) await page.waitForTimeout(200)
        }
        const filled  = cart.prescriptionFill.filter((x) => x.ok).map((x) => x.label)
        const skipped = cart.prescriptionFill.filter((x) => x.skipped).map((x) => x.label)
        const failed  = cart.prescriptionFill.filter((x) => x.skipped === false && x.ok === false).map((x) => x.label)
        emit('cart-prescription', { filled, skipped, failed })

        if (filled.length > 0 || failed.length > 0) {
          await snap('01a-after-receta', `Tras llenar receta (ok: ${filled.length}, falló: ${failed.length})`)
        }

        // 3.1.b. Verificación: leer el texto visible de cada trigger. Si algún
        //        campo muestra "Elegir" significa que, aunque clickeamos la
        //        opción, el estado no se actualizó (carga async, cambio de
        //        DOM por re-render, etc). Reintentamos UNA vez los campos
        //        problemáticos antes de cerrar el loop.
        {
          const verified = await verifyPrescriptionSelects(page, cart.prescriptionFill, { snap })
          cart.prescriptionFill = verified.fills

          if (!verified.allValidated) {
            const toRetry = verified.fills
              .filter((f) => !f.skipped && f.validated === false)
              .map((f) => PRESCRIPTION_DEFAULTS.find((d) => d.fieldId === f.fieldId))
              .filter(Boolean)

            emit('cart-prescription-retry', {
              retryLabels: toRetry.map((f) => f.label),
              note: 'Algunos triggers quedaron en "Elegir"; reintentando una vez.',
            })

            for (const f of toRetry) {
              const info = await pickFromCustomSelect(page, f, { snap })
              const idx  = cart.prescriptionFill.findIndex((x) => x.fieldId === f.fieldId)
              if (idx >= 0) cart.prescriptionFill[idx] = { ...info, retried: true }
              if (info.ok) await page.waitForTimeout(200)
            }

            const re = await verifyPrescriptionSelects(page, cart.prescriptionFill, { snap })
            cart.prescriptionFill = re.fills

            if (!re.allValidated) {
              // 3.1.c. Fallback agresivo: buscamos CUALQUIER botón cuyo texto
              //        sea "Elegir" (según la XPath que señaló David) y le
              //        damos el primer td de la tabla de opciones. Esto cubre
              //        campos que no están en PRESCRIPTION_DEFAULTS o ids que
              //        cambiaron en la PDP.
              emit('cart-prescription-retry', {
                note: 'Fallback: barriendo todos los botones "Elegir" y eligiendo el primer td.',
                stage: 'elegir-sweep',
              })
              const sweep = await fillAllElegirButtons(page, { snap })
              cart.prescriptionElegirSweep = sweep
              emit('cart-prescription-elegir-sweep', {
                filled: sweep.totalFilled,
                passes: sweep.passes.length,
              })

              // Reverificamos POST sweep.
              const post = await verifyPrescriptionSelects(page, cart.prescriptionFill, { snap })
              cart.prescriptionFill = post.fills

              // Además releemos buttons placeholder en el DOM directamente
              // para detectar placeholder en campos que no mapeamos por id.
              const remainingPlaceholderButtons = await page.evaluate(() => {
                const norm = (x) => String(x == null ? '' : x).toLowerCase()
                  .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
                  .replace(/\s+/g, ' ').trim()
                const isPh = (t) => {
                  const n = norm(t)
                  return n === '' || n === 'elegir' || n === 'seleccionar' ||
                    n === 'seleccione' || n.startsWith('elegir') ||
                    n.startsWith('seleccion') || n === '--'
                }
                return Array.from(document.querySelectorAll('form section button, form button'))
                  .filter((b) => isPh((b.innerText || b.textContent || '').trim()))
                  .map((b) => (b.innerText || b.textContent || '').trim().slice(0, 30))
              }).catch(() => [])

              const idStillBad = post.fills
                .filter((f) => !f.skipped && f.validated === false)
                .map((f) => f.label)

              if (idStillBad.length > 0 || remainingPlaceholderButtons.length > 0) {
                const stillBad = [...idStillBad, ...remainingPlaceholderButtons]
                cart.reasons.push(
                  `Los siguientes campos de receta quedaron sin valor (muestran "Elegir"): ${stillBad.join(', ')}. ` +
                  `El botón Agregar al carrito se queda deshabilitado y el flujo se aborta.`,
                )
                cart.prescriptionAborted = true
                emit('cart-prescription-invalid', {
                  labels: stillBad,
                  abort:  true,
                  afterSweep: sweep.totalFilled,
                })
                // Saltamos directo al final del flujo: no hay caso clickear
                // Agregar al carrito si el botón está disabled.
                await snap('01b-before-add-cart',
                  `ABORTO: faltan valores en ${stillBad.join(', ')} — botón Add to Cart deshabilitado.`,
                  { fullPage: true },
                )
              }
            }
          }
        }

        // Si la validación de receta falló, saltamos qty + add-to-cart:
        // el botón está deshabilitado, no tiene sentido gastar clicks.
        if (cart.prescriptionAborted) {
          emit('cart-flow-end', { ok: false, aborted: 'prescription-placeholder', reasons: cart.reasons })
          result.data = { ...(result.data || {}), cart }
        } else {

        // 3.2. Subir cantidad con clicks al div:nth-child(3) del wrapper
        //      de cantidad (el botón "+" del sitio). Verificamos contra el
        //      texto del div:nth-child(2).
        const qtyTarget = Number.isFinite(opts.qtyTarget) ? opts.qtyTarget : 1
        const qtyRes = await incrementQtyTo(page, qtyTarget, { snap })
        cart.quantity = qtyRes
        emit('cart-qty', {
          qtyTarget,
          qtyAchieved: qtyRes?.qty ?? null,
          ok:          !!qtyRes?.ok,
          via:         qtyRes?.via || null,
          clicks:      qtyRes?.clicks ?? null,
        })
        if (!qtyRes.ok) {
          cart.reasons.push(`No se pudo ajustar la cantidad a ${qtyTarget} cajas (quedó en ${qtyRes.qty ?? '—'}).`)
        }

        // Dump de los valores visibles en la ficha ANTES del add-to-cart —
        // sirve para depurar "los datos no se diligenciaron". Capturamos la
        // qty del input, los custom-selects de receta y cualquier campo visible.
        const preAdd = await page.evaluate(() => {
          const qtyEl = document.querySelector(
            'input[name="quantity"], input[class*="quantity"], input[class*="qty"], [data-test="qty-input"]'
          )
          const qtyVal = qtyEl ? (qtyEl.value ?? qtyEl.textContent) : null
          // Intentamos capturar los selects/botones con texto visible.
          const selects = Array.from(document.querySelectorAll(
            '[class*="customSelect"] [class*="value"], [class*="customSelect"] [class*="label"], ' +
            '[class*="prescription"] [class*="value"], select'
          )).slice(0, 20).map((el) => ({
            tag: el.tagName,
            cls: (el.className || '').toString().slice(0, 80),
            text: (el.innerText || el.textContent || el.value || '').trim().slice(0, 60),
          }))
          // Precio visible en la ficha (para contexto).
          const priceNow = document.querySelector('[class*="productFullDetail-priceNow"], [class*="priceNow"]')?.innerText?.trim() || null
          return { qtyVal, selects, priceNow, url: location.href, title: document.title }
        }).catch(() => null)
        cart.preAddSnapshot = preAdd
        emit('cart-pre-add-state', {
          qty: preAdd?.qtyVal ?? null,
          selectsCount: preAdd?.selects?.length ?? 0,
          priceNow: preAdd?.priceNow ?? null,
          selectsPreview: (preAdd?.selects || []).slice(0, 6),
        })

        // 3.2.b. DOUBLE CHECK previo al click — el usuario reportó que
        //        a veces los datos de receta NO se registran internamente
        //        aunque el texto visible diga lo contrario, y el botón
        //        queda disabled. Este helper:
        //          · reverifica cada select (texto ≠ "Elegir")
        //          · lee disabled/aria-disabled/clase del botón
        //          · re-llena los que estén mal
        //          · fuerza blur/change si los selects están bien pero el
        //            botón sigue disabled (a veces React no revalida solo)
        //        Hasta 3 pasadas antes de rendirse.
        const ready = await ensureReadyToAdd(page, {
          fills: cart.prescriptionFill,
          snap,
          emit,
          maxPasses: 3,
        })
        cart.prescriptionFill = ready.fills
        cart.addReadyCheck = {
          ready:   ready.ready,
          passes:  ready.passes,
          btn:     ready.btnState || null,
          pending: ready.pendingFields?.map((f) => f.label || f.fieldId) || [],
        }
        if (!ready.ready) {
          // No abortamos: aún así intentamos el click real (a veces el
          // atributo disabled es residual y el mouse real lo desbloquea).
          // Pero dejamos registro claro en el timeline + reasons.
          cart.reasons.push(
            `Double check falló tras ${ready.passes} pasadas: ` +
            (ready.pendingFields?.length
              ? `selects pendientes: ${(ready.pendingFields.map((f) => f.label || f.fieldId)).join(', ')}. `
              : '') +
            (ready.btnState && !ready.btnState.found
              ? 'Botón Agregar al carrito no localizado. '
              : '') +
            (ready.btnState && (ready.btnState.disabledAttr || ready.btnState.ariaDisabled || ready.btnState.hasDisabledClass)
              ? 'Botón sigue disabled al intentar el click. '
              : '')
          )
        }

        // ★ SCREENSHOT CRÍTICO 1 — datos diligenciados, justo antes de click.
        //   Con este screenshot el usuario puede verificar visualmente si los
        //   campos (receta, qty) quedaron como corresponde.
        await snap('01b-before-add-cart', 'Datos diligenciados, antes del click Agregar al carrito', { fullPage: true })

        // 🔥 DESCONGELAR LA PDP ANTES DEL CLICK
        //
        // El freeze nos protegió de que el banner de geo/cookies nos
        // recargara la PDP mientras llenábamos receta. AHORA que vamos
        // a clickear Agregar al carrito, desactivamos el freeze para
        // que:
        //   (a) PWA Studio pueda usar Location.prototype.* si lo
        //       necesita internamente tras la mutación GraphQL.
        //   (b) El redirect natural a /cart ocurra sin interferencia.
        //
        // El freeze se re-activa cuando aterrizamos en /cart (en el
        // bloque de polling de resumen), para proteger contra la
        // re-hidratación que vaciaba el carrito.
        try {
          await page.evaluate(() => { window.__scraper_frozen = false })
          emit('cart-unfreeze', { at: 'pre-click' })
        } catch { /* noop */ }

        // Pausa humana (ABR-26): 700-900ms de "pensamiento" antes de
        // apretar Agregar al carrito. Un usuario real no hace click 50ms
        // después de elegir el último valor del dropdown, y algunos
        // anti-bots puntúan la velocidad de interacción como señal de
        // automatización. Mantenerlo corto para no inflar el tiempo total.
        await page.waitForTimeout(750)

        // 3.3. Click en "Agregar al carrito" con helper robusto + espera
        //      de la mutación GraphQL (addProductsToCart / addProductToCart)
        //      para asegurarnos de que el backend confirmó la operación
        //      antes de navegar al carrito.
        const addBtn = await findAddToCartButton(page)
        cart.addBtnFound = !!addBtn
        if (!addBtn) {
          cart.reasons.push('No se encontró el botón "Agregar al carrito" en la ficha.')
          emit('cart-add-button', { found: false })
        } else {
          const btnText = await addBtn.evaluate((el) => (el.innerText || el.textContent || '').trim().slice(0, 60)).catch(() => null)
          emit('cart-add-button', { found: true, text: btnText })

          // Click con simulación real de mouse. La ÚNICA señal de éxito
          // aceptada es que el sitio nos redirija automáticamente a /cart
          // (o abra el drawer del mini-cart). Si no hay redirect, el click
          // no registró en el backend — no intentamos enmascararlo
          // navegando manualmente a /cart, porque eso daba falsos positivos
          // con "carrito vacío". Mejor marcar fallo y dejar que scrapeMany
          // reintente con un contexto de navegador fresco.
          const clickRes = await clickAddToCartRobust(page, addBtn, { snap, emit })
          cart.addClickAttempts = clickRes.attempts || []
          cart.addNavigatedTo   = clickRes.navigatedTo || null

          if (clickRes.ok) {
            cart.addedToCart = true
            // Como el sitio YA nos llevó al carrito (o al minicart), la
            // URL actual ya es /cart. Registramos la URL y evitamos la
            // navegación manual más abajo.
            cart.cartUrl = clickRes.navigatedTo || page.url()
            cart.autoNavigated = clickRes.confirmedBy?.how === 'url-redirect'
            emit('cart-added', {
              ok: true,
              via: clickRes.via,
              confirmedBy: clickRes.confirmedBy?.how || null,
              navigatedTo: clickRes.navigatedTo,
              attempts: cart.addClickAttempts.length,
            })
            // Settle corto para que la SPA termine de hidratar /cart antes
            // de que el extractor intente leer el resumen.
            await page.waitForTimeout(700)
            await snap('02-post-click',
              `Click OK (${clickRes.via}). Sitio redirigió a: ${cart.cartUrl} vía ${clickRes.confirmedBy?.how}.`,
            )
          } else {
            cart.addedToCart = false
            cart.autoNavigated = false
            cart.reasons.push(
              `El click en "Agregar al carrito" no registró en el backend: ${clickRes.error} ` +
              `Intentos: ${(cart.addClickAttempts || []).map((a) => a.via).join(' → ')}.`,
            )
            emit('cart-added', {
              ok: false,
              error: clickRes.error,
              attempts: cart.addClickAttempts,
            })
            await snap('02-post-click',
              `Click NO fue aceptado por el sitio tras ${(cart.addClickAttempts || []).length} intentos. ` +
              `La URL sigue en el PDP (no hubo redirect a /cart). El carrito va a estar vacío — se reintenta.`,
            )
          }
        }

        // 3.4. Navegar al carrito — SIMPLIFICADO (ABR-26):
        //
        //   A pedido del usuario: "el scrap no debe direccionar al
        //   carrito esto lo debe hacer la página automáticamente sin
        //   acciones externas".
        //
        //   ÚNICO camino aceptado:
        //     auto-redirect — el sitio nos llevó solo tras el click
        //     real al botón Agregar al carrito. Arrancamos
        //     `pollForSummary` sobre la página de /cart ya cargada.
        //
        //   Se ELIMINARON los fallbacks:
        //     · Click al link "Ir al carrito" del mini-cart drawer
        //       (acción del scraper, aunque fuera sobre un link del DOM).
        //     · page.goto('/cart') / '/carrito' / '/checkout/cart'
        //       (navegación forzada por el scraper).
        //
        //   Si el sitio no redirige por su cuenta → el producto no
        //   quedó agregado → fallo → scrapeMany reintenta con contexto
        //   fresco.
        //
        // NOTA: en iteraciones anteriores declarábamos acá un
        // `SUMMARY_SELECTORS` para usarlo desde fallbacks que ya
        // eliminamos. `pollForSummary` corre `extractCartSummary`
        // directamente sobre la página, así que ya no hace falta la
        // lista suelta de selectores.

        if (cart.addedToCart) {
          const u0 = new URL(url)
          const origin = u0.origin
          const firstSeg = u0.pathname.split('/').filter(Boolean)[0] || ''
          const localePrefix = /^[a-z]{2}(-[a-z]{2})?$/i.test(firstSeg) ? '/' + firstSeg : ''

          // URL del carrito preferida para re-navegar si la página se sale
          // por re-hidratación/reload (lo que estábamos viendo en el video).
          const preferredCartUrl = origin + localePrefix + '/cart'

          // Helper: ¿la URL es del carrito?
          const isCartUrl = (u) => {
            if (!u) return false
            try { return /\/(cart|carrito|checkout\/cart|checkout)(?:\/|$)/i.test(new URL(u).pathname) }
            catch { return false }
          }

          // `pollForSummary` reemplaza al antiguo `waitForSummary` + `page.evaluate`
          // separados. Ejecuta `extractCartSummary` cada 400ms y devuelve
          // apenas encuentra un total válido — así GANAMOS LA CARRERA contra
          // la re-hidratación que vacía el /cart tras cargarlo.
          //
          // Si durante el polling detectamos que la página salió de /cart
          // (nueva tab, reload a home, etc.), sólo lo registramos en el
          // timeline y seguimos polling. NO re-navegamos desde el scraper:
          // el usuario pidió que la propia página maneje la navegación.
          // Si no regresa sola → timeout → fallo → retry con contexto fresco.
          const pollForSummary = async (ms = 20000, intervalMs = 400) => {
            const deadline = Date.now() + ms
            let lastSummary = null
            while (Date.now() < deadline) {
              // `activePage` puede haber cambiado a una pestaña nueva si
              // el sitio abrió /cart en window.open (lo seguimos con los
              // listeners registrados arriba).
              const target = activePage
              try {
                const curUrl = target.url()
                // (1) Si la página se SALIÓ del carrito durante el polling,
                //     lo registramos para diagnóstico pero NO re-navegamos
                //     desde el scraper. El usuario pidió explícitamente:
                //     "que la misma página direccione al carrito y no lo
                //     haga el scrap". Seguimos polling; si la página vuelve
                //     sola, OK; si no, expira y marcamos fallo para retry.
                if (!isCartUrl(curUrl)) {
                  recordNav('off-cart-during-poll', { url: curUrl, note: 'no re-navegamos desde el scraper' })
                }
                // (2) Probamos leer el resumen ya mismo. Si el DOM todavía
                //     no pintó el priceSummary, `extractCartSummary` devuelve
                //     todos los valores en null — seguimos polling.
                const summary = await target.evaluate(extractCartSummary).catch(() => null)
                if (summary) {
                  lastSummary = summary
                  if (Number.isFinite(summary.total) && summary.total > 0) {
                    // ¡Tenemos un total! Leemos el debugDump adjunto en la
                    // MISMA ventana para evitar que la re-hidratación borre
                    // el DOM entre la lectura del summary y del dump.
                    const debugDump = await target.evaluate(() => {
                      const pickAll = (sel) => {
                        const els = Array.from(document.querySelectorAll(sel)).slice(0, 3)
                        return els.map((el) => ({
                          text: (el.innerText || '').trim().slice(0, 800),
                          html: (el.outerHTML || '').slice(0, 1500),
                        }))
                      }
                      return {
                        priceSummary: pickAll('[class*="priceSummary"]'),
                        cartSummary:  pickAll('[class*="cartSummary"]'),
                        orderSummary: pickAll('[class*="orderSummary"]'),
                        summaryGeneric: pickAll('[class*="summary"]'),
                        bodyExcerpt:  (document.body?.innerText || '').slice(0, 3000),
                        title:        document.title,
                        url:          location.href,
                      }
                    }).catch(() => null)
                    return { summary, debugDump, capturedUrl: target.url(), via: 'poll-valid-total' }
                  }
                }
              } catch { /* noop — seguimos polling */ }
              await new Promise((r) => setTimeout(r, intervalMs))
            }
            // Timeout: devolvemos lo mejor que tengamos (puede ser null).
            const debugDump = await activePage.evaluate(() => {
              const pickAll = (sel) => {
                const els = Array.from(document.querySelectorAll(sel)).slice(0, 3)
                return els.map((el) => ({
                  text: (el.innerText || '').trim().slice(0, 800),
                  html: (el.outerHTML || '').slice(0, 1500),
                }))
              }
              return {
                priceSummary: pickAll('[class*="priceSummary"]'),
                cartSummary:  pickAll('[class*="cartSummary"]'),
                orderSummary: pickAll('[class*="orderSummary"]'),
                summaryGeneric: pickAll('[class*="summary"]'),
                bodyExcerpt:  (document.body?.innerText || '').slice(0, 3000),
                title:        document.title,
                url:          location.href,
              }
            }).catch(() => null)
            return { summary: lastSummary, debugDump, capturedUrl: activePage.url(), via: 'poll-timeout' }
          }

          let opened = false
          let polledResult = null

          // (0) Si el sitio YA nos llevó al carrito (redirect automático
          //     tras el click real), el carrito ya está cargando. Arrancamos
          //     el polling de inmediato — así capturamos el summary en la
          //     PRIMERA ventana válida, antes de que una re-hidratación lo
          //     vacíe.
          if (cart.autoNavigated) {
            await activePage.waitForLoadState('domcontentloaded', { timeout: 10000 }).catch(() => {})
            // 🧊 RE-FREEZE: el init-script corre en cada nuevo documento,
            //   así que `window.__scraper_frozen` volvió a `false` al
            //   aterrizar en /cart. Lo activamos de nuevo AHORA, antes de
            //   que React termine de hidratar y el site intente recargar.
            try { await activePage.evaluate(() => { window.__scraper_frozen = true }) } catch { /* noop */ }
            // Compás corto para hidratación inicial de React (PWA Studio).
            await activePage.waitForTimeout(1200)
            polledResult = await pollForSummary(20000, 400)
            cart.cartUrl = polledResult?.capturedUrl || activePage.url()
            if (polledResult?.summary && Number.isFinite(polledResult.summary.total) && polledResult.summary.total > 0) {
              opened = true
              emit('cart-navigated', { tried: 'auto-redirect', how: polledResult.via, finalUrl: cart.cartUrl })
            } else {
              emit('cart-navigated', { tried: 'auto-redirect', note: 'en /cart pero no se consiguió total en ventana válida', finalUrl: activePage.url() })
            }
          }

          // (a) ELIMINADO (ABR-26) — antes acá hacíamos un click en el
          //     link "Ir al carrito" del mini-cart drawer si el sitio no
          //     había redirigido por su cuenta. El usuario pidió
          //     explícitamente que el scraper NO dispare ninguna acción
          //     de navegación: únicamente esperar a que la página
          //     redirija sola. Si llegamos acá sin `opened`, quiere
          //     decir que el sitio no nos llevó a /cart por su cuenta,
          //     y eso es un fallo real que hay que reintentar con
          //     contexto fresco, no enmascarar con clicks sintéticos.

          // (b) NO hacemos page.goto manual al carrito.
          //
          // Feedback del usuario (ABR-26): "hay que depurar esto
          // generando que la misma página web direccione al carrito y
          // no lo haga el scrap".
          //
          // Si llegamos acá significa que ni el auto-redirect tras el
          // click ni el click al mini-cart lograron mostrar un total
          // válido. Antes intentábamos `page.goto('/cart')` como
          // último recurso, pero eso enmascara el caso real: **el
          // producto no se agregó al carrito**. Navegar manualmente a
          // /cart nos da una página vacía y confunde el diagnóstico.
          //
          // Mejor marcar esto como fallo explícito y dejar que
          // scrapeMany reintente desde un contexto de navegador fresco.
          // Las variables `preferredCartUrl` / `origin` / `localePrefix`
          // quedan más arriba por si se necesitan en logs, pero no las
          // usamos para navegar.
          if (!opened) {
            cart.reasons.push(
              'El sitio NO redirigió al carrito por su cuenta tras el click. ' +
              'No forzamos page.goto("/cart") porque eso da un carrito vacío ' +
              '(el producto no quedó agregado en el backend). Se marca como ' +
              'fallo para que scrapeMany reintente con contexto fresco.',
            )
            cart.cartUrl = activePage.url()
            // Referenciamos los candidatos de cart sólo para no dejar variables
            // declaradas sin uso (eslint/TS). `preferredCartUrl` + origin/localePrefix
            // quedan arriba en caso de que queramos volver a habilitarlos.
            void preferredCartUrl
          }
          // Modal geo/cookies puede volver a aparecer al entrar a /cart
          //   (el sitio re-evalúa el overlay tras cada navegación dura).
          try {
            const onCart = await dismissBlockingModals(activePage, { snap })
            if (onCart.length > 0) {
              emit('cart-modals-dismissed', { at: 'cart-page', dismissed: onCart })
              await activePage.waitForTimeout(300)
            }
          } catch { /* noop */ }

          // ★ SCREENSHOT CRÍTICO 2 — página de carrito tal cual antes de
          //   consolidar el resumen. Sirve para comparar contra lo que
          //   logró extraer el polling.
          try {
            const file = path.join(DEBUG_DIR, `${runTag}-03-cart-loaded.png`)
            await activePage.screenshot({ path: file, fullPage: true })
            const rec = { label: '03-cart-loaded', description: 'Página de carrito cargada (activePage)', file: path.basename(file), takenAt: Date.now() }
            cart.snapshots.push(rec)
            emit('cart-snapshot', rec)
          } catch { /* noop */ }

          // Guardamos lo polled para que el bloque de extracción siguiente
          // lo use directamente (sin volver a consultar el DOM, que podría
          // haber sido vaciado mientras tanto).
          cart._polledResult = polledResult
        }

        // 3.5. Consolidar el resumen. PREFERIMOS el `polledResult` capturado
        //      dentro del loop `pollForSummary` — ese snapshot se tomó en
        //      la PRIMERA ventana en que el total era válido, antes de que
        //      cualquier re-hidratación vaciara el /cart. Sólo caemos al
        //      read-live si no tenemos nada del poll.
        {
          try {
            const polled = cart._polledResult || null
            let summary   = polled?.summary   || null
            let debugDump = polled?.debugDump || null

            // Fallback: si no tenemos nada del poll (p.ej. el flujo entró
            // por mini-cart click y /cart nunca llegó a renderizar un
            // total), intentamos un último read-live sobre `activePage`.
            if (!summary || !Number.isFinite(summary.total) || summary.total <= 0) {
              await activePage.waitForFunction(
                () => /\$\s*\d{1,3}(?:[.,]\d{3})+/.test(document.body?.innerText || ''),
                { timeout: 8000 },
              ).catch(() => {})
              const liveSummary = await activePage.evaluate(extractCartSummary).catch(() => null)
              const liveDump = await activePage.evaluate(() => {
                const pickAll = (sel) => {
                  const els = Array.from(document.querySelectorAll(sel)).slice(0, 3)
                  return els.map((el) => ({
                    text: (el.innerText || '').trim().slice(0, 800),
                    html: (el.outerHTML || '').slice(0, 1500),
                  }))
                }
                return {
                  priceSummary: pickAll('[class*="priceSummary"]'),
                  cartSummary:  pickAll('[class*="cartSummary"]'),
                  orderSummary: pickAll('[class*="orderSummary"]'),
                  summaryGeneric: pickAll('[class*="summary"]'),
                  bodyExcerpt:  (document.body?.innerText || '').slice(0, 3000),
                  title:        document.title,
                  url:          location.href,
                }
              }).catch(() => null)
              if (liveSummary) summary = liveSummary
              if (liveDump) debugDump = liveDump
            }

            cart.summary = summary
            cart.debugDump = debugDump

            const firstText = (arr) => (Array.isArray(arr) && arr[0]?.text) || null

            emit('cart-summary', {
              cartUrl:      cart.cartUrl || activePage.url(),
              capturedVia:  polled?.via || 'live-fallback',
              subtotal:     summary?.subtotal ?? null,
              discount:     summary?.discount ?? null,
              tax:          summary?.tax ?? null,
              total:        summary?.total ?? null,
              subtotalRaw:  summary?.subtotalRaw || null,
              discountRaw:  summary?.discountRaw || null,
              taxRaw:       summary?.taxRaw      || null,
              totalRaw:     summary?.totalRaw    || null,
              rawLines:     summary?.rawLines    || [],
              debugSummaryText:
                firstText(debugDump?.priceSummary) ||
                firstText(debugDump?.cartSummary)  ||
                firstText(debugDump?.orderSummary) ||
                firstText(debugDump?.summaryGeneric) ||
                (debugDump?.bodyExcerpt ? debugDump.bodyExcerpt.slice(0, 600) : null),
              pageTitle: debugDump?.title || null,
              navHistory: navHistory.slice(-20),
            })
          } catch (err) {
            cart.reasons.push(`No se pudo extraer el resumen del carrito: ${err?.message || err}.`)
            emit('cart-summary', {
              error:   err?.message || String(err),
              cartUrl: activePage.url(),
              navHistory: navHistory.slice(-20),
            })
          }
        }

        cart.ok = !!(cart.summary && cart.summary.total)
        // Snapshot final — útil si el resumen se leyó parcialmente, para
        // comparar contra el screenshot `03-cart-loaded`.
        await snap(
          cart.ok ? '04-extract-ok' : '04-extract-fail',
          cart.ok
            ? 'Después de leer el resumen (valores capturados)'
            : 'Después de intentar leer el resumen — no hay total'
        )

        // Drenar la lista de reloads bloqueados del browser para que el
        // usuario vea EN EL TIMELINE qué intentos de recarga cazamos.
        // Esto es clave para diagnosticar "el carrito se vacía solo".
        try {
          const blocked = await activePage.evaluate(() => {
            const arr = Array.isArray(window.__scraper_blockedReloads)
              ? window.__scraper_blockedReloads.slice()
              : []
            window.__scraper_blockedReloads = []
            return arr
          }).catch(() => [])
          if (Array.isArray(blocked) && blocked.length > 0) {
            cart.blockedReloads = blocked
            emit('cart-reloads-blocked', {
              count: blocked.length,
              reloads: blocked.slice(0, 20),
              finalUrl: activePage.url(),
            })
          }
        } catch { /* noop */ }

        result.data = { ...(result.data || {}), cart }
        emit('cart-flow-end', { ok: cart.ok, reasons: cart.reasons })
        } // cierre del else { } del guard prescriptionAborted
      } catch (err) {
        cart.reasons.push(`Flujo de carrito abortado: ${err?.message || err}.`)
        try { await snap('99-error', `Error: ${err?.message || String(err)}`) } catch { /* noop */ }
        result.data = { ...(result.data || {}), cart }
        emit('cart-flow-end', { ok: false, error: err?.message || String(err), reasons: cart.reasons })
      }
    }

    // El scrape se considera OK si:
    //   · tenemos data Y la página hidrató, o
    //   · tenemos un título de producto (señal mínima de PDP válida), o
    //   · el flujo de carrito produjo un resumen (aunque la PDP no haya
    //     extraído nada). Esto es clave para Tier Price: saltamos la PDP,
    //     así que la señal de "scrape válido" viene del carrito.
    const cart = result.data?.cart || null
    result.ok =
      !!result.data &&
      (result.hydrated ||
        !!result.data.title ||
        !!(cart && (cart.summary || cart.ok)))
  } catch (err) {
    result.error = err && err.message ? err.message : String(err)
  } finally {
    result.elapsedMs = Date.now() - started

    // Si grabamos video (sólo cartFlow), tenemos que:
    //  1) Capturar la referencia a page.video() ANTES de cerrar.
    //  2) Cerrar page + ctx (Playwright flushea el .webm en ctx.close()).
    //  3) Renombrar el archivo auto-generado a `${runTag}-flow.webm`
    //     para que matchee el naming de los screenshots.
    //  4) Emitir 'cart-video' con el nombre del archivo para que el
    //     frontend pueda mostrar el <video> inline en el panel.
    let videoHandle = null
    try { videoHandle = page.video() } catch { /* sin video */ }
    await page.close().catch(() => {})
    await ctx.close().catch(() => {})

    if (videoHandle && opts.cartFlow) {
      try {
        const autoPath = await videoHandle.path()
        if (autoPath) {
          const renamed = path.join(DEBUG_DIR, `${runTag}-flow.webm`)
          await fs.rename(autoPath, renamed).catch(async (e) => {
            // Si rename falla (cross-device / permisos), copiamos+borramos.
            await fs.copyFile(autoPath, renamed)
            await fs.unlink(autoPath).catch(() => {})
          })
          const videoFile = path.basename(renamed)
          result.data = result.data || {}
          result.data.cart = result.data.cart || {}
          result.data.cart.videoFile = videoFile
          if (typeof opts.onCartEvent === 'function') {
            try {
              opts.onCartEvent('cart-video', {
                url,
                sku:              opts.sku || null,
                nombre_producto:  opts.nombre_producto || null,
                file:             videoFile,
                videoUrl:        `/debug/cart/${videoFile}`,
              })
            } catch { /* noop */ }
          }
        }
      } catch {
        // No rompemos el flujo por fallo de video — screenshots bastan.
      }
    }
  }

  return result
}

// ──────────────────────────────────────────────────────────────────────────
// scrapeMany — corre N URLs con concurrencia controlada.
//   tasks: [{ id, url, meta }, ...]   meta es opaco, se devuelve tal cual.
//   onProgress(done, total, lastResult) opcional para streamear.
//
// Política de reintentos (pedido explícito):
//   · Si el task tiene cartFlow=true y el resultado no llega a leer el
//     resumen del carrito (cart.summary.total), se reintenta hasta 3 veces
//     totales (intento inicial + 2 retries). Entre intentos esperamos un
//     pequeño backoff lineal para no martillar al sitio.
//   · Si tras 3 intentos sigue fallando, el resultado final se marca con
//     `retryExhausted: true` y razones acumuladas, de modo que el clasificador
//     lo reporte como "missing" al front y el batch continúe con el siguiente
//     producto.
//   · Para tasks sin cartFlow (unitario / volumen) no reintentamos: la
//     lectura de precio es idempotente y reintentar no agrega información.
// ──────────────────────────────────────────────────────────────────────────
const MAX_CART_ATTEMPTS = 2

const isCartAttemptGood = (r) => {
  if (!r) return false
  const cart = r.data?.cart || null
  if (!cart) return false
  // La receta quedó abortada por campos en "Elegir": fallo duro, retry.
  if (cart.prescriptionAborted) return false
  if (!cart.addedToCart) return false
  if (!cart.summary || !Number.isFinite(cart.summary.total)) return false
  return true
}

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
        if (t.meta?.sku)                 perTaskOpts.sku           = t.meta.sku
        if (t.meta?.nombre_producto)     perTaskOpts.nombre_producto = t.meta.nombre_producto

        // Wrapper del onCartEvent para inyectar id+attempt.
        const wrapCartEvent = (attempt) => (stage, payload) => {
          if (typeof opts.onCartEvent === 'function') {
            try { opts.onCartEvent(stage, { id: t.id, attempt, ...payload }) } catch { /* noop */ }
          }
        }

        const maxAttempts = t.cartFlow ? MAX_CART_ATTEMPTS : 1
        let lastResult = null
        const attempts = []

        for (let attempt = 1; attempt <= maxAttempts; attempt++) {
          perTaskOpts.onCartEvent = wrapCartEvent(attempt)

          // Notificamos en el log que estamos entrando a un intento (útil
          // para que el frontend vea "intento 2 de 3" en el scrape log).
          if (t.cartFlow && attempt > 1 && typeof opts.onCartEvent === 'function') {
            try {
              opts.onCartEvent('cart-retry', {
                id:       t.id,
                attempt,
                maxAttempts,
                reasonsSoFar: lastResult?.data?.cart?.reasons?.slice(-2) || [],
              })
            } catch { /* noop */ }
          }

          const r = await scrapeSingle(t.url, perTaskOpts)
          attempts.push({
            attempt,
            ok:        isCartAttemptGood(r),
            cartOk:    !!r?.data?.cart?.ok,
            addedToCart: !!r?.data?.cart?.addedToCart,
            prescriptionAborted: !!r?.data?.cart?.prescriptionAborted,
            elapsedMs: r?.elapsedMs ?? null,
            reasons:   (r?.data?.cart?.reasons || []).slice(-3),
          })
          lastResult = r

          if (!t.cartFlow) break
          if (isCartAttemptGood(r)) break

          // Backoff entre intentos: 1s, 2s (lineal). Lo mantenemos corto para
          // no sumar demasiado al tiempo total del batch.
          if (attempt < maxAttempts) {
            await new Promise((res) => setTimeout(res, attempt * 1000))
          }
        }

        const finalOk = isCartAttemptGood(lastResult)
        if (t.cartFlow && !finalOk) {
          // Anotamos explícitamente que se agotaron los reintentos para que
          // el frontend lo distinga de un fallo de un solo intento.
          lastResult = lastResult || { url: t.url, ok: false, data: null }
          lastResult.data = lastResult.data || {}
          lastResult.data.cart = lastResult.data.cart || { reasons: [] }
          lastResult.data.cart.retryExhausted = true
          lastResult.data.cart.attempts = attempts
          lastResult.data.cart.reasons = [
            ...(lastResult.data.cart.reasons || []),
            `Se agotaron ${MAX_CART_ATTEMPTS} intentos sin poder leer el resumen del carrito.`,
          ]
          if (typeof opts.onCartEvent === 'function') {
            try {
              opts.onCartEvent('cart-retry-exhausted', {
                id: t.id,
                attempts: attempts.length,
                reasons:  lastResult.data.cart.reasons.slice(-3),
              })
            } catch { /* noop */ }
          }
        } else if (t.cartFlow && attempts.length > 1) {
          // Anotamos cuántos intentos tomó para mostrarlo en el detalle.
          lastResult.data = lastResult.data || {}
          lastResult.data.cart = lastResult.data.cart || {}
          lastResult.data.cart.attempts = attempts
        }

        done += 1
        const enriched = { id: t.id, meta: t.meta || null, ...lastResult }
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
