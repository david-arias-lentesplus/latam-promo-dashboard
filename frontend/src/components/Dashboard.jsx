import { useMemo } from 'react'
import {
  CheckCircle2, AlertTriangle, Package, Radar, Clock, TrendingUp,
} from 'lucide-react'
import { getPromoStatus, parseDate, formatDate } from '../utils/dateUtils'
import { PAIS_NOMBRES } from '../data/mockData'
import { useScrapeStore } from '../hooks/useScrapeStore'
import { isDiscrepancy } from '../utils/scraper'

// ---------------------------------------------------------------------------
// Dashboard (rediseñado)
//
// Foco: visibilidad operativa sobre las promos activas y los resultados del
// scrap. No repetimos métricas que ya están en la tabla de Tracking.
//
// Módulos:
//   1. KPI superior
//      · Promociones activas (total agregado según rango de fechas + país)
//      · Promos OK (del último scrap)
//      · Promos con error (del último scrap)
//      · SKUs registrados únicos (sobre el dataset)
//
//   2. Panorama por país (4 tarjetas, CL/MX/CO/AR)
//      Cada tarjeta muestra total activos + top 3 fabricantes con barra.
//
//   3. Discrepancias del último scrap (lista corta) + expirando pronto por país.
// ---------------------------------------------------------------------------

const COUNTRY_ORDER = ['CL', 'MX', 'CO', 'AR']
const FLAGS = { CL: '🇨🇱', MX: '🇲🇽', CO: '🇨🇴', AR: '🇦🇷' }

const statusIsActive = (status) => status === 'activo' || status === 'expira-pronto'

export default function Dashboard({ data, selectedPais }) {
  // Scope por país seleccionado (si no es 'Todos').
  const scoped = useMemo(() => {
    if (!selectedPais || selectedPais === 'Todos') return data
    return data.filter((d) => d.pais === selectedPais)
  }, [data, selectedPais])

  // Resultados persistentes del último scrap (funcionan aunque el usuario
  // haya cambiado de pestaña entre tanto).
  const { verdicts, ranAt } = useScrapeStore()

  // ── KPIs ────────────────────────────────────────────────────────────────
  const activeCount = useMemo(
    () => scoped.filter((d) => statusIsActive(getPromoStatus(d.fecha_inicio, d.fecha_fin))).length,
    [scoped],
  )

  const okCount    = verdicts.filter((v) => v.severity === 'ok').length
  const errorCount = verdicts.filter((v) => isDiscrepancy(v)).length

  const skuCount = useMemo(() => {
    const set = new Set()
    for (const d of scoped) {
      if (d.sku && String(d.sku).trim() !== '') set.add(String(d.sku).trim())
    }
    return set.size
  }, [scoped])

  // ── Por país (siempre sobre el dataset completo, no sobre scoped) ───────
  const perCountry = useMemo(() => {
    const map = {}
    for (const pais of COUNTRY_ORDER) {
      map[pais] = { active: [], total: 0, byFab: {} }
    }
    for (const d of data) {
      if (!map[d.pais]) continue
      if (!statusIsActive(getPromoStatus(d.fecha_inicio, d.fecha_fin))) continue
      map[d.pais].active.push(d)
      map[d.pais].total += 1
      const fab = d.fabricante || 'Sin fabricante'
      map[d.pais].byFab[fab] = (map[d.pais].byFab[fab] || 0) + 1
    }
    return map
  }, [data])

  // ── Expirando pronto por país ───────────────────────────────────────────
  const expiringByCountry = useMemo(() => {
    const map = {}
    for (const pais of COUNTRY_ORDER) map[pais] = []
    for (const d of data) {
      if (!map[d.pais]) continue
      const status = getPromoStatus(d.fecha_inicio, d.fecha_fin)
      if (status === 'expira-pronto') map[d.pais].push(d)
    }
    // Ordenamos por fecha_fin ascendente.
    for (const pais of COUNTRY_ORDER) {
      map[pais].sort((a, b) => {
        const da = parseDate(a.fecha_fin)
        const db = parseDate(b.fecha_fin)
        return (da?.getTime() || 0) - (db?.getTime() || 0)
      })
    }
    return map
  }, [data])

  // ── Discrepancias detectadas en el último scrap ─────────────────────────
  const discrepancies = useMemo(() => {
    return verdicts.filter((v) => isDiscrepancy(v)).slice(0, 8)
  }, [verdicts])

  const paisNombre = PAIS_NOMBRES[selectedPais] || 'LATAM'

  return (
    <div className="p-6 space-y-6">
      {/* ── KPI row ──────────────────────────────────────────────────────── */}
      <div>
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-1">
          Panel Operativo · {paisNombre}
        </p>
        <h2 className="text-2xl font-headline font-extrabold text-gray-900">Estado del portafolio</h2>
      </div>

      <div className="grid grid-cols-4 gap-4">
        <KpiCard
          icon={<Radar size={14} />}
          label="Promociones activas"
          value={activeCount.toLocaleString()}
          hint={`En vigor hoy en ${paisNombre}`}
          tone="primary"
        />
        <KpiCard
          icon={<CheckCircle2 size={14} />}
          label="Promos verificadas OK"
          value={okCount.toLocaleString()}
          hint={ranAt ? `Último scrap: ${new Date(ranAt).toLocaleTimeString('es-CO')}` : 'Aún no se corre el scrap'}
          tone="emerald"
        />
        <KpiCard
          icon={<AlertTriangle size={14} />}
          label="Promos con error"
          value={errorCount.toLocaleString()}
          hint={errorCount > 0 ? 'Requieren revisión manual' : 'Sin errores pendientes'}
          tone={errorCount > 0 ? 'red' : 'slate'}
        />
        <KpiCard
          icon={<Package size={14} />}
          label="SKUs registrados"
          value={skuCount.toLocaleString()}
          hint={`Únicos en ${paisNombre}`}
          tone="slate"
        />
      </div>

      {/* ── 4 Países ─────────────────────────────────────────────────────── */}
      <div>
        <div className="flex items-center justify-between mb-3">
          <h3 className="font-headline font-bold text-gray-800">Panorama por país</h3>
          <span className="text-xs text-gray-400">Promos activas y principales fabricantes</span>
        </div>
        <div className="grid grid-cols-4 gap-4">
          {COUNTRY_ORDER.map((pais) => {
            const info = perCountry[pais]
            const topFabs = Object.entries(info.byFab)
              .map(([name, count]) => ({ name, count }))
              .sort((a, b) => b.count - a.count)
              .slice(0, 3)
            const topMax = topFabs[0]?.count || 0
            return (
              <div
                key={pais}
                className="card"
                style={{
                  borderColor: info.total > 0 ? '#E5E7EB' : '#F3F4F6',
                  background: info.total > 0 ? 'white' : '#F9FAFB',
                }}
              >
                <div className="flex items-center gap-2 mb-3">
                  <span className="text-xl">{FLAGS[pais] || '🌎'}</span>
                  <div>
                    <p className="text-sm font-semibold text-gray-800 leading-tight">
                      {PAIS_NOMBRES[pais] || pais}
                    </p>
                    <p className="text-[11px] text-gray-400 uppercase tracking-wider">{pais}</p>
                  </div>
                  <span className="ml-auto text-2xl font-headline font-extrabold text-gray-900">
                    {info.total}
                  </span>
                </div>

                {/* Top fabricantes en barras */}
                {topFabs.length > 0 ? (
                  <div className="space-y-1.5">
                    {topFabs.map((f) => (
                      <div key={f.name} className="text-[11px]">
                        <div className="flex justify-between text-gray-600 mb-0.5">
                          <span className="truncate pr-2">{f.name}</span>
                          <span className="font-semibold text-gray-800">{f.count}</span>
                        </div>
                        <div className="w-full h-1 bg-gray-100 rounded-full overflow-hidden">
                          <div
                            className="h-full rounded-full"
                            style={{
                              width: `${topMax > 0 ? (f.count / topMax) * 100 : 0}%`,
                              background: '#0A192F',
                            }}
                          />
                        </div>
                      </div>
                    ))}
                  </div>
                ) : (
                  <p className="text-xs text-gray-300 text-center py-4">Sin promos activas</p>
                )}
              </div>
            )
          })}
        </div>
      </div>

      {/* ── Bottom: discrepancias + expirando ─────────────────────────────── */}
      <div className="grid grid-cols-2 gap-5">
        {/* Discrepancias del último scrap */}
        <div className="card">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-headline font-bold text-gray-800">Discrepancias del último scrap</h3>
            {verdicts.length > 0 && (
              <span className="text-xs text-gray-400">
                {errorCount} de {verdicts.length} revisadas
              </span>
            )}
          </div>
          {discrepancies.length === 0 ? (
            <div className="text-center py-6 text-gray-400 text-sm">
              {verdicts.length === 0
                ? 'Corre el scrap desde Tracking Status para ver qué promos no coinciden con el sitio.'
                : 'Todas las promos verificadas coinciden con el sitio.'}
            </div>
          ) : (
            <div className="space-y-2 max-h-64 overflow-y-auto">
              {discrepancies.map((v, i) => {
                const label = VERDICT_LABELS[v.verdict] || v.verdict
                return (
                  <div
                    key={i}
                    className="flex items-start gap-2 p-2 rounded-lg bg-red-50 border border-red-100"
                  >
                    <AlertTriangle size={12} className="text-red-600 mt-0.5 shrink-0" />
                    <div className="min-w-0 flex-1">
                      <p className="text-xs font-semibold text-red-700">
                        {v.sku || 'Sin SKU'} · {label}
                      </p>
                      {v.reasons?.[0] && (
                        <p className="text-[11px] text-red-600 mt-0.5 leading-snug">
                          {v.reasons[0]}
                        </p>
                      )}
                    </div>
                  </div>
                )
              })}
            </div>
          )}
        </div>

        {/* Expirando pronto */}
        <div className="card">
          <div className="flex items-center justify-between mb-3">
            <h3 className="font-headline font-bold text-gray-800">Expiran pronto por país</h3>
            <span className="text-xs text-gray-400 flex items-center gap-1">
              <Clock size={11} />
              Próximas 72h
            </span>
          </div>
          <div className="space-y-3">
            {COUNTRY_ORDER.map((pais) => {
              const list = expiringByCountry[pais] || []
              return (
                <div key={pais}>
                  <div className="flex items-center gap-2 mb-1">
                    <span className="text-sm">{FLAGS[pais] || '🌎'}</span>
                    <span className="text-xs font-semibold text-gray-700">
                      {PAIS_NOMBRES[pais] || pais}
                    </span>
                    <span className="ml-auto text-xs font-bold text-gray-800">{list.length}</span>
                  </div>
                  {list.length === 0 ? (
                    <p className="text-[11px] text-gray-300 pl-6">Sin promos por expirar</p>
                  ) : (
                    <ul className="space-y-0.5 pl-6">
                      {list.slice(0, 3).map((d) => (
                        <li key={d.id} className="flex items-center gap-2 text-[11px] text-gray-600">
                          <TrendingUp size={9} className="text-amber-600 shrink-0" />
                          <span className="truncate">{d.nombre_producto}</span>
                          <span className="ml-auto text-amber-600 font-semibold">
                            {formatDate(d.fecha_fin)}
                          </span>
                        </li>
                      ))}
                      {list.length > 3 && (
                        <li className="text-[11px] text-gray-400 pl-3">
                          + {list.length - 3} más...
                        </li>
                      )}
                    </ul>
                  )}
                </div>
              )
            })}
          </div>
        </div>
      </div>
    </div>
  )
}

const VERDICT_LABELS = {
  'active':           'Promoción activa',
  'pct-mismatch':     '% no coincide',
  'discount-mismatch':'% no coincide',
  'tier-not-found':   'Falta opción de volumen',
  'tier-mismatch':    'Precio de volumen no cuadra',
  'missing':          'Promo no encontrada',
  'out-of-stock':     'Producto agotado',
  'no-url':           'Sin URL mapeada',
  'guess-url':        'URL adivinada',
  'page-error':       'Error de página',
  'unknown':          'Sin datos',
}

function KpiCard({ icon, label, value, hint, tone = 'slate' }) {
  const tones = {
    primary: { bg: 'bg-white',       border: 'border-gray-200', value: 'text-gray-900',     icon: 'text-slate-700', hint: 'text-gray-400' },
    emerald: { bg: 'bg-emerald-50',  border: 'border-emerald-200', value: 'text-emerald-700', icon: 'text-emerald-600', hint: 'text-emerald-700' },
    red:     { bg: 'bg-red-50',      border: 'border-red-200',   value: 'text-red-700',      icon: 'text-red-600',   hint: 'text-red-600' },
    slate:   { bg: 'bg-white',       border: 'border-gray-200', value: 'text-gray-900',     icon: 'text-slate-400', hint: 'text-gray-400' },
  }
  const t = tones[tone] || tones.slate
  return (
    <div className={`card ${t.bg}`} style={{ borderColor: undefined }}>
      <div className="flex items-center gap-1.5 mb-1">
        <span className={t.icon}>{icon}</span>
        <p className="text-xs font-semibold text-gray-500 uppercase tracking-widest">{label}</p>
      </div>
      <p className={`text-3xl font-headline font-extrabold ${t.value}`}>{value}</p>
      {hint && <p className={`text-xs mt-1 ${t.hint}`}>{hint}</p>}
    </div>
  )
}
