// ============================================================================
// PROMO SCRAPER — Arquitectura (scaffold)
// ============================================================================
// Responsabilidad: verificar, para cada fila del CSV, si la promoción aparece
// actualmente publicada en el sitio del país correspondiente.
//
// Flujo de alto nivel:
//
//   CSV row  ─►  buildTargetURL(row)  ─►  fetchPage(url)
//                                            │
//                                            ▼
//                                    parseHTMLForPromo(html, row)
//                                            │
//                                            ▼
//                                 classify() → ScrapeVerdict
//
// ScrapeVerdict:
//   {
//     id: number,            // CSV row id
//     url: string,
//     fetchedAt: ISOString,
//     httpStatus: number,    // 200 / 404 / ...
//     expected: 'should-be-on' | 'should-be-off' | 'not-yet',
//     found: {
//        promoBadge: boolean,       // Se encontró algún badge/ribbon
//        discountPct: number|null,  // Descuento detectado en la página
//        copyMatch: number,         // 0-1: similitud con "Promocion marca"
//        priceCents: number|null,   // Precio final si se pudo extraer
//     },
//     verdict:
//       | 'match-on'         // Expected ON y sitio muestra promo correcta
//       | 'match-off'        // Expected OFF y sitio no muestra promo
//       | 'discrepancy-off'  // Expected ON pero sitio NO la muestra (urgente)
//       | 'discrepancy-on'   // Expected OFF pero sigue mostrando la promo
//       | 'not-yet'          // Promo todavía no empieza — solo verificamos
//                            //    que no esté prendida anticipadamente
//       | 'unknown'          // No pudimos determinar (404, bloqueo, timeout)
//     notes: string,
//   }
//
// Por qué no corre en el cliente:
//   Los sitios de destino (tiendas e-commerce por país) bloquean CORS, así que
//   el fetch real debe ejecutarse en un backend: serverless function,
//   Puppeteer en Cloud Run, o un worker programado (cron). Este módulo
//   expone una interfaz estable para que la UI pueda llamar a una API
//   remota o a un mock local sin cambiar el resto del código.
//
// Integración siguiente paso (ver README.scrap.md):
//   1.  Registrar mapping { business_unit, fabricante } → baseURL patterns.
//   2.  Implementar `buildTargetURL(row)` con templates por tienda.
//   3.  Backend: endpoint POST /api/scrap { rows: [...] } que corre el batch.
//   4.  Cache resultados en KV/Redis con TTL de 1h.
//   5.  Registrar discrepancias en una tabla con timestamp para trending.
// ============================================================================

import { getPromoStatus, parseDate } from './dateUtils'

// ─── 1. Plantillas de URL por país + fabricante ─────────────────────────────
// Estas son EJEMPLOS — hay que reemplazar con las tiendas reales.
// Usar {sku} como placeholder.
export const URL_TEMPLATES = {
  CL: {
    default:         'https://www.opticas.cl/producto/{sku}',
    'Alcon':         'https://www.opticas.cl/alcon/{sku}',
    'Johnson & Johnson': 'https://www.opticas.cl/jj/{sku}',
  },
  MX: {
    default:         'https://www.devlyn.com.mx/p/{sku}',
    'Bausch & Lomb': 'https://www.devlyn.com.mx/bausch-lomb/{sku}',
  },
  CO: {
    default:         'https://www.opticasgmo.com.co/producto/{sku}',
  },
  AR: {
    default:         'https://www.opticassl.com.ar/p/{sku}',
  },
  BR: {
    default:         'https://www.oticas.com.br/produto/{sku}',
  },
}

export const buildTargetURL = (row) => {
  const country = URL_TEMPLATES[row.pais]
  if (!country) return null
  const tmpl = country[row.fabricante] || country.default
  if (!tmpl) return null
  return tmpl.replace('{sku}', encodeURIComponent(row.sku || ''))
}

// ─── 2. Estado esperado derivado del CSV ────────────────────────────────────
export const getExpectedState = (row) => {
  const status = getPromoStatus(row.fecha_inicio, row.fecha_fin)
  if (status === 'activo' || status === 'expira-pronto') return 'should-be-on'
  if (status === 'pendiente')                            return 'not-yet'
  return 'should-be-off' // expirado o sin-fecha
}

// ─── 3. Normalizar "Promocion marca" para comparar contra HTML ──────────────
// La idea: extraer tokens clave (porcentaje, "2x1", "3x2", "gratis", "banner")
// para que, aun con textos distintos en el sitio vs. CSV, podamos detectar
// si la oferta correcta está activa.
export const extractPromoTokens = (promocionMarca = '') => {
  const s = promocionMarca.toLowerCase()
  return {
    pct:    s.match(/(\d{1,2})\s*%/)?.[1] || null,
    nxm:    s.match(/(\d)\s*x\s*(\d)/)?.[0] || null,     // "2x1" / "3x2"
    free:   /gratis|free|regalo/.test(s),
    banner: /banner/.test(s),
    whatsapp: /whats\s*app|wa\s/.test(s),
    shipping: /env[ií]o\s*gratis|free\s*shipping/.test(s),
  }
}

// ─── 4. Parsear un HTML crudo (se corre en backend) ─────────────────────────
// En el cliente esto es un stub — el backend real debe usar Cheerio/Puppeteer.
export const parseHTMLForPromo = (html = '', row) => {
  // Heurísticas simples que funcionan en la mayoría de tiendas:
  //   • Badges: span.badge, .discount, .promo-flag, etc.
  //   • Precios tachados indican descuento activo.
  //   • Textos tipo "Ahorra 30%" o "3x2" que coinciden con extractPromoTokens.
  const tokens = extractPromoTokens(row.promocion_marca)

  const pctMatch     = html.match(/(\d{1,2})\s*%\s*(?:OFF|descuento|dto)/i)
  const nxmMatch     = html.match(/(\d)\s*x\s*(\d)/i)
  const hasBadgeHTML = /class="[^"]*(promo|discount|badge|oferta)/i.test(html)
  const hasCrossPrice = /<s[^>]*>[^<]*\$[^<]+<\/s>/i.test(html) ||
                        /<del[^>]*>[^<]*\$/i.test(html)

  const discountPct = pctMatch ? parseInt(pctMatch[1], 10) :
                      nxmMatch ? Math.round(100 / parseInt(nxmMatch[1], 10)) : null

  // copyMatch: cuántos tokens del CSV coinciden con el HTML
  let hits = 0, total = 0
  for (const [k, v] of Object.entries(tokens)) {
    if (!v) continue
    total++
    if (k === 'pct'  && pctMatch && pctMatch[1] === v) hits++
    if (k === 'nxm'  && nxmMatch && nxmMatch[0].toLowerCase().replace(/\s/g,'') === v.replace(/\s/g,'')) hits++
    if (k === 'free'     && /gratis|regalo/i.test(html)) hits++
    if (k === 'shipping' && /env[ií]o\s*gratis/i.test(html)) hits++
  }

  return {
    promoBadge: hasBadgeHTML || hasCrossPrice,
    discountPct,
    copyMatch: total > 0 ? hits / total : 0,
    priceCents: null, // extraer del HTML con regex específica del sitio
  }
}

// ─── 5. Clasificar el resultado ─────────────────────────────────────────────
export const classify = (expected, found, httpStatus) => {
  if (httpStatus && httpStatus >= 400) return 'unknown'
  const visible = !!(found.promoBadge || (found.discountPct && found.discountPct > 0))

  if (expected === 'should-be-on') {
    if (visible && found.copyMatch >= 0.5) return 'match-on'
    return 'discrepancy-off'   // Debería estar prendida pero no aparece
  }
  if (expected === 'should-be-off') {
    if (visible) return 'discrepancy-on'   // Ya expiró pero sigue visible
    return 'match-off'
  }
  if (expected === 'not-yet') {
    return visible ? 'discrepancy-on' : 'match-off'
  }
  return 'unknown'
}

// ─── 6. API pública: runScrape(rows) ────────────────────────────────────────
// Este wrapper escoge entre scrape remoto (producción) y mock (desarrollo).
export async function runScrape(rows, { mode = 'mock', onProgress } = {}) {
  const results = []
  for (let i = 0; i < rows.length; i++) {
    const row = rows[i]
    const url = buildTargetURL(row)
    const expected = getExpectedState(row)

    let verdict
    if (mode === 'remote') {
      // Producción: llamar al backend que hace el fetch+parse real.
      try {
        const res = await fetch('/api/scrap', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ row, url }),
        })
        verdict = await res.json()
      } catch (e) {
        verdict = { id: row.id, url, verdict: 'unknown', notes: e.message }
      }
    } else {
      // Mock: random weighted 92% match — útil para UI dev.
      const matched = Math.random() < 0.92
      const v =
        expected === 'should-be-on'  ? (matched ? 'match-on'  : 'discrepancy-off') :
        expected === 'should-be-off' ? (matched ? 'match-off' : 'discrepancy-on')  :
                                        matched ? 'match-off' : 'discrepancy-on'
      verdict = {
        id: row.id,
        url,
        fetchedAt: new Date().toISOString(),
        httpStatus: 200,
        expected,
        found: { promoBadge: matched && expected === 'should-be-on', discountPct: matched ? row.total_descuento_colP : null, copyMatch: matched ? 0.8 : 0.1 },
        verdict: v,
        notes: mode === 'mock' ? 'simulated' : '',
      }
    }
    results.push(verdict)
    onProgress?.(i + 1, rows.length, verdict)
  }
  return results
}

// ─── Helpers para la UI ─────────────────────────────────────────────────────
export const isDiscrepancy = (v) =>
  v?.verdict === 'discrepancy-off' || v?.verdict === 'discrepancy-on'

export const summarize = (results = []) => {
  const counts = { 'match-on': 0, 'match-off': 0, 'discrepancy-off': 0, 'discrepancy-on': 0, 'unknown': 0 }
  results.forEach(r => { counts[r.verdict] = (counts[r.verdict] || 0) + 1 })
  return {
    total: results.length,
    discrepancias: counts['discrepancy-off'] + counts['discrepancy-on'],
    counts,
  }
}
