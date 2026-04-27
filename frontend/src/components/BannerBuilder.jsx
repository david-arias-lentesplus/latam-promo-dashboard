import { useMemo, useState } from 'react'
import { Copy, Send, ExternalLink, LayoutGrid, Tag, Calendar, Clock, AlertTriangle } from 'lucide-react'
import { differenceInCalendarDays } from 'date-fns'
import { PAIS_NOMBRES, FABRICANTE_DISPLAY } from '../data/mockData'
import { formatDate, getPromoStatus, parseDate } from '../utils/dateUtils'
import ProductImage from './ProductImage'

// ---- Días restantes hasta fecha_fin ---------------------------------------
// Devuelve número de días de calendario desde hoy hasta la fecha_fin.
//   - positivo: faltan N días para expirar
//   - 0        : expira hoy
//   - negativo : ya expiró
//   - null     : sin fecha parseable
const daysUntilEnd = (fechaFin) => {
  const end = parseDate(fechaFin)
  if (!end) return null
  return differenceInCalendarDays(end, new Date())
}

// ---- Duración total de la promo (fecha_fin - fecha_inicio) ----------------
const promoDurationDays = (fechaInicio, fechaFin) => {
  const s = parseDate(fechaInicio)
  const e = parseDate(fechaFin)
  if (!s || !e) return null
  return differenceInCalendarDays(e, s) + 1 // inclusivo
}

// ---- Clasificación de urgencia por fecha_fin ------------------------------
//   - expirado  : ya pasó fecha_fin
//   - expira-hoy: 0 días
//   - urgente   : 1-3 días restantes  (← pedido del usuario)
//   - pronto    : 4-7 días
//   - normal    : >7 días
//   - sin-fecha : null
const urgencyBucket = (daysLeft) => {
  if (daysLeft === null) return 'sin-fecha'
  if (daysLeft < 0)  return 'expirado'
  if (daysLeft === 0) return 'expira-hoy'
  if (daysLeft <= 3)  return 'urgente'
  if (daysLeft <= 7)  return 'pronto'
  return 'normal'
}

// ---------------------------------------------------------------------------
// Home Slider
//
// Reglas (pedidas por el usuario):
//   - Mostrar la promoción de marca completa (no sólo el %).
//   - Si un fabricante tiene varias promociones distintas, generar un
//     módulo por cada promo (no un módulo "gigante" con todo mezclado).
//   - Incluir filas que no tengan SKU; sólo descartamos las campañas con
//     tipo "CRM" (no van al Home Slider).
//   - Mostrar todos los fabricantes activos dentro del rango seleccionado
//     (ya filtrado en App.jsx por traslape de fechas).
// ---------------------------------------------------------------------------

// ---- Normalización del copy de la promo ------------------------------------
// Dos filas con el mismo copy + mismo % deben contar como la misma promo,
// aunque vengan con mayúsculas distintas o espacios extra.
const normPromo = (s) =>
  (s || '')
    .toString()
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/\s+/g, ' ')
    .trim()

// ---- Detección de campañas CRM ---------------------------------------------
// El campo tipo_campana puede venir como "CRM", "crm email", "CRM_push", etc.
// Cualquier cosa que contenga "crm" se descarta del Home Slider.
const isCRM = (row) => /(^|[^a-z])crm([^a-z]|$)/i.test(row.tipo_campana || '')

// Etiqueta humana para un grupo: si el copy existe, lo usamos truncado;
// si no, caemos al % total.
const promoLabel = (copy, pct) =>
  copy && copy.trim() !== ''
    ? copy
    : pct > 0 ? `${pct}% de descuento` : 'Promoción activa'

// Agrupa por (fabricante, promoción). Cada grupo se convierte en un módulo.
// Ranking: fabricantes con mejor max-descuento primero; dentro del fabricante,
// la promo con más productos primero.
const groupByFabricanteAndPromo = (rows) => {
  const byFab = new Map()

  for (const r of rows) {
    const fab = r.fabricante || '—'
    // La "huella" de la promo combina el copy normalizado + el % total, así
    // dos copies iguales con % distinto cuentan como promos separadas y
    // dos filas con copy vacío se agrupan por su %.
    const copy = r.promocion_marca || ''
    const pct  = r.total_descuento_colP || 0
    const promoKey = `${normPromo(copy)}|${pct}`

    if (!byFab.has(fab)) byFab.set(fab, new Map())
    const promos = byFab.get(fab)
    if (!promos.has(promoKey)) {
      promos.set(promoKey, {
        fabricante: fab,
        promoKey,
        copy,
        pct,
        items: [],
      })
    }
    promos.get(promoKey).items.push(r)
  }

  // Aplanamos a una lista de módulos y rankeamos.
  const modules = []
  for (const [fab, promos] of byFab.entries()) {
    const maxInFab = Math.max(...[...promos.values()].map(p =>
      Math.max(...p.items.map(i => i.total_descuento_colP || 0))
    ))
    for (const p of promos.values()) {
      const items = p.items.sort(
        (a, b) => (b.total_descuento_colP || 0) - (a.total_descuento_colP || 0)
      )
      const pcts = items.map(i => i.total_descuento_colP || 0)
      modules.push({
        fabricante: fab,
        promoKey:   p.promoKey,
        copy:       p.copy,
        pct:        p.pct,
        items,
        count:      items.length,
        maxDiscount: Math.max(...pcts),
        avgDiscount: Math.round(pcts.reduce((s, x) => s + x, 0) / items.length),
        fabricanteMax: maxInFab,
      })
    }
  }

  return modules.sort((a, b) => {
    // 1) Fabricante con mejor promo global primero
    if (b.fabricanteMax !== a.fabricanteMax) return b.fabricanteMax - a.fabricanteMax
    // 2) Mismo fabricante: módulo con más productos primero
    if (b.count !== a.count) return b.count - a.count
    // 3) Desempate por mejor % del módulo
    return b.maxDiscount - a.maxDiscount
  })
}

export default function BannerBuilder({ data, selectedPais }) {
  const [copiedKey, setCopiedKey] = useState(null)

  // 1) País + exclusión de campañas CRM. Ya NO filtramos por SKU.
  const visible = useMemo(() => {
    const noCRM = data.filter(d => !isCRM(d))
    return (selectedPais && selectedPais !== 'Todos')
      ? noCRM.filter(d => d.pais === selectedPais)
      : noCRM
  }, [data, selectedPais])

  // 2) Un módulo por (fabricante × promoción).
  const modules = useMemo(() => groupByFabricanteAndPromo(visible), [visible])

  // 3) Conteo auxiliar de fabricantes únicos, para el header.
  const distinctFabricantes = useMemo(
    () => new Set(modules.map(m => m.fabricante)).size,
    [modules]
  )

  // 4) Promociones que expiran en ≤3 días (pedido del usuario).
  //    Usamos min(daysLeft) por módulo para listar laboratorios afectados.
  const expiringSoon = useMemo(() => {
    const items = visible
      .map((it) => ({ ...it, __d: daysUntilEnd(it.fecha_fin) }))
      .filter((it) => it.__d !== null && it.__d >= 0 && it.__d <= 3)
    const byFab = new Map()
    for (const it of items) {
      const fab = it.fabricante || '—'
      if (!byFab.has(fab) || it.__d < byFab.get(fab).__d) byFab.set(fab, it)
    }
    return {
      count:  items.length,
      fabs:   [...byFab.values()].sort((a, b) => a.__d - b.__d),
    }
  }, [visible])

  const paisNombre = PAIS_NOMBRES[selectedPais] || 'LATAM'

  const buildCopy = (item, groupCopy) =>
    `"¡Aprovecha hasta un ${item.total_descuento_colP}% de descuento en ${item.nombre_producto}! ${
      groupCopy || item.promocion_marca || 'Oferta por tiempo limitado.'
    }"`

  const copyToClipboard = (groupKey, item, groupCopy) => {
    navigator.clipboard?.writeText(buildCopy(item, groupCopy))
    setCopiedKey(groupKey)
    setTimeout(() => setCopiedKey(null), 2000)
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
              <span className="font-semibold text-gray-600">{modules.length}</span>
              &nbsp;módulo{modules.length === 1 ? '' : 's'} ·
              &nbsp;<span className="font-semibold text-gray-600">{distinctFabricantes}</span>
              &nbsp;laboratorio{distinctFabricantes === 1 ? '' : 's'}
              &nbsp;· mercado <span className="font-semibold text-gray-600">{paisNombre}</span>
            </span>
          </div>
        </div>
        <p className="text-xs text-gray-400 mt-1 flex items-center gap-1.5">
          <LayoutGrid size={12} />
          Un módulo por cada promo activa del fabricante. Se excluyen campañas CRM.
        </p>
      </div>

      {/* Aviso global de promos por vencer (≤3 días). Se muestra sólo si
          hay alguna — de lo contrario no ensucia el header. */}
      {expiringSoon.count > 0 && (
        <div
          className="rounded-xl border p-4 flex items-start gap-3"
          style={{ background: '#FEF3C7', borderColor: '#FDE68A', color: '#92400E' }}
        >
          <AlertTriangle size={18} className="mt-0.5 shrink-0" />
          <div className="flex-1 min-w-0">
            <p className="text-sm font-bold">
              {expiringSoon.count} promoción{expiringSoon.count === 1 ? '' : 'es'} por vencer (≤ 3 días)
            </p>
            <p className="text-xs mt-0.5 opacity-90">
              Laboratorios con urgencia:&nbsp;
              {expiringSoon.fabs.slice(0, 6).map((it, i) => {
                const name = FABRICANTE_DISPLAY[it.fabricante] || it.fabricante
                const suffix =
                  it.__d === 0 ? 'hoy'
                  : it.__d === 1 ? 'mañana'
                  : `${it.__d}d`
                return (
                  <span key={it.fabricante}>
                    {i > 0 && <span className="opacity-50"> · </span>}
                    <span className="font-semibold">{name}</span>
                    <span className="opacity-70"> ({suffix})</span>
                  </span>
                )
              })}
              {expiringSoon.fabs.length > 6 && (
                <span className="opacity-70"> · +{expiringSoon.fabs.length - 6} más</span>
              )}
            </p>
          </div>
        </div>
      )}

      {/* Módulos */}
      {modules.length === 0 ? (
        <div className="card text-center py-12">
          <p className="text-gray-400 text-sm">
            No hay promociones activas para el filtro seleccionado.
          </p>
          <p className="text-gray-300 text-xs mt-1">
            Ampliá el rango de fechas o cambiá el país para ver más resultados.
          </p>
        </div>
      ) : (
        <div className="space-y-6">
          {modules.map((g) => {
            const top = g.items[0]
            // Mostramos TODOS los productos restantes (antes estaban limitados
            // a 3 con slice(1, 4) — el usuario pidió traer todas las promos).
            const rest = g.items.slice(1)
            const displayName = FABRICANTE_DISPLAY[g.fabricante] || g.fabricante
            const label = promoLabel(g.copy, g.pct)

            // --- Urgencia del módulo: ¿hay items que expiran en ≤3 días? ----
            // Calculamos la info de fecha más urgente del grupo para pintar
            // un aviso al top del módulo. El usuario pidió: "mensaje avisando
            // cuáles promo terminan pronto o al menos con tres días de
            // diferencia".
            const itemsWithDays = g.items.map((it) => ({
              ...it,
              __daysLeft: daysUntilEnd(it.fecha_fin),
              __duration: promoDurationDays(it.fecha_inicio, it.fecha_fin),
            }))
            const minDaysLeft = itemsWithDays
              .map((it) => it.__daysLeft)
              .filter((d) => d !== null && d >= 0)
              .reduce((min, d) => (min === null || d < min ? d : min), null)
            const groupUrgency = urgencyBucket(minDaysLeft)
            // Set con los ids de los items que entran en la ventana ≤3 días
            // para resaltarlos visualmente dentro de la lista.
            const urgentItemIds = new Set(
              itemsWithDays
                .filter((it) => it.__daysLeft !== null && it.__daysLeft >= 0 && it.__daysLeft <= 3)
                .map((it) => it.id)
            )

            return (
              <div key={`${g.fabricante}::${g.promoKey}`} className="card p-0 overflow-hidden">
                {/* Header del grupo */}
                <div
                  className="px-5 py-4 flex items-center justify-between border-b border-gray-100 gap-4"
                  style={{ background: 'linear-gradient(135deg, #0A192F 0%, #1E293B 100%)' }}
                >
                  <div className="min-w-0">
                    <p className="text-[10px] font-semibold text-slate-400 uppercase tracking-widest">
                      Laboratorio
                    </p>
                    <h3 className="text-lg font-headline font-extrabold text-white truncate">
                      {displayName}
                    </h3>
                    {/* Copy de la promoción (no sólo el %) */}
                    <p className="text-xs text-slate-300 mt-1 flex items-center gap-1.5 max-w-xl">
                      <Tag size={11} className="text-slate-400 shrink-0" />
                      <span className="line-clamp-2 leading-snug">{label}</span>
                    </p>
                  </div>
                  <div className="flex items-center gap-3 shrink-0">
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

                {/* Aviso de urgencia — el usuario lo pidió explícito: si hay
                    items que terminan en ≤3 días, mostrar un banner bien
                    visible sobre el contenido del módulo. */}
                {(groupUrgency === 'urgente' || groupUrgency === 'expira-hoy') && (
                  <div
                    className="px-5 py-2.5 flex items-center gap-2 border-b"
                    style={{
                      background: '#FEF3C7',
                      borderColor: '#FDE68A',
                      color: '#92400E',
                    }}
                  >
                    <AlertTriangle size={14} className="shrink-0" />
                    <p className="text-xs font-semibold">
                      {groupUrgency === 'expira-hoy'
                        ? `⚠ ¡Esta promo expira hoy! Últimas horas para aprovecharla.`
                        : minDaysLeft === 1
                          ? `⚠ Esta promo termina MAÑANA (1 día restante). Urgente.`
                          : `⚠ Esta promo termina en ${minDaysLeft} días. Aviso temprano.`}
                    </p>
                  </div>
                )}

                <div className="grid md:grid-cols-3 gap-4 p-5">
                  {/* Producto estrella + Texto Sugerido */}
                  <div className="md:col-span-1 space-y-3">
                    <div className="rounded-xl border border-gray-200 p-4 bg-gray-50">
                      <div className="flex gap-3 items-start">
                        <ProductImage
                          src={top.url_image}
                          alt={top.nombre_producto}
                          size="lg"
                          rounded="xl"
                          fallbackBg="#0A192F"
                        />
                        <div className="flex-1 min-w-0">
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
                            {top.sku
                              ? <>{top.sku} · {top.pais}</>
                              : <><span className="italic text-gray-400">Sin SKU</span> · {top.pais}</>}
                          </p>
                          {/* Copy de la promoción específica de este producto */}
                          {top.promocion_marca && (
                            <p className="text-[11px] text-gray-600 mt-2 leading-snug line-clamp-2">
                              {top.promocion_marca}
                            </p>
                          )}
                        </div>
                      </div>
                      {/* Bloque de vigencia RESALTADO — el usuario pidió
                          destacar las fechas. Mostramos inicio → fin, duración
                          total y días restantes con color según urgencia. */}
                      {(() => {
                        const daysLeft = daysUntilEnd(top.fecha_fin)
                        const duration = promoDurationDays(top.fecha_inicio, top.fecha_fin)
                        const bucket = urgencyBucket(daysLeft)
                        const bg  = bucket === 'urgente' || bucket === 'expira-hoy' ? '#FEF3C7' : bucket === 'pronto' ? '#FEF9C3' : '#F1F5F9'
                        const fg  = bucket === 'urgente' || bucket === 'expira-hoy' ? '#92400E' : bucket === 'pronto' ? '#854D0E' : '#334155'
                        const bd  = bucket === 'urgente' || bucket === 'expira-hoy' ? '#FDE68A' : bucket === 'pronto' ? '#FDE68A' : '#E2E8F0'
                        return (
                          <div
                            className="mt-3 rounded-lg px-3 py-2 border"
                            style={{ background: bg, borderColor: bd, color: fg }}
                          >
                            <p className="text-[10px] font-bold uppercase tracking-wider flex items-center gap-1 opacity-80">
                              <Calendar size={10} />
                              Vigencia
                            </p>
                            <p className="text-xs font-bold leading-tight mt-0.5">
                              {formatDate(top.fecha_inicio)} → {formatDate(top.fecha_fin)}
                            </p>
                            <p className="text-[11px] mt-1 flex items-center gap-1.5 flex-wrap">
                              <Clock size={10} className="opacity-70" />
                              {duration !== null && (
                                <span className="font-semibold">
                                  {duration} día{duration === 1 ? '' : 's'}
                                </span>
                              )}
                              {daysLeft !== null && daysLeft >= 0 && (
                                <>
                                  <span className="opacity-40">·</span>
                                  <span className="font-bold">
                                    {daysLeft === 0
                                      ? 'EXPIRA HOY'
                                      : daysLeft === 1
                                        ? 'termina MAÑANA'
                                        : `${daysLeft} días restantes`}
                                  </span>
                                </>
                              )}
                              {daysLeft !== null && daysLeft < 0 && (
                                <>
                                  <span className="opacity-40">·</span>
                                  <span className="font-bold">expirada</span>
                                </>
                              )}
                            </p>
                          </div>
                        )
                      })()}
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
                        {buildCopy(top, g.copy)}
                      </p>
                      <div className="flex gap-2">
                        <button
                          onClick={() => copyToClipboard(`${g.fabricante}::${g.promoKey}`, top, g.copy)}
                          className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-medium text-gray-700 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 transition-colors"
                        >
                          <Copy size={11} />
                          {copiedKey === `${g.fabricante}::${g.promoKey}` ? '¡Copiado!' : 'Copy'}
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

                  {/* Lista del resto de productos del mismo grupo */}
                  <div className="md:col-span-2">
                    <p className="text-xs font-semibold text-gray-500 mb-3 uppercase tracking-wider">
                      {g.count > 1
                        ? `Otros productos con esta promo (${g.count - 1})`
                        : 'Sólo 1 producto en esta promo'}
                    </p>
                    <div className="space-y-2">
                      {rest.map((item, i) => {
                        const status = getPromoStatus(item.fecha_inicio, item.fecha_fin)
                        const isLive = status === 'activo' || status === 'expira-pronto'
                        const daysLeft = daysUntilEnd(item.fecha_fin)
                        const isUrgent = urgentItemIds.has(item.id)
                        return (
                          <div
                            key={item.id}
                            className={`flex items-center gap-3 p-3 rounded-xl border transition-colors ${
                              isUrgent
                                ? 'bg-amber-50 border-amber-200 hover:bg-amber-100'
                                : 'bg-gray-50 border-gray-100 hover:bg-gray-100'
                            }`}
                          >
                            <ProductImage
                              src={item.url_image}
                              alt={item.nombre_producto}
                              size="sm"
                              rounded="lg"
                              fallbackBg={i === 0 ? '#0A192F' : '#1E293B'}
                            />
                            <div className="flex-1 min-w-0">
                              <div className="flex items-center gap-2 mb-0.5 flex-wrap">
                                <p className="text-xs font-semibold text-gray-700 truncate">
                                  {item.pais}
                                  {item.tipo_campana && ` · ${item.tipo_campana.toUpperCase()}`}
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
                                {isUrgent && (
                                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-amber-200 text-amber-800 flex items-center gap-0.5">
                                    <AlertTriangle size={9} />
                                    {daysLeft === 0
                                      ? 'HOY'
                                      : daysLeft === 1
                                        ? 'MAÑANA'
                                        : `${daysLeft}D`}
                                  </span>
                                )}
                                {!item.sku && (
                                  <span className="text-[9px] font-bold px-1.5 py-0.5 rounded-full bg-slate-100 text-slate-500" title="Promoción sin SKU asignado">
                                    SIN SKU
                                  </span>
                                )}
                              </div>
                              <p className="text-xs text-gray-500 truncate">{item.nombre_producto}</p>
                              {item.promocion_marca && item.promocion_marca !== g.copy && (
                                <p className="text-[10px] text-gray-400 truncate mt-0.5">
                                  {item.promocion_marca}
                                </p>
                              )}
                              {/* Línea de vigencia resaltada en la fila */}
                              <p className={`text-[10px] mt-1 flex items-center gap-1 font-medium ${
                                isUrgent ? 'text-amber-800' : 'text-gray-500'
                              }`}>
                                <Calendar size={9} className="opacity-70" />
                                {formatDate(item.fecha_inicio)} → {formatDate(item.fecha_fin)}
                                {daysLeft !== null && daysLeft >= 0 && (
                                  <span className={`ml-1 font-bold ${isUrgent ? 'text-amber-900' : 'text-gray-600'}`}>
                                    · {daysLeft === 0 ? 'expira HOY' : daysLeft === 1 ? 'termina mañana' : `${daysLeft}d restantes`}
                                  </span>
                                )}
                              </p>
                            </div>
                            <div className="text-right shrink-0">
                              <p className="text-xs font-bold text-gray-800">
                                {item.total_descuento_colP}% OFF
                              </p>
                              <p className="text-[10px] text-gray-400">
                                hasta {formatDate(item.fecha_fin)}
                              </p>
                            </div>
                            {item.url ? (
                              <a
                                href={item.url}
                                target="_blank"
                                rel="noreferrer"
                                className="p-1.5 text-gray-400 hover:text-gray-600 rounded-lg"
                                title="Abrir en lentesplus.com"
                              >
                                <ExternalLink size={13} />
                              </a>
                            ) : (
                              <button
                                className="p-1.5 text-gray-300 rounded-lg cursor-not-allowed"
                                title="Sin URL mapeada"
                                disabled
                              >
                                <ExternalLink size={13} />
                              </button>
                            )}
                          </div>
                        )
                      })}
                      {rest.length === 0 && (
                        <p className="text-xs text-gray-300 italic text-center py-2">
                          (Este módulo solo tiene el producto destacado.)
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
