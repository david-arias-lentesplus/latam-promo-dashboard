// ============================================================================
// classifier.js — Compara la fila del CSV (expected) contra el snapshot del
// scrape (found) y produce un veredicto que la UI puede pintar como alerta.
//
// Veredictos posibles:
//   active      — promo está claramente vigente en el sitio
//   discount-mismatch — hay descuento, pero el % no coincide con el CSV
//   missing     — el sitio no muestra promo / banner / precio tachado
//   out-of-stock — producto agotado
//   no-url      — no hay URL mapeada para este SKU
//   guess-url   — la URL fue adivinada (slugify); requiere validación humana
//   page-error  — la página falló al cargar (404, timeout, etc.)
//   unknown     — datos insuficientes para decidir
//
// Cada veredicto incluye:
//   { verdict, severity, expected, found, reasons[] }
//   severity ∈ 'ok' | 'warn' | 'error'
// ============================================================================

const norm = (s) =>
  (s || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const parsePctFromString = (s) => {
  if (!s) return null
  const m = String(s).match(/(-?\d{1,2}(?:[.,]\d+)?)\s*%/)
  if (!m) return null
  const n = parseFloat(m[1].replace(',', '.'))
  return Number.isFinite(n) ? n : null
}

// Heurística: extrae el % "esperado" desde la fila del CSV.
// Prioridad: Total descuentos > Descuento marca > Descuento propio.
const expectedDiscountPct = (row) => {
  const candidates = [
    row.total_descuentos,
    row.descuento_marca,
    row.descuento_propio,
  ]
  for (const c of candidates) {
    const n = parsePctFromString(c)
    if (n != null) return n
  }
  return null
}

// Match flexible de copy: "20% off" coincide con "20 % de descuento", etc.
const copyMatches = (expectedCopy, foundCopies = []) => {
  const e = norm(expectedCopy)
  if (!e) return false
  return foundCopies.some((c) => {
    const n = norm(c)
    if (!n) return false
    // Coincidencia parcial: el copy esperado se incluye en alguno encontrado.
    if (n.includes(e) || e.includes(n)) return true
    // O al menos comparten un % off detectable
    const ep = parsePctFromString(expectedCopy)
    const fp = parsePctFromString(c)
    return ep != null && fp != null && Math.abs(ep - fp) <= 1
  })
}

export function classify({ row, scrape, urlInfo }) {
  const reasons = []
  const expected = {
    sku:           row.sku,
    nombre:        row.nombre_producto,
    fabricante:    row.fabricante,
    promo:         row.promocion_marca || '',
    descuentoPct:  expectedDiscountPct(row),
  }

  // 1) Sin URL — no hay forma de scrapear
  if (!urlInfo || !urlInfo.url) {
    return {
      verdict: 'no-url',
      severity: 'warn',
      expected,
      found: null,
      reasons: ['No hay URL mapeada para este SKU. Agrégala en el panel de URLs.'],
    }
  }

  // 2) URL adivinada — el scrape puede haber dado contra una página inexistente
  if (urlInfo.source === 'guess' && (!scrape || !scrape.ok)) {
    return {
      verdict: 'guess-url',
      severity: 'warn',
      expected,
      found: scrape ? scrape.data : null,
      reasons: [
        'La URL fue adivinada por slug y no parece resolver a una PDP válida.',
        'Confírmala manualmente en el panel de URLs.',
      ],
    }
  }

  // 3) Falla de página
  if (!scrape || !scrape.ok) {
    const status = scrape ? scrape.httpStatus : null
    return {
      verdict: 'page-error',
      severity: 'error',
      expected,
      found: scrape ? scrape.data : null,
      reasons: [
        scrape && scrape.error ? `Error: ${scrape.error}` : 'La página no respondió.',
        status ? `HTTP ${status}` : 'Sin respuesta HTTP',
      ],
    }
  }

  const data = scrape.data || {}
  const found = {
    title:        data.title,
    priceNow:     data.priceNow,
    priceWas:     data.priceWas,
    discountPct:  data.discountPct,
    discountBadge: data.discountBadge,
    promoBlocks:  data.promoBlocks || [],
    banners:      data.banners || [],
  }

  // 4) Producto agotado
  if (data.stockOut) {
    return {
      verdict: 'out-of-stock',
      severity: 'warn',
      expected,
      found,
      reasons: ['El sitio marca el producto como agotado / sin stock.'],
    }
  }

  // 5) Detectar si hay alguna señal de promo en la página
  const hasPriceCut    = found.priceWas && found.priceNow && found.priceWas > found.priceNow
  const hasBadgePct    = found.discountPct != null
  const hasPromoCopy   = (found.promoBlocks.length + found.banners.length) > 0
  const hasAnyPromo    = hasPriceCut || hasBadgePct || hasPromoCopy

  if (!hasAnyPromo) {
    return {
      verdict: 'missing',
      severity: 'error',
      expected,
      found,
      reasons: [
        'No se encontró ningún indicador de promoción (precio tachado, badge % off ni copy promocional).',
      ],
    }
  }

  // 6) Hay promo — comparar % si tenemos esperado
  if (expected.descuentoPct != null) {
    let foundPct = found.discountPct
    if (foundPct == null && hasPriceCut) {
      foundPct = Math.round((1 - found.priceNow / found.priceWas) * 100)
    }
    if (foundPct != null) {
      const diff = Math.abs(foundPct - expected.descuentoPct)
      if (diff > 2) {
        reasons.push(
          `El descuento esperado es ${expected.descuentoPct}% pero el sitio muestra ${foundPct}%.`
        )
        return {
          verdict: 'discount-mismatch',
          severity: 'warn',
          expected,
          found: { ...found, computedDiscountPct: foundPct },
          reasons,
        }
      }
    } else {
      reasons.push(
        'No se pudo extraer el % de descuento del sitio aunque hay banners promocionales.'
      )
    }
  }

  // 7) Si tenemos copy del CSV, comprobamos que aparezca por algún lado.
  if (expected.promo) {
    const copies = [
      ...(found.promoBlocks || []),
      ...(found.banners || []),
      found.discountBadge,
    ].filter(Boolean)
    if (!copyMatches(expected.promo, copies)) {
      reasons.push(
        `No encontramos el copy "${expected.promo}" en banners ni promociones del sitio.`
      )
      // No degradamos a error: hay descuento visible, sólo el copy difiere.
      return {
        verdict: 'discount-mismatch',
        severity: 'warn',
        expected,
        found,
        reasons,
      }
    }
  }

  return {
    verdict: 'active',
    severity: 'ok',
    expected,
    found,
    reasons: ['La promoción está activa en el sitio y coincide con el CSV.'],
  }
}

export function summarize(verdicts = []) {
  const counts = { active: 0, 'discount-mismatch': 0, missing: 0, 'out-of-stock': 0, 'no-url': 0, 'guess-url': 0, 'page-error': 0, unknown: 0 }
  for (const v of verdicts) counts[v.verdict] = (counts[v.verdict] || 0) + 1
  const total = verdicts.length
  const ok    = counts.active
  const warn  = counts['discount-mismatch'] + counts['out-of-stock'] + counts['no-url'] + counts['guess-url']
  const error = counts.missing + counts['page-error']
  return { total, ok, warn, error, counts }
}

export default { classify, summarize }
