import { getPromoStatus, isExpiringTomorrow } from './dateUtils'

export const filterData = (data, filters) => {
  const tipoProducto = filters.tipo_producto && filters.tipo_producto !== 'Todos' ? filters.tipo_producto : null
  const campana      = filters.tipo_campana  && filters.tipo_campana  !== 'Todos' ? String(filters.tipo_campana).toLowerCase() : null
  const sku          = filters.sku           ? String(filters.sku).trim().toLowerCase() : null

  return data.filter(item => {
    if (filters.pais && filters.pais !== 'Todos' && item.pais !== filters.pais) return false
    if (filters.fabricante && filters.fabricante !== 'Todos' && item.fabricante !== filters.fabricante) return false
    if (filters.tipo_uso && filters.tipo_uso !== 'Todos' && item.tipo_uso !== filters.tipo_uso) return false
    if (filters.afeccion && filters.afeccion !== 'Todos' && item.afeccion !== filters.afeccion) return false
    if (tipoProducto && item.tipo_producto !== tipoProducto) return false
    if (campana && !(item.tipo_campana || '').toLowerCase().includes(campana)) return false
    if (sku && !(item.sku || '').toLowerCase().includes(sku)) return false
    if (filters.soloActivos) {
      const status = getPromoStatus(item.fecha_inicio, item.fecha_fin)
      if (status !== 'activo' && status !== 'expira-pronto') return false
    }
    return true
  })
}

export const getTop6ByDiscount = (data, filters = {}) => {
  const filtered = filterData(data, filters)
  return filtered
    .filter(item => item.total_descuento_colP > 0)
    .sort((a, b) => b.total_descuento_colP - a.total_descuento_colP)
    .slice(0, 6)
}

export const getTopByCountryAndBrand = (data, pais, fabricante, topN = 4) => {
  const filters = {}
  if (pais !== 'Todos') filters.pais = pais
  if (fabricante !== 'Todos') filters.fabricante = fabricante
  return getTop6ByDiscount(data, filters).slice(0, topN)
}

export const getBrandRanking = (data, pais = 'Todos') => {
  const filtered = pais === 'Todos' ? data : data.filter(d => d.pais === pais)
  const totals = {}
  filtered.forEach(item => {
    if (!totals[item.fabricante]) totals[item.fabricante] = { total: 0, count: 0 }
    totals[item.fabricante].total += item.total_descuento_colP
    totals[item.fabricante].count += 1
  })
  return Object.entries(totals)
    .map(([name, { total, count }]) => ({ name, avg: Math.round(total / count) }))
    .sort((a, b) => b.avg - a.avg)
    .slice(0, 6)
}

export const getAlerts = (data) => {
  const alerts = []
  const expiringTomorrow = data.filter(d => isExpiringTomorrow(d.fecha_fin))
  if (expiringTomorrow.length > 0) {
    alerts.push({ type: 'warning', message: `${expiringTomorrow.length} Promoción${expiringTomorrow.length > 1 ? 'es' : ''} expira${expiringTomorrow.length === 1 ? '' : 'n'} mañana` })
  }
  const noText = data.filter(d => {
    const status = getPromoStatus(d.fecha_inicio, d.fecha_fin)
    return (status === 'activo' || status === 'expira-pronto') && !d.promocion_marca?.trim()
  })
  if (noText.length > 0) {
    alerts.push({ type: 'error', message: `${noText.length} Promo${noText.length > 1 ? 's' : ''} activa${noText.length > 1 ? 's' : ''} sin copy definido` })
  }
  return alerts
}

export const getActiveCount = (data) => {
  return data.filter(d => {
    const s = getPromoStatus(d.fecha_inicio, d.fecha_fin)
    return s === 'activo' || s === 'expira-pronto'
  }).length
}

export const hasBannerCopy = (text) => text?.toLowerCase().includes('banner')
export const hasWhatsApp = (text) => text?.toLowerCase().includes('whatsapp')

// Normaliza la columna "Tipo Promo" del CSV a uno de los tags que entiende
// el scraper del backend. Aceptamos acentos, mayúsculas y varias variantes
// del nombre de columna por si el CSV cambia de encabezado.
//
// Devuelve: 'precio-tachado' | 'tier-price' | 'obsequios' | 'pack' | ''
export const normalizeTipoPromo = (raw) => {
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

// Infiere el tipo de promo a partir de los datos que SÍ están en el CSV
// (texto de "Promocion marca", "Qty Max promo" y "Descuento marca") cuando
// no existe una columna explícita "Tipo Promo" — que es el caso real del
// CSV actual. Devuelve los mismos valores que `normalizeTipoPromo`.
//
// Reglas (en orden de prioridad):
//   1. "lleve X (y) pague Y"             → tier-price
//   2. "X+Y" ó "promo X+Y"               → tier-price
//   3. "obsequio" / "regalo"             → obsequios
//   4. "pack"                            → pack
//   5. qty_max > 1 (señal fuerte)        → tier-price
//   6. descuento_marca > 0 (fallback)    → precio-tachado
export const inferTipoPromo = ({ promocionMarca = '', qtyMax = 1, descuentoMarca = 0 } = {}) => {
  const s = String(promocionMarca || '')
    .toLowerCase()
    .normalize('NFD').replace(/[\u0300-\u036f]/g, '')
    .replace(/[_\-]+/g, ' ')
    .trim()

  // 1) "lleve N (y) pague M" / "pague M lleve N"
  if (/lleve\s*\d+\s*(y\s*)?pague\s*\d+/.test(s))  return 'tier-price'
  if (/pague\s*\d+\s*(y\s*)?lleve\s*\d+/.test(s))  return 'tier-price'

  // 2) "N+M" ó "promo N+M" (3+1, 5+3, etc.)
  if (/\b\d+\s*\+\s*\d+\b/.test(s))                return 'tier-price'

  // 3) obsequio / regalo
  if (/obsequio|regalo/.test(s))                   return 'obsequios'

  // 4) pack
  if (/\bpack\b/.test(s))                          return 'pack'

  // 5) qty_max > 1 — señal fuerte de promo por volumen aunque el copy no lo diga
  const q = Number(qtyMax)
  if (Number.isFinite(q) && q > 1)                 return 'tier-price'

  // 6) fallback: si hay descuento unitario → precio tachado
  const d = Number(descuentoMarca)
  if (Number.isFinite(d) && d > 0)                 return 'precio-tachado'

  return ''
}

// Parse CSV row from Google Sheets into app format
export const parseCSVRow = (row, index) => {
  // La columna "Tipo Promo" es nueva: el usuario puede haberla nombrado de
  // varias maneras, así que probamos alternativas antes de rendirnos.
  const tipoPromoRaw =
    row['Tipo Promo']    || row['Tipo promo']  ||
    row['Tipo de Promo'] || row['Tipo de promo'] ||
    row['Promo Type']    || row['Promo type']  ||
    ''

  const promocionMarca  = row['Promocion marca'] || ''
  const qtyMax          = parseFloat(row['Qty Max promo']) || 1
  const descuentoMarca  = parseFloat(row['Descuento marca']) || 0

  // Si el CSV trae la columna "Tipo Promo" explícita, la respetamos; si no,
  // la inferimos a partir del texto de la campaña + qty_max + descuento.
  // Esto es clave para SKUs como 31CVBF104, cuya "Promocion marca" dice
  // "Promo 3+1 (Lleve 4 y pague 3)" y Qty Max=4 → debe ser tier-price y
  // disparar el flujo de carrito en el backend.
  const tipoPromoNormalized = normalizeTipoPromo(tipoPromoRaw)
  const tipoPromoInferred   = inferTipoPromo({
    promocionMarca,
    qtyMax,
    descuentoMarca,
  })
  const tipoPromoFinal = tipoPromoNormalized || tipoPromoInferred

  return {
    id: index + 1,
    fecha_inicio: row['Date Start'] || '',
    fecha_fin: row['Date End'] || '',
    status_csv: row['Activo a hoy'] || '',
    pais: row['Business Unit'] || '',
    sku: row['SKU'] || '',
    nombre_producto: row['Product Name'] || '',
    tipo_campana: row['Tipo Campaña'] || '',
    nombre_campana: row['Nombre Campaña'] || '',
    fabricante: row['Fabricante'] || row['Proveedor'] || '',
    tipo_uso: inferTipoUso(row['Product Name'] || ''),
    afeccion: inferAfeccion(row['Product Name'] || ''),
    promocion_marca: promocionMarca,
    qty_max: qtyMax,
    descuento_marca: descuentoMarca,
    descuento_propio: parseFloat(row['Descuento propio']) || 0,
    total_descuento_colP: Math.round((parseFloat(row['Total descuentos']) || 0) * 100),
    // ── Tipo de promo (tag normalizado) ──────────────────────────────────
    // Valores normalizados:
    //   'precio-tachado' → descuento unitario (verificable con precio tachado)
    //   'tier-price' | 'obsequios' | 'pack' → requieren simular compra y
    //                                          leer el resumen del carrito.
    //
    // Guardamos también el bruto y el inferido para debuggear desde la UI.
    tipo_promo_raw:      tipoPromoRaw || '',
    tipo_promo_inferred: tipoPromoInferred,
    tipo_promo:          tipoPromoFinal,
  }
}

const inferTipoUso = (nombre) => {
  const n = nombre.toLowerCase()
  if (n.includes('1-day') || n.includes('oneday') || n.includes('daily') || n.includes('diario')) return 'Diarios'
  if (n.includes('toric') || n.includes('monthly') || n.includes('mensual') || n.includes('air optix') || n.includes('biofinity') || n.includes('proclear')) return 'Mensuales'
  if (n.includes('2 week') || n.includes('quincenal') || n.includes('advance')) return 'Quincenales'
  if (n.includes('solution') || n.includes('renu') || n.includes('biotrue') || n.includes('ml')) return 'Solución'
  return 'Mensuales'
}

const inferAfeccion = (nombre) => {
  const n = nombre.toLowerCase()
  if (n.includes('toric') || n.includes('astig')) return 'Astigmatismo'
  if (n.includes('multifocal') || n.includes('presbyopia') || n.includes('presbi')) return 'Presbicia'
  if (n.includes('color') || n.includes('colour')) return 'General'
  return 'Miopía'
}
