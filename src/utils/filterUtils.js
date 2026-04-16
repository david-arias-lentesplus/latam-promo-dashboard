import { getPromoStatus, isExpiringTomorrow } from './dateUtils'

export const filterData = (data, filters) => {
  return data.filter(item => {
    if (filters.pais && filters.pais !== 'Todos' && item.pais !== filters.pais) return false
    if (filters.fabricante && filters.fabricante !== 'Todos' && item.fabricante !== filters.fabricante) return false
    if (filters.tipo_uso && filters.tipo_uso !== 'Todos' && item.tipo_uso !== filters.tipo_uso) return false
    if (filters.afeccion && filters.afeccion !== 'Todos' && item.afeccion !== filters.afeccion) return false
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

// Parse CSV row from Google Sheets into app format
export const parseCSVRow = (row, index) => {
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
    promocion_marca: row['Promocion marca'] || '',
    qty_max: parseFloat(row['Qty Max promo']) || 1,
    descuento_marca: parseFloat(row['Descuento marca']) || 0,
    descuento_propio: parseFloat(row['Descuento propio']) || 0,
    total_descuento_colP: Math.round((parseFloat(row['Total descuentos']) || 0) * 100),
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
