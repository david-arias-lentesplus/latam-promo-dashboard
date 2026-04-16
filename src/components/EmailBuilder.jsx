import { useMemo, useState } from 'react'
import { Plus, MessageSquare, Image, Calendar } from 'lucide-react'
import { hasBannerCopy, hasWhatsApp } from '../utils/filterUtils'
import { PAIS_NOMBRES, FABRICANTE_DISPLAY } from '../data/mockData'

// Tipos de correo — cada uno define su propia lógica de selección.
const TIPOS_CORREO = [
  { value: 'bestseller',        label: 'Bestseller' },
  { value: 'banner-fabricante', label: 'Banner Fabricante' },
]

const TIER_COLORS = {
  premium:     { bg: '#0A192F', label: 'COLUMNA P: PREMIUM' },
  gold:        { bg: '#92400e', label: 'COLUMNA P: GOLD' },
  essential:   { bg: '#065f46', label: 'COLUMNA P: ESSENTIAL' },
  strategic:   { bg: '#1e40af', label: 'COLUMNA P: STRATEGIC' },
  'high-yield':{ bg: '#7c3aed', label: 'COLUMNA P: HIGH YIELD' },
}

const getTier = (discount) => {
  if (discount >= 30) return 'premium'
  if (discount >= 20) return 'gold'
  if (discount >= 15) return 'essential'
  if (discount >= 10) return 'strategic'
  return 'high-yield'
}

// -------------------------------------------------------------------------
// Modo "bestseller":
// Selecciona las 6 mejores promociones con fabricantes VARIADOS (sin repetir
// fabricante) priorizando Johnson & Johnson cuando empate.
// -------------------------------------------------------------------------
const pickBestsellers = (items) => {
  const sorted = [...items].sort((a, b) => {
    // Prioridad 1: mayor descuento
    const d = b.total_descuento_colP - a.total_descuento_colP
    if (d !== 0) return d
    // Prioridad 2: Johnson & Johnson primero en caso de empate
    const jjA = a.fabricante === 'Johnson & Johnson' ? 1 : 0
    const jjB = b.fabricante === 'Johnson & Johnson' ? 1 : 0
    return jjB - jjA
  })

  // Primero reservamos el mejor de J&J si existe — garantizamos su presencia
  const jj = sorted.find(i => i.fabricante === 'Johnson & Johnson')
  const picks = []
  const seenBrands = new Set()

  if (jj) {
    picks.push(jj)
    seenBrands.add(jj.fabricante)
  }

  // Ahora tomamos 1 producto por fabricante distinto hasta 6
  for (const it of sorted) {
    if (picks.length >= 6) break
    if (seenBrands.has(it.fabricante)) continue
    picks.push(it)
    seenBrands.add(it.fabricante)
  }

  // Si no llegamos a 6 (pocos fabricantes distintos), rellenamos con los
  // siguientes mejores aunque se repitan, para no dejar huecos.
  if (picks.length < 6) {
    for (const it of sorted) {
      if (picks.length >= 6) break
      if (picks.includes(it)) continue
      picks.push(it)
    }
  }
  return picks
}

// -------------------------------------------------------------------------
// Modo "banner fabricante":
// Agrupa por fabricante; cada grupo expone la mejor promoción del laboratorio
// y la lista de productos a los que aplica.
// -------------------------------------------------------------------------
const pickBannerByFabricante = (items) => {
  const byBrand = new Map()
  for (const it of items) {
    const k = it.fabricante || '—'
    if (!byBrand.has(k)) byBrand.set(k, [])
    byBrand.get(k).push(it)
  }
  return [...byBrand.entries()]
    .map(([name, list]) => {
      const sorted = list.sort((a, b) => b.total_descuento_colP - a.total_descuento_colP)
      const top = sorted[0]
      // Productos "a los que aplica" la promoción: los que comparten el
      // mismo copy o el mismo descuento del top.
      const applies = sorted.filter(it =>
        it.total_descuento_colP === top.total_descuento_colP ||
        (it.promocion_marca && it.promocion_marca === top.promocion_marca)
      )
      return {
        name,
        top,
        applies: applies.length > 0 ? applies : [top],
        restCount: Math.max(0, list.length - applies.length),
        count: list.length,
      }
    })
    .filter(g => g.top)
    .sort((a, b) => b.top.total_descuento_colP - a.top.total_descuento_colP)
}

export default function EmailBuilder({ data, selectedPais }) {
  const [tipoCorreo, setTipoCorreo] = useState('bestseller')

  // data ya viene filtrado por rango global desde App.jsx.
  // Aplicar país en este componente.
  const visible = useMemo(() => {
    return (selectedPais && selectedPais !== 'Todos')
      ? data.filter(d => d.pais === selectedPais)
      : data
  }, [data, selectedPais])

  const bestsellers = useMemo(() => pickBestsellers(visible), [visible])
  const bannerGroups = useMemo(() => pickBannerByFabricante(visible), [visible])

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div>
        <p className="text-xs text-gray-400 uppercase tracking-widest font-semibold mb-1">
          Editorial Intelligence / Email Builder
        </p>
        <h2 className="text-2xl font-headline font-extrabold text-gray-900">
          Generador Dinámico de Campañas
        </h2>
        <p className="text-xs text-gray-400 mt-1 flex items-center gap-1.5">
          <Calendar size={11} />
          Mostrando únicamente promociones dentro del rango global de fechas
          <span className="font-semibold text-gray-600 ml-1">
            · {visible.length} productos disponibles · {PAIS_NOMBRES[selectedPais] || 'LATAM'}
          </span>
        </p>
      </div>

      {/* Control principal: Tipo de Correo */}
      <div className="card">
        <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5">
          Tipo de Correo
        </label>
        <select
          value={tipoCorreo}
          onChange={e => setTipoCorreo(e.target.value)}
          className="filter-select w-full md:w-80"
        >
          {TIPOS_CORREO.map(t => (
            <option key={t.value} value={t.value}>{t.label}</option>
          ))}
        </select>
        <p className="text-[11px] text-gray-400 italic mt-2">
          {tipoCorreo === 'bestseller'
            ? 'Top 6 productos con la mejor promoción, fabricantes variados (prioriza Johnson & Johnson).'
            : 'Mejor promoción por laboratorio, mostrando los productos a los que aplica cada oferta.'}
        </p>
      </div>

      {/* ---------- Modo BESTSELLER ---------- */}
      {tipoCorreo === 'bestseller' && (
        <>
          <div>
            <h3 className="font-headline font-bold text-gray-800">
              Resultados de SKU Sugeridos ({bestsellers.length})
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Top 6 con fabricantes diversificados — J&J priorizado.
            </p>
          </div>

          {bestsellers.length > 0 ? (
            <div className="grid grid-cols-1 sm:grid-cols-2 lg:grid-cols-3 gap-4">
              {bestsellers.map((item) => {
                const tier = getTier(item.total_descuento_colP)
                const tierConfig = TIER_COLORS[tier]
                const withBanner = hasBannerCopy(item.promocion_marca)
                const withWA = hasWhatsApp(item.promocion_marca)
                const brandShort = FABRICANTE_DISPLAY[item.fabricante] || item.fabricante

                return (
                  <div key={item.id} className="card hover:shadow-md transition-shadow group cursor-pointer">
                    <div className="flex items-center justify-between mb-3">
                      <span
                        className="text-[10px] font-bold px-2 py-1 rounded-md text-white"
                        style={{ background: tierConfig.bg }}
                      >
                        {tierConfig.label}
                      </span>
                      <span className="text-[10px] font-semibold text-gray-400">
                        {brandShort}
                      </span>
                    </div>

                    <h4 className="font-headline font-bold text-gray-900 text-sm leading-tight mb-1">
                      {item.nombre_producto}
                    </h4>
                    <p className="text-xs text-gray-400 mb-3">
                      {item.sku} · {item.pais}
                    </p>

                    <p className="text-xs text-red-600 font-semibold mb-3 flex items-center gap-1.5">
                      {withBanner && <Image size={11} />}
                      {withWA && <MessageSquare size={11} />}
                      Promoción Marca: {item.total_descuento_colP}% OFF
                    </p>

                    {item.promocion_marca && (
                      <p className="text-xs text-gray-500 mb-3 leading-relaxed line-clamp-2">
                        "{item.promocion_marca}"
                      </p>
                    )}

                    <div className="flex items-center justify-between pt-2 border-t border-gray-100">
                      <div
                        className="inline-flex items-center gap-1 px-2 py-1 rounded-full text-xs font-bold text-white"
                        style={{ background: tierConfig.bg }}
                      >
                        {item.total_descuento_colP}%
                      </div>
                      <button className="w-6 h-6 rounded-full bg-gray-100 hover:bg-gray-200 flex items-center justify-center transition-colors">
                        <Plus size={13} className="text-gray-600" />
                      </button>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="card text-center py-12">
              <p className="text-gray-400 text-sm">No hay productos en el filtro actual.</p>
            </div>
          )}
        </>
      )}

      {/* ---------- Modo BANNER FABRICANTE ---------- */}
      {tipoCorreo === 'banner-fabricante' && (
        <>
          <div>
            <h3 className="font-headline font-bold text-gray-800">
              Resultados por Laboratorio ({bannerGroups.length})
            </h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Cada grupo muestra la mejor promoción del fabricante y los productos a los que aplica.
            </p>
          </div>

          {bannerGroups.length > 0 ? (
            <div className="space-y-4">
              {bannerGroups.map((g) => {
                const tier = getTier(g.top.total_descuento_colP)
                const tierConfig = TIER_COLORS[tier]
                const brandShort = FABRICANTE_DISPLAY[g.name] || g.name

                return (
                  <div key={g.name} className="card p-0 overflow-hidden">
                    {/* Banner del fabricante */}
                    <div
                      className="px-5 py-4 flex items-center justify-between"
                      style={{ background: tierConfig.bg, color: 'white' }}
                    >
                      <div>
                        <p className="text-[10px] font-semibold uppercase tracking-widest opacity-70">
                          Fabricante
                        </p>
                        <h3 className="text-lg font-headline font-extrabold">{brandShort}</h3>
                      </div>
                      <div className="text-right">
                        <p className="text-[10px] opacity-70">Mejor promo</p>
                        <p className="text-2xl font-headline font-extrabold">
                          {g.top.total_descuento_colP}%
                        </p>
                      </div>
                    </div>

                    {/* Copy destacado */}
                    {g.top.promocion_marca && (
                      <div className="px-5 py-3 bg-gray-50 border-b border-gray-100">
                        <p className="text-xs text-gray-600 italic leading-relaxed">
                          "{g.top.promocion_marca}"
                        </p>
                      </div>
                    )}

                    {/* Productos a los que aplica */}
                    <div className="p-5">
                      <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-3">
                        Aplica a {g.applies.length} producto{g.applies.length === 1 ? '' : 's'}
                        {g.restCount > 0 && (
                          <span className="font-normal normal-case text-gray-400">
                            &nbsp;· {g.restCount} producto{g.restCount === 1 ? '' : 's'} del laboratorio con otros descuentos
                          </span>
                        )}
                      </p>
                      <div className="grid grid-cols-1 sm:grid-cols-2 gap-2">
                        {g.applies.map((item) => (
                          <div
                            key={item.id}
                            className="flex items-center gap-3 p-3 bg-gray-50 rounded-xl border border-gray-100"
                          >
                            <div
                              className="w-9 h-9 rounded-lg flex items-center justify-center text-white flex-shrink-0"
                              style={{ background: tierConfig.bg }}
                            >
                              <Image size={14} />
                            </div>
                            <div className="flex-1 min-w-0">
                              <p className="text-xs font-semibold text-gray-800 truncate">
                                {item.nombre_producto}
                              </p>
                              <p className="text-[10px] text-gray-400">
                                {item.sku} · {item.pais}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-xs font-bold text-gray-800">
                                {item.total_descuento_colP}%
                              </p>
                            </div>
                          </div>
                        ))}
                      </div>
                    </div>
                  </div>
                )
              })}
            </div>
          ) : (
            <div className="card text-center py-12">
              <p className="text-gray-400 text-sm">No hay laboratorios con productos en el filtro actual.</p>
            </div>
          )}
        </>
      )}
    </div>
  )
}
