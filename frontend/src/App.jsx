import { useState } from 'react'
import { format } from 'date-fns'
import { Zap } from 'lucide-react'
import Sidebar from './components/Sidebar'
import Header from './components/Header'
import Dashboard from './components/Dashboard'
import TrackingTable from './components/TrackingTable'
import EmailBuilder from './components/EmailBuilder'
import BannerBuilder from './components/BannerBuilder'
import RawData from './components/RawData'
import { useRebatesData } from './hooks/useRebatesData'
import { useUrlMappings, enrichRowsWithMappings } from './hooks/useUrlMappings'
import { PAISES, PAIS_NOMBRES } from './data/mockData'
import { parseDate } from './utils/dateUtils'

// Returns today's date string as YYYY-MM-DD
const todayStr = () => format(new Date(), 'yyyy-MM-dd')

export default function App() {
  const [activeView, setActiveView] = useState('dashboard')
  const [selectedPais, setSelectedPais] = useState('Todos')
  const [dateFrom, setDateFrom] = useState(todayStr())
  const [dateTo, setDateTo] = useState(todayStr())

  const { data, loading, loadingProgress, loadingStatus, source, lastUpdated, refetch } = useRebatesData()
  const { map: urlMap } = useUrlMappings()

  // Inyectamos url / url_image / slug en cada fila desde el mapeo SKU → URL.
  // Esto hace que los componentes puedan mostrar la imagen del producto sin
  // pedirla por separado.
  const enrichedData = enrichRowsWithMappings(data, urlMap)

  // Filter data by date range: keep rows whose promo overlaps the selected range
  const filteredByDate = enrichedData.filter(item => {
    const start = parseDate(item.fecha_inicio)
    const end = parseDate(item.fecha_fin)
    const from = parseDate(dateFrom)
    const to = parseDate(dateTo)
    if (!start || !end || !from || !to) return true
    // Overlap: promo starts before or on dateTo, AND promo ends after or on dateFrom
    return start <= to && end >= from
  })

  const renderView = () => {
    switch (activeView) {
      case 'dashboard':
        return <Dashboard data={filteredByDate} selectedPais={selectedPais} />
      case 'tracking':
        return <TrackingTable data={filteredByDate} selectedPais={selectedPais} />
      case 'email-builder':
        return <EmailBuilder data={filteredByDate} selectedPais={selectedPais} />
      case 'banner-builder':
        return <BannerBuilder data={filteredByDate} selectedPais={selectedPais} />
      case 'raw-data':
        return <RawData data={filteredByDate} totalCount={enrichedData.length} dateFrom={dateFrom} dateTo={dateTo} />
      default:
        return <Dashboard data={filteredByDate} selectedPais={selectedPais} />
    }
  }

  return (
    <div className="flex h-screen overflow-hidden bg-neutral">
      {/* Full-screen loader overlay */}
      {loading && (
        <div className="fixed inset-0 z-50 flex items-center justify-center" style={{ background: '#0A192F' }}>
          <div className="text-center w-72">
            {/* Logo */}
            <div className="flex items-center justify-center gap-3 mb-8">
              <div className="w-10 h-10 rounded-xl bg-red-600 flex items-center justify-center">
                <Zap size={20} className="text-white" fill="white" />
              </div>
              <div className="text-left">
                <p className="text-white font-headline font-extrabold text-lg leading-tight">Rebates Intelligence</p>
                <p className="text-slate-500 text-xs">LATAM Promo Optimizer</p>
              </div>
            </div>

            {/* Progress bar */}
            <div className="w-full h-1.5 bg-white/10 rounded-full overflow-hidden mb-3">
              <div
                className="h-full rounded-full transition-all duration-500"
                style={{ width: `${loadingProgress}%`, background: '#D32F2F' }}
              />
            </div>

            <p className="text-slate-400 text-sm">{loadingStatus}</p>
            <p className="text-slate-600 text-xs mt-1">{loadingProgress}%</p>
          </div>
        </div>
      )}

      {/* Sidebar */}
      <Sidebar activeView={activeView} setActiveView={setActiveView} />

      {/* Main content */}
      <div className="flex-1 flex flex-col overflow-hidden">

        {/* Global filter bar: País + Date Range */}
        <div className="bg-white border-b border-gray-100 px-6 py-2 flex items-center gap-4 flex-wrap">
          {/* País buttons */}
          <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">País:</span>
          <div className="flex gap-1.5">
            {PAISES.map(p => (
              <button
                key={p}
                onClick={() => setSelectedPais(p)}
                className={`px-3 py-1 text-xs font-semibold rounded-lg transition-all ${
                  selectedPais === p
                    ? 'text-white shadow-sm'
                    : 'text-gray-500 bg-gray-100 hover:bg-gray-200'
                }`}
                style={selectedPais === p ? { background: '#0A192F' } : {}}
              >
                {PAIS_NOMBRES[p] || p}
              </button>
            ))}
          </div>

          {/* Divider */}
          <div className="h-5 w-px bg-gray-200" />

          {/* Date range */}
          <span className="text-xs font-semibold text-gray-400 uppercase tracking-wider">Rango:</span>
          <div className="flex items-center gap-2">
            <input
              type="date"
              value={dateFrom}
              onChange={e => setDateFrom(e.target.value)}
              className="px-2.5 py-1 text-xs border border-gray-200 rounded-lg text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary/20 bg-white"
            />
            <span className="text-xs text-gray-400">→</span>
            <input
              type="date"
              value={dateTo}
              onChange={e => setDateTo(e.target.value)}
              className="px-2.5 py-1 text-xs border border-gray-200 rounded-lg text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary/20 bg-white"
            />
            <button
              onClick={() => { setDateFrom(todayStr()); setDateTo(todayStr()) }}
              className="px-2.5 py-1 text-xs font-semibold bg-gray-100 text-gray-600 rounded-lg hover:bg-gray-200 transition-colors"
              title="Resetear a hoy"
            >
              Hoy
            </button>
          </div>

          {/* Record count + last updated */}
          <div className="ml-auto flex items-center gap-3">
            <span className="text-xs text-gray-400">
              <span className="font-semibold text-gray-600">{filteredByDate.length}</span> registros
              {enrichedData.length !== filteredByDate.length && (
                <span className="text-gray-300"> / {enrichedData.length} total</span>
              )}
            </span>
            {lastUpdated && (
              <span className="text-xs text-gray-300">
                Sync: {lastUpdated.toLocaleTimeString()}
              </span>
            )}
          </div>
        </div>

        {/* Header (solo indicadores de estado) */}
        <Header
          data={filteredByDate}
          source={source}
          lastUpdated={lastUpdated}
          onRefresh={refetch}
        />

        {/* Page content */}
        <main className="flex-1 overflow-y-auto">
          {renderView()}
        </main>
      </div>
    </div>
  )
}
