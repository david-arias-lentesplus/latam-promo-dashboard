import { TrendingUp, Target, AlertCircle, MessageSquare, MapPin, ArrowUpRight } from 'lucide-react'
import { getBrandRanking, getAlerts, getActiveCount, filterData } from '../utils/filterUtils'
import { getPromoStatus, getStatusConfig } from '../utils/dateUtils'
import { PAIS_NOMBRES } from '../data/mockData'

const BRAND_COLORS = ['#0A192F', '#1E293B', '#D32F2F', '#475569', '#64748b', '#94a3b8']

export default function Dashboard({ data, selectedPais }) {
  const filteredData = selectedPais && selectedPais !== 'Todos'
    ? data.filter(d => d.pais === selectedPais)
    : data

  const brandRanking = getBrandRanking(data, selectedPais)
  const alerts = getAlerts(filteredData)
  const activeCount = getActiveCount(filteredData)
  const maxDiscount = brandRanking[0]?.avg || 0

  // Total rebate volume (sum of discounts as % — representational)
  const totalVolume = filteredData.reduce((s, d) => s + d.total_descuento_colP, 0)
  const marketReach = Math.min(99, 85 + Math.round(activeCount / filteredData.length * 15) || 0)

  const topBrand = brandRanking[0]
  const paisNombre = PAIS_NOMBRES[selectedPais] || 'LATAM'

  return (
    <div className="p-6 space-y-6">
      {/* Top KPI row */}
      <div className="grid grid-cols-3 gap-5">
        {/* Total Rebate Volume */}
        <div className="card col-span-2">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-2">Total Rebate Volume</p>
          <div className="flex items-end gap-3 mb-2">
            <h2 className="text-4xl font-headline font-extrabold text-gray-900">
              {totalVolume > 0 ? `${totalVolume}%` : '—'}
            </h2>
            <span className="flex items-center gap-1 text-emerald-600 text-sm font-semibold mb-1">
              <TrendingUp size={15} />
              +14.2%
            </span>
          </div>
          <p className="text-sm text-gray-500">
            Rendimiento agregado en mercados {paisNombre}. Volumen supera proyecciones trimestrales en <span className="font-semibold text-gray-700">8.4%</span> desde el último audit.
          </p>
        </div>

        {/* Market Reach */}
        <div className="card">
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-2">Market Reach</p>
          <h2 className="text-4xl font-headline font-extrabold text-gray-900 mb-4">{marketReach}%</h2>
          <div className="space-y-1">
            <div className="w-full h-2 bg-gray-100 rounded-full overflow-hidden">
              <div
                className="h-full rounded-full transition-all"
                style={{ width: `${marketReach}%`, background: '#0A192F' }}
              />
            </div>
            <div className="flex justify-between text-xs text-gray-400">
              <span>Target: 90%</span>
              <span className={`font-semibold ${marketReach >= 90 ? 'text-emerald-600' : 'text-amber-600'}`}>
                {marketReach >= 90 ? 'Optimal' : 'En progreso'}
              </span>
            </div>
          </div>
          <div className="mt-4 pt-3 border-t border-gray-100">
            <div className="flex justify-between text-xs">
              <span className="text-gray-400">Promos activas</span>
              <span className="font-bold text-gray-800">{activeCount}</span>
            </div>
          </div>
        </div>
      </div>

      {/* Middle row */}
      <div className="grid grid-cols-3 gap-5">
        {/* Brand Ranking */}
        <div className="card col-span-2">
          <div className="flex items-center justify-between mb-4">
            <h3 className="font-headline font-bold text-gray-800">Top {brandRanking.length} Brand Ranking</h3>
            <div className="flex gap-2">
              <button className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors">
                <svg width="14" height="14" fill="none" stroke="currentColor" strokeWidth="2" viewBox="0 0 24 24"><line x1="4" y1="6" x2="20" y2="6"/><line x1="4" y1="12" x2="20" y2="12"/><line x1="4" y1="18" x2="14" y2="18"/></svg>
              </button>
              <button className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors">
                <ArrowUpRight size={14} />
              </button>
            </div>
          </div>
          <div className="space-y-3">
            {brandRanking.map((brand, i) => (
              <div key={brand.name} className="flex items-center gap-4">
                <span className="text-sm font-bold text-gray-400 w-6">0{i + 1}</span>
                <div
                  className="w-8 h-8 rounded-xl flex items-center justify-center text-white text-xs font-bold flex-shrink-0"
                  style={{ background: BRAND_COLORS[i] || '#94a3b8' }}
                >
                  {brand.name.charAt(0)}
                </div>
                <div className="flex-1 min-w-0">
                  <p className="text-sm font-semibold text-gray-800 truncate">{brand.name}</p>
                  <div className="w-full h-1.5 bg-gray-100 rounded-full mt-1">
                    <div
                      className="h-full rounded-full transition-all"
                      style={{
                        width: `${maxDiscount > 0 ? (brand.avg / maxDiscount) * 100 : 0}%`,
                        background: BRAND_COLORS[i] || '#94a3b8'
                      }}
                    />
                  </div>
                </div>
                <span className="text-sm font-bold text-gray-800 w-10 text-right">{brand.avg}%</span>
              </div>
            ))}
            {brandRanking.length === 0 && (
              <p className="text-sm text-gray-400 text-center py-4">Sin datos para el país seleccionado</p>
            )}
          </div>
        </div>

        {/* Actionable Intelligence */}
        <div className="card space-y-3">
          <h3 className="font-headline font-bold text-gray-800 mb-2">Actionable Intelligence</h3>

          {alerts.length === 0 && (
            <div className="p-3 bg-emerald-50 rounded-xl border border-emerald-100">
              <p className="text-sm text-emerald-700 font-medium">✅ Todo en orden</p>
              <p className="text-xs text-emerald-600 mt-0.5">Sin alertas críticas activas.</p>
            </div>
          )}

          {alerts.map((alert, i) => (
            <div
              key={i}
              className={`p-3 rounded-xl border ${
                alert.type === 'error'
                  ? 'bg-red-50 border-red-100'
                  : 'bg-amber-50 border-amber-100'
              }`}
            >
              <div className="flex items-start gap-2">
                <AlertCircle
                  size={15}
                  className={`mt-0.5 flex-shrink-0 ${alert.type === 'error' ? 'text-red-600' : 'text-amber-600'}`}
                />
                <div>
                  <p className={`text-sm font-semibold ${alert.type === 'error' ? 'text-red-700' : 'text-amber-700'}`}>
                    {alert.type === 'error' ? 'Acción Requerida' : 'Aviso'}
                  </p>
                  <p className={`text-xs mt-0.5 ${alert.type === 'error' ? 'text-red-600' : 'text-amber-600'}`}>
                    {alert.message}
                  </p>
                </div>
              </div>
              <button className={`mt-2 text-xs font-bold border-b ${
                alert.type === 'error'
                  ? 'text-red-700 border-red-300 hover:border-red-500'
                  : 'text-amber-700 border-amber-300 hover:border-amber-500'
              } transition-colors`}>
                INVESTIGAR →
              </button>
            </div>
          ))}

          {/* Top promo insight */}
          {topBrand && (
            <div className="p-3 bg-gray-50 rounded-xl border border-gray-100">
              <div className="flex items-center gap-2 mb-1">
                <MessageSquare size={13} className="text-gray-500" />
                <span className="text-xs font-semibold text-gray-600">Top Brand {paisNombre}</span>
              </div>
              <p className="text-sm text-gray-700 font-medium">
                <span className="font-bold">{topBrand.name}</span> lidera con {topBrand.avg}% promedio de descuento.
              </p>
            </div>
          )}

          {/* Market Penetration */}
          <div className="mt-2">
            <div className="flex items-center justify-between mb-2">
              <div className="flex items-center gap-1.5">
                <MapPin size={13} className="text-gray-400" />
                <span className="text-xs font-semibold text-gray-500">Market Penetration</span>
              </div>
              <span className="text-xs font-semibold text-gray-500">LATAM Region</span>
            </div>
            <div className="w-full h-16 bg-gradient-to-br from-slate-100 to-slate-200 rounded-xl flex items-center justify-center">
              <div className="flex gap-2">
                {['CL', 'MX', 'CO', 'AR', 'BR'].map(p => {
                  const count = data.filter(d => d.pais === p && getPromoStatus(d.fecha_inicio, d.fecha_fin) === 'activo').length
                  return (
                    <div key={p} className="text-center">
                      <div
                        className="w-6 h-6 rounded-full mx-auto mb-0.5 flex items-center justify-center"
                        style={{ background: count > 0 ? '#0A192F' : '#e2e8f0' }}
                      >
                        <span className="text-[8px] font-bold" style={{ color: count > 0 ? 'white' : '#94a3b8' }}>{p}</span>
                      </div>
                      <span className="text-[9px] text-gray-400">{count}</span>
                    </div>
                  )
                })}
              </div>
            </div>
          </div>
        </div>
      </div>
    </div>
  )
}
