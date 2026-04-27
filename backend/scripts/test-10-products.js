// ============================================================================
// test-10-products.js — Corrida de humo del scraper sobre 10 productos
//
// Ejecución (desde `backend/`):
//    node scripts/test-10-products.js                     # 10 aleatorios
//    node scripts/test-10-products.js SKU1,SKU2,SKU3       # lista explícita
//    node scripts/test-10-products.js --file rows.json     # rows desde archivo
//
// Imprime una tabla con: SKU, tipo_promo, cartOk, addedToCart, recetaOK,
// qtyOK, descEsperado, descObservado, %match, veredicto, razones.
//
// Este script es una herramienta de debug para David: sirve para correr el
// scraper sobre varios SKUs sin depender del frontend, y ver en una sola
// corrida si los selectores siguen funcionando en todos los productos.
// ============================================================================

import { readFile } from 'node:fs/promises'
import { fileURLToPath } from 'node:url'
import path from 'node:path'
import { scrapeSingle, closeBrowser } from '../src/scraper.js'
import { classify, resolveTipoPromo } from '../src/classifier.js'
import { parsePromo } from '../src/promoParser.js'
import { resolveURL } from '../src/urlResolver.js'

const __dirname = path.dirname(fileURLToPath(import.meta.url))

const argv = process.argv.slice(2)
const skusArg = argv.find((a) => !a.startsWith('--'))
const fileArg = (() => {
  const i = argv.indexOf('--file')
  return i >= 0 ? argv[i + 1] : null
})()

// -- 1. Elegir los 10 (o los que el usuario pase) ------------------------
async function pickRows() {
  if (fileArg) {
    const raw = await readFile(path.resolve(fileArg), 'utf8')
    return JSON.parse(raw)
  }

  // Necesitamos filas con SKU + datos mínimos. Las leemos del product-urls
  // map (tiene SKUs reales con url y slug) y las unimos con valores por
  // defecto para que resolveTipoPromo pueda inferir algo.
  const rawMap = JSON.parse(await readFile(
    path.join(__dirname, '..', 'data', 'product-urls.json'), 'utf8',
  ))
  const allSkus = Object.keys(rawMap)

  let chosen
  if (skusArg) {
    chosen = skusArg.split(',').map((s) => s.trim()).filter(Boolean)
  } else {
    // Sample determinístico: los primeros 10 con tier-price en el nombre, o
    // si no hay suficientes, los primeros 10 en orden alfabético.
    chosen = allSkus.slice(0, 10)
  }

  return chosen.map((sku) => ({
    sku,
    nombre_producto: (rawMap[sku]?.slug || sku).replace(/-/g, ' '),
    // Asumimos tier-price con lleve 4 pague 3 como prueba genérica. El
    // usuario puede sobrescribir vía --file si quiere simular otro tipo.
    promocion_marca: 'lleve 4 pague 3',
    qty_max: 4,
    descuento_marca: 25,
    pais: 'CO',
    tipo_promo: 'tier-price',
  }))
}

// -- 2. Ejecución --------------------------------------------------------
async function run() {
  const rows = await pickRows()
  console.log(`\n🧪 Probando ${rows.length} productos del CSV\n`)

  const summary = []

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const t0 = Date.now()
    const urlInfo = await resolveURL(row)
    if (!urlInfo.url) {
      console.log(`  [${i + 1}/${rows.length}] ${row.sku} — SIN URL`)
      summary.push({ sku: row.sku, skipped: 'no-url' })
      continue
    }

    const rule = parsePromo(row)
    const tipoPromo = resolveTipoPromo(row)
    const needsCart = ['tier-price', 'obsequios', 'pack'].includes(tipoPromo)
    const qtyTarget = needsCart
      ? (Number.isFinite(parseFloat(row.qty_max)) ? parseFloat(row.qty_max) : 1)
      : null

    try {
      const scrape = await scrapeSingle(urlInfo.url, {
        sku: row.sku,
        nombre_producto: row.nombre_producto,
        selectTierQty: rule.tipo === 'volumen' && !needsCart ? rule.volumen?.buy : null,
        cartFlow: needsCart,
        qtyTarget,
      })

      const verdict = classify({ row, scrape, urlInfo })
      const cart = scrape?.data?.cart || null
      const obs = verdict?.observed || {}

      const row_summary = {
        i:           i + 1,
        sku:         row.sku,
        tipoPromo,
        cartOk:      !!cart?.ok,
        addedToCart: !!cart?.addedToCart,
        recetaOK:    Array.isArray(cart?.prescriptionFill)
          ? cart.prescriptionFill.filter((p) => p.ok).length + '/' + cart.prescriptionFill.filter((p) => !p.skipped).length
          : '—',
        qty:         cart?.quantity ? `${cart.quantity.qty}/${qtyTarget} ${cart.quantity.ok ? '✓' : '✗'}` : '—',
        descExp:     obs?.expectedDiscount != null ? `$${Math.round(obs.expectedDiscount).toLocaleString('es-CO')}` : '—',
        descObs:     obs?.observedDiscount != null ? `$${Math.round(obs.observedDiscount).toLocaleString('es-CO')}` : '—',
        match:       (() => {
          if (!Number.isFinite(obs?.expectedDiscount) || !Number.isFinite(obs?.observedDiscount)) return '—'
          if (obs.expectedDiscount === 0) return obs.observedDiscount === 0 ? '100%' : '0%'
          const d = Math.abs(obs.observedDiscount - obs.expectedDiscount) / obs.expectedDiscount
          return `${Math.max(0, Math.round(100 - d * 100))}%`
        })(),
        verdict:     verdict?.verdict || '—',
        severity:    verdict?.severity || '—',
        ms:          Date.now() - t0,
        reasons:     (verdict?.reasons || []).slice(0, 2).join(' | '),
      }
      summary.push(row_summary)

      console.log(
        `  [${i + 1}/${rows.length}] ${row.sku}  →  ${row_summary.verdict.padEnd(16)} ` +
        `cartOk=${row_summary.cartOk ? '✓' : '✗'} ` +
        `qty=${row_summary.qty.padEnd(8)} ` +
        `match=${row_summary.match.padEnd(5)} ` +
        `(${row_summary.ms}ms)`,
      )
    } catch (err) {
      summary.push({ sku: row.sku, error: err?.message || String(err) })
      console.log(`  [${i + 1}/${rows.length}] ${row.sku}  →  ERROR  ${err?.message}`)
    }
  }

  console.log('\n📋 Resumen:')
  console.table(summary.map((s) => s.error || s.skipped
    ? { sku: s.sku, status: s.error || s.skipped }
    : {
      sku:    s.sku,
      verdict: s.verdict,
      cartOk: s.cartOk ? '✓' : '✗',
      addedToCart: s.addedToCart ? '✓' : '✗',
      receta: s.recetaOK,
      qty:    s.qty,
      descEsperado: s.descExp,
      descObservado: s.descObs,
      match:  s.match,
    },
  ))

  const okCount = summary.filter((s) => s.verdict === 'active').length
  const failCount = summary.filter((s) => s.error || s.skipped || s.severity === 'error').length
  console.log(
    `\n✓ OK: ${okCount}   ⚠ Con issues: ${summary.length - okCount - failCount}   ✗ Errores: ${failCount}`,
  )

  await closeBrowser().catch(() => {})
  // forzar exit por si quedan conexiones pendientes
  setTimeout(() => process.exit(0), 500).unref()
}

run().catch((err) => {
  console.error('FATAL:', err)
  process.exit(1)
})
