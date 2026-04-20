// ============================================================================
// promoParser.js — Interpreta el campo `promocion_marca` del CSV y lo
// convierte en una regla verificable.
//
// Dos grandes familias de promociones en el sistema:
//   1. UNITARIO      — "15% dto unitario", "20% off" → sólo porcentaje.
//      El sitio debe mostrar precio tachado + precio actual, y la diferencia
//      tiene que dar ~ el % esperado.
//
//   2. VOLUMEN       — "Lleve 4 pague 3", "LLEVA 3 PAGA 2", "2x1" → el
//      descuento vive en la caja de tiers (.productFullDetail-tierPricingSection-…)
//      Hay que seleccionar la opción con `buy` cajas y validar que el
//      precio total de esas `buy` cajas cueste sólo `pay` unidades.
//
// El parser es tolerante con ñ, acentos, mayúsculas, guiones y extrae también
// números hablados en español ("dos", "tres") por si el copy los trae así.
// ============================================================================

const norm = (s) =>
  (s || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

const WORD_TO_NUM = {
  uno: 1, una: 1,
  dos: 2,
  tres: 3,
  cuatro: 4,
  cinco: 5,
  seis: 6,
  siete: 7,
  ocho: 8,
  nueve: 9,
  diez: 10,
  once: 11,
  doce: 12,
}

const numFromToken = (t) => {
  if (t == null) return null
  const n = parseInt(t, 10)
  if (Number.isFinite(n)) return n
  const w = WORD_TO_NUM[t]
  return w != null ? w : null
}

// ─── Extractores ───────────────────────────────────────────────────────────

// "15%", "15 %", "15 por ciento" → 15
const extractPercent = (copy) => {
  const n = norm(copy)
  if (!n) return null
  const pct = n.match(/(\d{1,2}(?:[.,]\d+)?)\s*(?:%|por\s*ciento)/)
  if (pct) return parseFloat(pct[1].replace(',', '.'))
  return null
}

// "lleve 4 pague 3" | "lleva 3 paga 2" | "compra 2 lleva 3" | "2x1" | "3x2"
// Devuelve { buy, pay } o null.
const extractVolumen = (copy) => {
  const n = norm(copy)
  if (!n) return null

  // Patrón clásico español: (lleve|lleva|compra) N (pague|paga) M
  //   admitimos que N/M sean dígitos o palabras (uno..doce)
  const WORDS = Object.keys(WORD_TO_NUM).join('|')
  const numRe = `(\\d{1,2}|${WORDS})`

  const llevaPaga = n.match(
    new RegExp(`(?:lleve|lleva|llevate|llev[áa]te|compra|paga\\s*por)\\s+${numRe}[^0-9a-z]{0,20}(?:pague|paga|por|y\\s*paga)\\s+${numRe}`, 'i')
  )
  if (llevaPaga) {
    const buy = numFromToken(llevaPaga[1])
    const pay = numFromToken(llevaPaga[2])
    if (buy && pay && buy > pay) return { buy, pay }
  }

  // "NxM" sin espacios — atajo: "3x2" → buy=3, pay=2
  const nxm = n.match(/\b(\d{1,2})\s*[x×]\s*(\d{1,2})\b/)
  if (nxm) {
    const a = parseInt(nxm[1], 10)
    const b = parseInt(nxm[2], 10)
    if (a > b && a - b <= a) return { buy: a, pay: b }
  }

  return null
}

// Pistas textuales de "unitario"
const mentionsUnitario = (copy) => /unitari|por\s*unidad|unidad\s+individual/i.test(norm(copy))

// ─── API principal ─────────────────────────────────────────────────────────

/**
 * parsePromo(row) → regla verificable derivada de:
 *   - row.promocion_marca  (copy del fabricante)
 *   - row.descuento_marca  (% numérico)
 *   - row.descuento_propio (% propio)
 *   - row.total_descuento_colP (% total)
 *
 * Devuelve:
 *   {
 *     tipo: 'unitario' | 'volumen' | 'unknown',
 *     expectedPct: number|null,       // % total esperado (marca + propio)
 *     expectedMarcaPct: number|null,
 *     expectedPropioPct: number|null,
 *     volumen: { buy, pay } | null,
 *     copy: string,
 *     reasons: string[]               // explicación de cómo se parseó
 *   }
 */
export function parsePromo(row = {}) {
  const copy = row.promocion_marca || ''
  const reasons = []

  const expectedMarcaPct  = toNum(row.descuento_marca)
  const expectedPropioPct = toNum(row.descuento_propio)
  const expectedTotalPct  =
    toNum(row.total_descuento_colP) ??
    sumNullable(expectedMarcaPct, expectedPropioPct)

  const vol = extractVolumen(copy)
  if (vol) {
    reasons.push(`Copy detectado como volumen: lleve ${vol.buy} pague ${vol.pay}.`)
    return {
      tipo: 'volumen',
      expectedPct: expectedTotalPct ?? Math.round((1 - vol.pay / vol.buy) * 100),
      expectedMarcaPct,
      expectedPropioPct,
      volumen: vol,
      copy,
      reasons,
    }
  }

  const pct = extractPercent(copy)
  if (pct != null || mentionsUnitario(copy) || expectedTotalPct != null) {
    reasons.push(
      pct != null
        ? `Copy detectado como unitario con ${pct}% en texto.`
        : `Sin % en copy; usando ${expectedTotalPct ?? expectedMarcaPct ?? expectedPropioPct}% del sistema.`
    )
    return {
      tipo: 'unitario',
      expectedPct: expectedTotalPct ?? pct,
      expectedMarcaPct,
      expectedPropioPct,
      volumen: null,
      copy,
      reasons,
    }
  }

  reasons.push('No se pudo inferir tipo de promoción (copy vacío o desconocido).')
  return {
    tipo: 'unknown',
    expectedPct: null,
    expectedMarcaPct,
    expectedPropioPct,
    volumen: null,
    copy,
    reasons,
  }
}

// ─── Helpers ────────────────────────────────────────────────────────────────

function toNum(v) {
  if (v == null || v === '') return null
  if (typeof v === 'number') return Number.isFinite(v) ? v : null
  const s = String(v).replace('%', '').replace(',', '.').trim()
  const n = parseFloat(s)
  return Number.isFinite(n) ? n : null
}

function sumNullable(a, b) {
  if (a == null && b == null) return null
  return (a || 0) + (b || 0)
}

export default { parsePromo }
