import { useMemo, useState } from 'react'
import { Copy, Send, Image, ExternalLink, LayoutGrid } from 'lucide-react'
import { PAIS_NOMBRES, FABRICANTE_DISPLAY } from '../data/mockData'
import { formatDate, getPromoStatus } from '../utils/dateUtils'

// Min producto por fabricante para que aparezca como grupo. El usuario pidió
// "mostrando mínimo 4 productos por laboratorio".
const MIN_PER_BRAND = 4

// Ranking de fabricantes: el que tiene la mejor promoción promedio primero.
// Si dos fabricantes empatan, gana el que tenga más productos.
const rankManufacturers = (items) => {
  const byBrand = new Map()
  for (const it of items) {
    const k = it.fabricante || '—'
    if (!byBrand.has(k)) byBrand.set(k, [])
    byBrand.get(k).push(it)
  }
  return [...byBrand.entries()]
    .map(([name, list]) => ({
      name,
      items: list.sort((a, b) => b.total_descuento_colP - a.total_descuento_colP),
      avgDiscount: Math.round(list.reduce((s, i) => s + i.total_descuento_colP, 0) / list.length),
      maxDiscount: Math.max(...list.map(i => i.total_descuento_colP)),
      count: list.length,
    }))
    .sort((a, b) => b.maxDiscount - a.maxDiscount || b.count - a.count)
}

export default function BannerBuilder({ data, selectedPais }) {
  const [copiedId, setCopiedId] = useState(null)

  // Aplicar país (el rango ya viene aplicado desde App.jsx).
  const visible = useMemo(() => {
    return (selectedPais && selectedPais !== 'Todos')
      ? data.filter(d => d.pais === selectedPais)
      : data
  }, [data, selectedPais])

  // Agrupar por fabricante y quedarnos sólo con los que cumplen el mínimo.
  const groups = useMemo(() => {
    return rankManufacturers(visible).filter(g => g.count >= MIN_PER_BRAND)
  }, [visible])

  const paisNombre = PAIS_NOMBRES[selectedPais] || 'LATAM'

  const buildCopy = (item) =>
    `"¡Aprovecha hasta un ${item.total_descuento_colP}% de descuento en ${item.nombre_producto}! ${
      item.promocion_marca || 'Oferta por tiempo limitado.'
    }"`

  const copyToClipboard = (item) => {
    navigator.clipboard?.writeText(buildCopy(item))
    setCopiedId(item.id)
    setTimeout(() => setCopiedId(null), 2000)
  }

  return (
    <div className="p-6 space-y-6">
      {/* Header */}
      <div>
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-1">
          Editorial Pipeline
        </p>
        <div className="flex items-center justify-between flex-wrap gap-3">
          <h2 className="text-2xl font-headline font-extrabold text-gray-900">Home Slider Info</h2>
          <div className="flex items-center gap-3 text-xs">
            <span className="text-gray-400">
              Mostrando <span className="font-semibold text-gray-600">{groups.length}</span>
              &nbsp;laboratorio{groups.length === 1 ? '' : 's'} con al menos {MIN_PER_BRAND} productos
              &nbsp;· mercado <span className="font-semibold text-gray-600">{paisNombre}</span>
            </span>
          </div>
        </div>
        <p className="text-xs text-gray-400 mt-1 flex items-center gap-1.5">
          <LayoutGrid size={12} />
          Respeta los filtros globales de País y Rango aplicados arriba.
        </p>
      </div>

      {/* Grupos por fabricante */}
      {groups.length === 0 ? (
        <div className="card text-center py-12">
          <p className="text-gray-400 text-sm">
            No hay laboratorios con al menos {MIN_PER_BRAND} productos en el filtro actual.
          </p>
          <p className="text-gray-300 text-xs mt-1">
            Amplía el rango de fechas o cambia el país para ver más resultados.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {groups.map((g) => {
            const top = g.items[0]
            const rest = g.items.slice(1, 4) // mostramos al menos 4 en total (top + 3)
            const displayName = FABRICANTE_DISPLAY[g.name] || g.name

            return (
              <div key={g.name} className="card p-0 overflow-hidden">
                {/* Header del grupo */}
                <div
                  className="px-5 py-4 flex items-center justify-between border-b border-gray-100"
                  style={{ background: 'linear-gradient(135deg, #0A192F 0%, #1E293B 100%)' }}
                >
                  <div>
                    <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
                      Laboratorio
                    </p>
                    <h3 className="text-lg font-headline font-extrabold text-white">
                      {displayName}
                    </h3>
                  </div>
                  <div className="flex items-center gap-3">
                    <div className="text-right">
                      <p className="text-[10px] text-slate-400">Mejor promo</p>
                      <p className="text-xl font-headline font-extrabold text-white">
                        {g.maxDiscount}%
                      </p>
                    </div>
                    <div className="h-10 w-px bg-white/10" />
                    <div className="text-right">
                      <p className="text-[10px] text-slate-400">Productos</p>
                      <p className="text-xl font-headline font-extrabold text-white">
                        {g.count}
                      </p>
                    </div>
                  </div>
                </div>

                <div className="grid md:grid-cols-3 gap-4 p-5">
                  {/* Producto estrella + Texto Sugerido */}
                  <div className="md:col-span-1 space-y-3">
                    <div className="rounded-xl border border-gray-200 p-4 bg-gray-50">
                      <span
                        className="text-[10px] font-bold px-2 py-0.5 rounded-md text-white inline-block mb-2"
                        style={{ background: '#D32F2F' }}
                      >
                        TOP · {top.total_descuento_colP}% OFF
                      </span>
                      <p className="text-sm font-headline font-bold text-gray-900 leading-tight">
                        {top.nombre_producto}
                      </p>
                      <p className="text-xs text-gray-500 mt-0.5">
                        {top.sku} · {top.pais}
                      </p>
                      <p className="text-[11px] text-gray-400 mt-2">
                        Vigencia: {formatDate(top.fecha_inicio)} → {formatDate(top.fecha_fin)}
                      </p>
                    </div>

                    {/* Texto Sugerido */}
                    <div className="rounded-xl border border-gray-200 p-4">
                      <div className="flex items-center justify-between mb-2">
                        <p className="text-xs font-semibold text-gray-700 flex items-center gap-1.5">
                          ✨ Texto Sugerido
                        </p>
                        <span className="text-[9px] bg-gray-100 text-gray-500 px-1.5 py-0.5 rounded-md font-medium uppercase tracking-wider">
                          Editorial
                        </span>
                      </div>
                      <p className="text-xs text-gray-600 italic leading-relaxed mb-3">
                        {buildCopy(top)}
                      </p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => copyToClipboard(top)}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
                        >
                          <Copy size={11} />
                          {copiedId === top.id ? '¡Copiado!' : 'Copy'}
                        </button>
                        <button
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-white rounded-lg transition-colors"
                          style={{ background: '#0A192F' }}
                        >
                          <Send size={11} />
                          Push to Slider
                        </button>
                      </div>
                    </div>
                  </div>

                  {/* Lista del resto de productos del laboratorio */}
                  <div className="md:col-span-2">
                    <p className="text-xs font-semibold text-gray-500 mb-3 uppercase tracking-wider">
                      Otros productos del laboratorio ({g.count - 1})
                    </p>
                    <div className="space-y-2">
                      {rest.map((item, i) => {
                        const status = getPromoStatus(item.fecha_inicio, item.fecha_fin)
                        const isLive = status === 'activo' || status === 'expira-pronto'
                        return (
                          <div
                            key={item.id}
                            className="flex items-center gap-3 p-3 bg-gray-50 rounded-xl border border-gray-100 hover:bg-gray-100 transition-colors"
                          >
                            <div
                              className="w-9 h-9 rounded-lg flex items-center justify-center text-white flex-shrink-0"
                              style={{ background: i === 0 ? '#0A192F' : '#1E293B' }}
                            >
                              <Image size={15} />
                            </div>
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-0.5">
                                <p className="text-xs font-semibold text-gray-700 truncate">
                                  {item.pais} · {item.tipo_campana?.toUpperCase()}
                                </p>
                                <span
                                  className={`text-[9px] font-bold px-1.5 py-0.5 rounded-full ${
                                    isLive
                                      ? 'bg-emerald-100 text-emerald-700'
                                      : 'bg-gray-200 text-gray-500'
                                  }`}
                                >
                                  {isLive ? 'LIVE' : status.toUpperCase()}
                                </span>
                              </div>
                              <p className="text-xs text-gray-500 truncate">{item.nombre_producto}</p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-xs font-bold text-gray-800">
                                {item.total_descuento_colP}% OFF
                              </p>
                              <p className="text-[10px] text-gray-400">
                                hasta {formatDate(item.fecha_fin)}
                              </p>
                            </div>
                            <button className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg">
                              <ExternalLink size={13} />
                            </button>
                          </div>
                        )
                      })}
                      {rest.length < 3 && (
                        <p className="text-xs text-gray-300 italic text-center py-2">
                          (Sólo {g.count} producto{g.count === 1 ? '' : 's'} en este filtro.)
                        </p>
                      )}
                    </div>
                  </div>
                </div>
              </div>
            )
          })}
        </div>
      )}
    </div>
  )
}
