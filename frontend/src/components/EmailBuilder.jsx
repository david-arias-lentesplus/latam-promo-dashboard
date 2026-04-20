import { useMemo, useState } from 'react'
import { Plus, MessageSquare, Image, Calendar } from 'lucide-react'
import { hasBannerCopy, hasWhatsApp } from '../utils/filterUtils'
import { PAIS_NOMBRES, FABRICANTE_DISPLAY } from '../data/mockData'
import ProductImage from './ProductImage'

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
  const [tipoProducto, setTipoProducto] = useState('Todos')

  // Catálogo de tipos disponibles: los derivamos del dataset actual para que
  // el dropdown siempre refleje lo que hay en pantalla (sin tipos huérfanos).
  const tipoOptions = useMemo(() => {
    const set = new Set()
    data.forEach(d => {
      const t = (d.tipo_producto || '').trim()
      if (t) set.add(t)
    })
    return ['Todos', ...Array.from(set).sort((a, b) => a.localeCompare(b))]
  }, [data])

  // data ya viene filtrado por rango global desde App.jsx.
  // Aplicar país + tipo de producto en este componente.
  // Además descartamos productos sin SKU (o con SKU vacío): no sirven para
  // generar campañas porque no son productos reales de catálogo.
  const visible = useMemo(() => {
    let rows = data.filter(d => d.sku && String(d.sku).trim() !== '')
    if (selectedPais && selectedPais !== 'Todos') {
      rows = rows.filter(d => d.pais === selectedPais)
    }
    if (tipoProducto && tipoProducto !== 'Todos') {
      rows = rows.filter(d => d.tipo_producto === tipoProducto)
    }
    return rows
  }, [data, selectedPais, tipoProducto])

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

      {/* Controles principales: Tipo de Correo + Tipo de Producto */}
      <div className="card">
        <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
          <div>
            <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5">
              Tipo de Correo
            </label>
            <select
              value={tipoCorreo}
              onChange={e => setTipoCorreo(e.target.value)}
              className="filter-select w-full"
            >
              {TIPOS_CORREO.map(t => (
                <option key={t.value} value={t.value}>{t.label}</option>
              ))}
            </select>
          </div>

          <div>
            <label className="block text-xs font-semibold text-gray-400 uppercase tracking-wider mb-1.5">
              Tipo de Producto
              {tipoProducto !== 'Todos' && (
                <span className="ml-2 text-[10px] font-bold text-white bg-red-600 rounded-full px-1.5 py-0.5 normal-case tracking-normal">
                  1 activo
                </span>
              )}
            </label>
            <div className="flex gap-2">
              <select
                value={tipoProducto}
                onChange={e => setTipoProducto(e.target.value)}
                className="filter-select w-full"
              >
                {tipoOptions.map(t => (
                  <option key={t} value={t}>
                    {t === 'Todos' ? 'Todos los tipos' : t}
                  </option>
                ))}
              </select>
              {tipoProducto !== 'Todos' && (
                <button
                  onClick={() => setTipoProducto('Todos')}
                  className="px-2.5 py-1.5 text-xs font-semibold text-gray-500 bg-gray-100 rounded-lg hover:bg-gray-200 shrink-0"
                  title="Quitar filtro de tipo"
                >
                  Limpiar
                </button>
              )}
            </div>
          </div>
        </div>

        <p className="text-[11px] text-gray-400 italic mt-3">
          {tipoCorreo === 'bestseller'
            ? 'Top 6 productos con la mejor promoción, fabricantes variados (prioriza Johnson & Johnson).'
            : 'Mejor promoción por laboratorio, mostrando los productos a los que aplica cada oferta.'}
          {tipoProducto !== 'Todos' && (
            <> · Limitado a <span className="font-semibold text-gray-600 not-italic">{tipoProducto}</span>.</>
          )}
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

                    {/* Imagen del producto */}
                    <div className="flex justify-center mb-3">
                      <ProductImage
                        src={item.url_image}
                        alt={item.nombre_producto}
                        size="xl"
                        rounded="xl"
                        fallbackBg={tierConfig.bg}
                      />
                    </div>

                    <h4 className="font-headline font-bold text-gray-900 text-sm leading-tight mb-1">
                      {item.nombre_producto}
                    </h4>
                    <p className="text-xs text-gray-400 mb-1">
                      {item.sku} · {item.pais}
                    </p>
                    {item.tipo_producto && (
                      <p className="text-[10px] font-semibold text-gray-500 bg-gray-100 rounded-md inline-block px-1.5 py-0.5 mb-3">
                        {item.tipo_producto}
                      </p>
                    )}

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
                            <ProductImage
                              src={item.url_image}
                              alt={item.nombre_producto}
                              size="md"
                              rounded="lg"
                              fallbackBg={tierConfig.bg}
                            />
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
