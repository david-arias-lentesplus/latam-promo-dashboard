// ============================================================================
// classifier.js — Compara la fila del CSV (expected) contra el snapshot del
// scrape (found) y produce un veredicto que la UI puede pintar como alerta.
//
// Veredictos posibles:
//   active            — promo vigente en el sitio y coincide con el sistema
//   pct-mismatch      — hay descuento unitario pero el % no coincide
//   tier-not-found    — promo de volumen, pero no existe el tier "lleve X"
//   tier-mismatch     — tier existe pero el precio no cuadra con "paga Y"
//   missing           — sin señal de promo (precio tachado, tiers ni copy)
//   out-of-stock      — producto agotado
//   no-url            — no hay URL mapeada
//   guess-url         — la URL fue adivinada y la PDP no resolvió
//   page-error        — la página falló al cargar
//   unknown           — datos insuficientes para decidir
//
// Cada veredicto incluye:
//   { verdict, severity, expected, observed, reasons[] }
//   severity ∈ 'ok' | 'warn' | 'error'
// ============================================================================

import { parsePromo } from './promoParser.js'

const TOLERANCE_PCT   = 2    // ± pp al comparar porcentajes
const TOLERANCE_PRICE = 0.02 // ± 2% al comparar precios (redondeos del sitio)
const TOLERANCE_MONEY = 0.03 // ± 3% al comparar totales del carrito (impuestos varían)

// Textos "humanos" que se muestran al usuario final en la UI. Los técnicos
// van en console/logs, pero las razones que aparecen en la card son así.
const msg = {
  noUrl:      'No tenemos URL del producto en lentesplus.com para este SKU. Agrégala desde el panel de Mapeo de URLs.',
  guessUrl:   'La URL se adivinó por el nombre del producto y no resolvió una ficha válida. Confírmala manualmente.',
  pageError:  (status, err) =>
    status === 404  ? 'La página del producto respondió 404: probablemente fue retirada del sitio.'
    : status === 403 ? 'lentesplus.com bloqueó la visita del bot (403). Reintenta con otra IP.'
    : status        ? `El sitio respondió con un error HTTP ${status} al abrir la ficha.`
    : err          ? `No se pudo abrir la ficha del producto (${err}).`
                   : 'No se pudo abrir la ficha del producto.',
  stockOut:   'El sitio marca el producto como agotado o sin stock — la promo no es visible.',
  noPrice:    'No encontramos el precio del producto en la ficha (selector productPrice vacío).',
  noMarked:   'El sitio muestra sólo el precio final, sin precio original tachado. No se puede calcular el % del descuento unitario visualmente.',
  noTiers:    (buy, pay) =>
    `El CSV dice "lleve ${buy} pague ${pay}", pero la ficha del producto no tiene la caja de promos por volumen.`,
  tierNotFound: (buy, options) =>
    `No encontramos la opción "${buy} cajas" en la caja de promos del sitio` +
    (options?.length ? ` (existen: ${options.join(', ')}).` : '.'),
  tierOk:     (buy, pay, total, base) =>
    `Promoción por volumen activa: ${buy} cajas por $${fmtN(total)}, equivale a pagar ${pay} unidades a $${fmtN(base)} c/u.`,
  pctOk:      (expected, observed, marked, now) =>
    `Descuento ${expected}% activo: el precio cambia de $${fmtN(marked)} a $${fmtN(now)} (${observed}% real, dentro del margen).`,
  pctDiff:    (expected, observed, marked, now) =>
    `El sitio aplica ${observed}% en vez del ${expected}% esperado ($${fmtN(marked)} → $${fmtN(now)}).`,
  tierDiff:   (buy, pay, observed, expected) =>
    `El pack de ${buy} cajas cuesta $${fmtN(observed)} pero, según "pague ${pay}", debería costar $${fmtN(expected)}.`,
  noSignal:   'La página no muestra ningún precio tachado, ni % OFF ni caja de promos: la promoción del CSV no aparece en el sitio.',
  activeFuzzy: 'Hay promoción visible en el sitio pero no tenemos cómo comparar el copy del CSV contra la página.',
  noExpected:  (observed, marked, now) =>
    `El sitio aplica ${observed}% ($${fmtN(marked)} → $${fmtN(now)}) pero el CSV no indica el % esperado para comparar.`,
  // ── Flujo de carrito (Tier Price / Obsequios / Pack) ────────────────────
  cartFillIssue: (labels) =>
    `No se pudieron rellenar algunos campos de la receta (${labels.join(', ')}). La promo se valida con los defaults disponibles.`,
  cartQtyIssue: (target, actual) =>
    `No logramos fijar la cantidad a ${target} cajas en la ficha (quedó en ${actual ?? '—'}). El carrito puede no reflejar la promo completa.`,
  cartNotAdded: (reasons) =>
    `No pudimos agregar el producto al carrito para validar la promo${reasons?.length ? `: ${reasons.join('; ')}` : '.'}`,
  cartNoSummary:
    'Agregamos el producto al carrito pero el sitio no mostró el resumen de precios (subtotal/total).',
  cartOk: (qty, subtotal, discount, total) =>
    `Promoción verificada en el carrito: ${qty} cajas por $${fmtN(total)} (subtotal $${fmtN(subtotal)}, descuento $${fmtN(discount)}).`,
  cartSubtotalDiff: (observed, expected) =>
    `El subtotal del carrito ($${fmtN(observed)}) no coincide con lo esperado ($${fmtN(expected)}): base por caja × cantidad.`,
  cartDiscountDiff: (observed, expected, pct) =>
    `El carrito descuenta $${fmtN(observed)} pero esperamos $${fmtN(expected)} (${pct}% sobre el subtotal).`,
  cartDiscountMissing: (pct) =>
    `Esperamos un descuento del ${pct}% en el carrito pero el resumen no muestra ninguno.`,
  cartNoExpectedPct:
    'El carrito muestra el resumen correctamente, pero el CSV no trae % esperado para comparar.',
  cartTotalInconsistent: (computed, shown) =>
    `El total del carrito ($${fmtN(shown)}) no cuadra con subtotal − descuento + impuesto ($${fmtN(computed)}).`,
}

const fmtN = (n) => Number.isFinite(n) ? Math.round(n).toLocaleString('es-CO') : '—'

const norm = (s) =>
  (s || '').toString().toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ').trim()

const normTipoPromo = (raw) => {
  if (!raw) return ''
  const s = String(raw)
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\-]+/g, ' ')
    .trim()
  if (/precio\s*tachado/.test(s))  return 'precio-tachado'
  if (/tier\s*price/.test(s))      return 'tier-price'
  if (/obsequio/.test(s))          return 'obsequios'
  if (/pack/.test(s))              return 'pack'
  return ''
}

// Inferencia defensiva: si el frontend no normalizó tipo_promo (porque el
// CSV no trae la columna explícita), lo deducimos de "Promocion marca",
// qty_max y descuento_marca. Mismo orden de prioridad que el frontend.
export const inferTipoPromoFromRow = (row) => {
  if (!row || typeof row !== 'object') return ''
  const promocion = String(row.promocion_marca || row['Promocion marca'] || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\-]+/g, ' ')
    .trim()

  if (/lleve\s*\d+\s*(y\s*)?pague\s*\d+/.test(promocion))  return 'tier-price'
  if (/pague\s*\d+\s*(y\s*)?lleve\s*\d+/.test(promocion))  return 'tier-price'
  if (/\b\d+\s*\+\s*\d+\b/.test(promocion))                return 'tier-price'
  if (/obsequio|regalo/.test(promocion))                   return 'obsequios'
  if (/\bpack\b/.test(promocion))                          return 'pack'

  const q = Number(row.qty_max ?? row['Qty Max promo'])
  if (Number.isFinite(q) && q > 1)                         return 'tier-price'

  const d = Number(row.descuento_marca ?? row['Descuento marca'])
  if (Number.isFinite(d) && d > 0)                         return 'precio-tachado'

  return ''
}

// Devuelve el tipo de promo definitivo: prefiere lo que vino normalizado
// del frontend, y si no hay nada, infiere desde la fila completa.
export const resolveTipoPromo = (row) => {
  const explicit = normTipoPromo(row?.tipo_promo || row?.tipo_promo_raw)
  if (explicit) return explicit
  return inferTipoPromoFromRow(row)
}

const needsCartFlow = (t) => t === 'tier-price' || t === 'obsequios' || t === 'pack'

export function classify({ row, scrape, urlInfo }) {
  const rule = parsePromo(row)
  // Si el frontend no envió tipo_promo normalizado (porque el CSV no tiene
  // la columna "Tipo Promo"), lo inferimos desde promocion_marca/qty_max.
  const tipoPromo = resolveTipoPromo(row)
  const expected = {
    sku:              row.sku,
    nombre:           row.nombre_producto,
    fabricante:       row.fabricante,
    copy:             rule.copy,
    tipo:             rule.tipo,
    tipoPromo,
    qtyMax:           toNumber(row.qty_max),
    descuentoPct:     rule.expectedPct,
    descuentoMarcaPct: rule.expectedMarcaPct,
    descuentoPropioPct: rule.expectedPropioPct,
    volumen:          rule.volumen,
    parseNotes:       rule.reasons,
  }

  // ─── 1. Sin URL ─────────────────────────────────────────────────────────
  if (!urlInfo || !urlInfo.url) {
    return mk('no-url', 'warn', expected, null, [msg.noUrl])
  }

  // ─── 2. URL adivinada y página inválida ─────────────────────────────────
  if (urlInfo.source === 'guess' && (!scrape || !scrape.ok)) {
    return mk('guess-url', 'warn', expected, scrape?.data || null, [msg.guessUrl])
  }

  // ─── 3. Página rota ─────────────────────────────────────────────────────
  if (!scrape || !scrape.ok) {
    return mk('page-error', 'error', expected, scrape?.data || null, [
      msg.pageError(scrape?.httpStatus, scrape?.error),
    ])
  }

  const data = scrape.data || {}
  const observed = {
    title:         data.title,
    priceNow:      data.priceNow,
    priceMarked:   data.priceMarked ?? data.priceWas ?? null,
    tiers:         Array.isArray(data.tiers) ? data.tiers : [],
    hasTierSection: !!data.hasTierSection,
    discountBadge: data.discountBadge,
    selectedTierQty: data.selectedTierQty ?? null,
    cart:          data.cart || null,
  }

  // ─── 4. Agotado ─────────────────────────────────────────────────────────
  if (data.stockOut) {
    return mk('out-of-stock', 'warn', expected, observed, [msg.stockOut])
  }

  // ─── 5. Ruteo por tipo de promoción ─────────────────────────────────────
  // Las promos con tag Tier Price / Obsequios / Pack se verifican con el
  // resumen del carrito. También caemos acá si el scraper corrió el flujo
  // de carrito aunque el tag no estuviera seteado.
  if (needsCartFlow(tipoPromo) || observed.cart) {
    return verifyCart(rule, row, expected, observed)
  }
  if (rule.tipo === 'volumen') return verifyVolumen(rule, expected, observed)
  if (rule.tipo === 'unitario') return verifyUnitario(rule, expected, observed)

  // Caso 'unknown': al menos validamos que haya alguna señal de promo
  const anySignal =
    (observed.priceMarked && observed.priceNow && observed.priceMarked > observed.priceNow) ||
    observed.tiers.length > 0 ||
    !!observed.discountBadge
  if (!anySignal) {
    return mk('missing', 'error', expected, observed, [msg.noSignal])
  }
  return mk('active', 'ok', expected, observed, [msg.activeFuzzy])
}

// ─── Verificador: promo UNITARIA (sólo porcentaje) ─────────────────────────
function verifyUnitario(rule, expected, observed) {
  const { priceNow, priceMarked } = observed

  // Caso A — Tenemos ambos precios: marked y now. Computamos % real.
  if (priceMarked && priceNow && priceMarked > priceNow) {
    const observedPct = Math.round((1 - priceNow / priceMarked) * 1000) / 10
    observed.observedPct = observedPct

    if (expected.descuentoPct == null) {
      // El CSV no trae % esperado — pero el sitio sí ofrece descuento.
      // Lo marcamos activo pero con warning para que el usuario lo revise.
      return mk('active', 'warn', expected, observed, [
        msg.noExpected(observedPct, priceMarked, priceNow),
      ])
    }

    const diff = Math.abs(observedPct - expected.descuentoPct)
    if (diff > TOLERANCE_PCT) {
      return mk('pct-mismatch', 'warn', expected, observed, [
        msg.pctDiff(expected.descuentoPct, observedPct, priceMarked, priceNow),
      ])
    }
    // ✅ Coincide → promo correcta.
    return mk('active', 'ok', expected, observed, [
      msg.pctOk(expected.descuentoPct, observedPct, priceMarked, priceNow),
    ])
  }

  // Caso B — Sólo precio actual, sin tachado. En muchas fichas el precio
  // "original" vive en `.productFullDetail-marked-...` pero no se scrapeó
  // por cambio de DOM. No podemos afirmar mismatch: lo marcamos warn con
  // texto claro.
  if (priceNow && !priceMarked) {
    const badgePct = extractPctFromText(observed.discountBadge)
    if (badgePct != null && expected.descuentoPct != null &&
        Math.abs(badgePct - expected.descuentoPct) <= TOLERANCE_PCT) {
      return mk('active', 'warn', expected, observed, [
        `El badge de ${badgePct}% del sitio coincide con el ${expected.descuentoPct}% esperado, aunque no se pudo leer el precio original tachado.`,
      ])
    }
    return mk('pct-mismatch', 'warn', expected, observed, [msg.noMarked])
  }

  // Caso C — No hay precio visible en absoluto.
  return mk('missing', 'error', expected, observed, [msg.noPrice])
}

// ─── Verificador: promo por CARRITO (Tier Price / Obsequios / Pack) ───────
//
// Flujo:
//   1. El scraper rellena la receta con defaults, sube la cantidad hasta
//      `qty_max` y agrega al carrito.
//   2. Navegamos a /cart y leemos el resumen (subtotal, descuento, impuesto,
//      total).
//   3. Calculamos el subtotal esperado = precioUnitarioPDP × qtyTarget y
//      comparamos con lo que el sitio muestra. Luego comparamos el descuento
//      mostrado con el % esperado del CSV. El impuesto lo respetamos como
//      venga (varía por país / IVA).
function verifyCart(rule, row, expected, observed) {
  const cart = observed.cart
  const reasons = []

  // ── 1. El scraper ni corrió el flujo de carrito ─────────────────────────
  if (!cart) {
    return mk('missing', 'error', expected, observed, [
      'El scraper no ejecutó el flujo de carrito para este producto (Tier Price / Obsequios / Pack).',
    ])
  }

  // ── 2. Fallas previas a ver el resumen: receta, cantidad, add-to-cart ───
  const fillFailLabels = (cart.prescriptionFill || [])
    .filter((f) => f && f.skipped === false && f.ok === false)
    .map((f) => f.label)
    .filter(Boolean)
  if (fillFailLabels.length > 0) {
    reasons.push(msg.cartFillIssue(fillFailLabels))
  }

  const qtyTarget = Number.isFinite(expected.qtyMax) ? expected.qtyMax : 1
  if (cart.quantity && cart.quantity.ok === false) {
    reasons.push(msg.cartQtyIssue(qtyTarget, cart.quantity.qty))
  }

  if (!cart.addedToCart) {
    return mk('missing', 'error', expected, observed, [
      msg.cartNotAdded(cart.reasons || []),
      ...reasons,
    ])
  }

  // ── 3. No se pudo leer el resumen del carrito ───────────────────────────
  const s = cart.summary
  if (!s || s.total == null) {
    return mk('missing', 'error', expected, observed, [
      msg.cartNoSummary,
      ...(cart.reasons || []),
      ...reasons,
    ])
  }

  // ── 4. Comparaciones numéricas ──────────────────────────────────────────
  //     Base de cálculo (en orden de preferencia):
  //       1. lineItemSubtotal — suma de los span.product-price de cada línea
  //          de la página del carrito (ya ES "precio × qty", sin IVA).
  //          Es lo que se MUESTRA al usuario bajo "precio del producto".
  //       2. priceNow × qtyTarget — precio de la PDP multiplicado por la qty
  //          configurada.
  //       3. s.subtotal — último recurso, puede incluir IVA.
  //
  //     La regla clave que pidió David:
  //       subtotalSinIva = lineItemSubtotal
  //       expectedDiscount = lineItemSubtotal × % / 100
  //       pctObservado     = observedDiscount / lineItemSubtotal × 100
  const subtotalForPctCalc = Number.isFinite(s.lineItemSubtotal)
    ? s.lineItemSubtotal
    : Number.isFinite(observed.priceNow) && qtyTarget
      ? observed.priceNow * qtyTarget
      : s.subtotal

  // basePerBox = precio por caja (sólo para display/diagnóstico).
  const basePerBox =
    Number.isFinite(s.lineItemUnitPrice)
      ? s.lineItemUnitPrice
      : Number.isFinite(observed.priceNow)
        ? observed.priceNow
        : (Number.isFinite(subtotalForPctCalc) && qtyTarget ? subtotalForPctCalc / qtyTarget : null)

  observed.expectedQty       = qtyTarget
  observed.basePerBox        = round2(basePerBox)
  observed.observedSubtotal  = round2(s.subtotal)
  observed.observedDiscount  = round2(s.discount)
  observed.observedTax       = round2(s.tax)
  observed.observedTotal     = round2(s.total)
  observed.lineItemSubtotal  = round2(s.lineItemSubtotal)
  observed.lineItemUnitPrice = round2(s.lineItemUnitPrice)
  observed.subtotalForPctCalc = round2(subtotalForPctCalc)

  // % de descuento real según el cálculo pedido:
  //   pctReal = (discount / subtotalSinIva) * 100
  if (Number.isFinite(s.discount) && Number.isFinite(subtotalForPctCalc) && subtotalForPctCalc > 0) {
    observed.observedPct = round2((s.discount / subtotalForPctCalc) * 100)
  }

  // Subtotal esperado = precioUnitario × cantidad. Comparamos contra el
  // subtotal "sin IVA" (lineItemSubtotal) cuando está disponible.
  let subtotalOk = true
  if (Number.isFinite(basePerBox)) {
    const expectedSubtotal = basePerBox * qtyTarget
    observed.expectedSubtotal = round2(expectedSubtotal)
    const toCompare = Number.isFinite(s.lineItemSubtotal) ? s.lineItemSubtotal : s.subtotal
    if (Number.isFinite(toCompare) && expectedSubtotal > 0) {
      const rel = Math.abs(toCompare - expectedSubtotal) / expectedSubtotal
      if (rel > TOLERANCE_MONEY) {
        subtotalOk = false
        reasons.push(msg.cartSubtotalDiff(toCompare, expectedSubtotal))
      }
    }
  }

  // Descuento esperado (en $) = subtotalSinIva × % esperado.
  let discountOk = true
  const expectedPct = Number.isFinite(expected.descuentoPct) ? expected.descuentoPct : null
  if (expectedPct != null && Number.isFinite(subtotalForPctCalc)) {
    const expectedDiscount = (subtotalForPctCalc * expectedPct) / 100
    observed.expectedDiscount = round2(expectedDiscount)
    if (!Number.isFinite(s.discount) || s.discount === 0) {
      if (expectedDiscount > 0) {
        discountOk = false
        reasons.push(msg.cartDiscountMissing(expectedPct))
      }
    } else {
      const rel = Math.abs(s.discount - expectedDiscount) / Math.max(expectedDiscount, 1)
      if (rel > TOLERANCE_MONEY) {
        discountOk = false
        reasons.push(msg.cartDiscountDiff(s.discount, expectedDiscount, expectedPct))
      }
    }
  } else if (Number.isFinite(s.discount) && s.discount > 0) {
    // El sitio descuenta algo pero el CSV no trae % esperado — info-only.
    reasons.push(msg.cartNoExpectedPct)
  }

  // Consistencia del total (subtotal − descuento + impuesto ≈ total)
  if (Number.isFinite(s.subtotal) && Number.isFinite(s.total)) {
    const computed = s.subtotal - (Number.isFinite(s.discount) ? s.discount : 0)
                   + (Number.isFinite(s.tax) ? s.tax : 0)
    const rel = Math.abs(computed - s.total) / Math.max(s.total, 1)
    if (rel > TOLERANCE_MONEY) {
      reasons.push(msg.cartTotalInconsistent(computed, s.total))
    }
  }

  if (subtotalOk && discountOk) {
    return mk('active', 'ok', expected, observed, [
      msg.cartOk(qtyTarget, s.subtotal, s.discount, s.total),
      ...reasons,
    ])
  }

  // Si la discrepancia está en el descuento (precio), es un mismatch;
  // si está en el subtotal también (base cambió), también mismatch con warn.
  return mk('pct-mismatch', 'warn', expected, observed, reasons)
}

// ─── Verificador: promo por VOLUMEN (lleve X pague Y) ──────────────────────
function verifyVolumen(rule, expected, observed) {
  const { buy, pay } = rule.volumen
  const { tiers, priceNow } = observed

  if (!tiers || tiers.length === 0) {
    return mk('tier-not-found', 'error', expected, observed, [msg.noTiers(buy, pay)])
  }

  // Buscamos el tile con qty == buy
  const target = tiers.find((t) => t.qty === buy)
  if (!target) {
    const options = tiers.map((t) => t.qty).filter(Boolean)
    return mk('tier-not-found', 'error', expected, observed, [
      msg.tierNotFound(buy, options),
    ])
  }

  observed.matchedTier = target

  // Precio base por caja: preferimos el tier de qty=1 si existe; si no,
  // el priceNow (que en el scrape pre-click es el precio de 1 caja).
  const tier1 = tiers.find((t) => t.qty === 1)
  const basePerBox =
    tier1?.unit ||
    (tier1?.total && tier1?.qty ? tier1.total / tier1.qty : null) ||
    priceNow

  if (!basePerBox) {
    return mk('tier-mismatch', 'warn', expected, observed, [
      'No se pudo leer el precio por caja del producto para cruzarlo con la promo de volumen.',
    ])
  }

  const expectedTotal = basePerBox * pay
  const observedTotal = target.total || (target.unit && target.qty ? target.unit * target.qty : null)

  if (observedTotal == null) {
    return mk('tier-mismatch', 'warn', expected, observed, [
      `La opción "${buy} cajas" del sitio no muestra un precio total legible para comparar.`,
    ])
  }

  const ratio = Math.abs(observedTotal - expectedTotal) / expectedTotal
  observed.expectedTotal = round2(expectedTotal)
  observed.observedTotal = round2(observedTotal)
  observed.basePerBox    = round2(basePerBox)

  if (ratio > TOLERANCE_PRICE) {
    return mk('tier-mismatch', 'warn', expected, observed, [
      msg.tierDiff(buy, pay, observedTotal, expectedTotal),
    ])
  }

  return mk('active', 'ok', expected, observed, [
    msg.tierOk(buy, pay, observedTotal, basePerBox),
  ])
}

// ─── Resumen usado por la UI ───────────────────────────────────────────────
export function summarize(verdicts = []) {
  const counts = {
    active: 0, 'pct-mismatch': 0, 'tier-not-found': 0, 'tier-mismatch': 0,
    missing: 0, 'out-of-stock': 0, 'no-url': 0, 'guess-url': 0,
    'page-error': 0, unknown: 0,
    // legado
    'discount-mismatch': 0,
  }
  for (const v of verdicts) counts[v.verdict] = (counts[v.verdict] || 0) + 1
  const total = verdicts.length
  const ok    = counts.active
  const warn  =
    counts['pct-mismatch'] + counts['tier-mismatch'] +
    counts['out-of-stock'] + counts['no-url'] + counts['guess-url'] +
    counts['discount-mismatch']
  const error =
    counts.missing + counts['page-error'] + counts['tier-not-found']
  return { total, ok, warn, error, counts }
}

// ─── helpers ───────────────────────────────────────────────────────────────
function mk(verdict, severity, expected, observed, reasons) {
  return {
    verdict,
    severity,
    expected,
    observed,
    // Compat hacia atrás: la UI vieja leía `found`.
    found: observed,
    reasons,
  }
}

const round2 = (n) => Number.isFinite(n) ? Math.round(n * 100) / 100 : n
const toNumber = (v) => {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).replace(',', '.').trim()
  const n = parseFloat(s)
  return Number.isFinite(n) ? n : null
}
const fmt    = (n) => Number.isFinite(n) ? `$${Math.round(n).toLocaleString('es-CO')}` : '—'

const extractPctFromText = (s) => {
  if (!s) return null
  const m = String(s).match(/(\d{1,2}(?:[.,]\d+)?)\s*%/)
  return m ? parseFloat(m[1].replace(',', '.')) : null
}

export default { classify, summarize }
