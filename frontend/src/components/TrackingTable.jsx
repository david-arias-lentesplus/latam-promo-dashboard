import { useEffect, useState } from 'react'
import {
  Search, RefreshCw, Filter, AlertTriangle, CheckCircle, Clock, Image,
  MessageSquare, Radar, Loader2, X, Link2, Wifi, WifiOff
} from 'lucide-react'
import { getPromoStatus, getStatusConfig, formatDate } from '../utils/dateUtils'
import { getActiveCount, hasBannerCopy, hasWhatsApp } from '../utils/filterUtils'
import {
  runScrape, summarize, isDiscrepancy, scrapSingleRow, getBackendHealth,
} from '../utils/scraper'
import UrlMappingsPanel from './UrlMappingsPanel'
import { PAIS_NOMBRES } from '../data/mockData'

const PAIS_FLAGS = { CL: '🇨🇱', MX: '🇲🇽', CO: '🇨🇴', AR: '🇦🇷', BR: '🇧🇷' }

export default function TrackingTable({ data, selectedPais }) {
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState('Todos')

  // --- Scraping state ------------------------------------------------------
  const [scraping, setScraping] = useState(false)
  const [scrapeProgress, setScrapeProgress] = useState(0)
  const [scrapeResults, setScrapeResults] = useState(null)
  const [showUrlPanel, setShowUrlPanel] = useState(false)
  const [backend, setBackend] = useState({ ok: false, mode: null })
  const [singleScraping, setSingleScraping] = useState(null) // sku que se está re-scrapeando

  // Detectamos si el backend está vivo para decidir mock vs remote.
  useEffect(() => {
    let mounted = true
    getBackendHealth().then((h) => { if (mounted) setBackend(h) })
    const id = setInterval(() => {
      getBackendHealth().then((h) => { if (mounted) setBackend(h) })
    }, 30000)
    return () => { mounted = false; clearInterval(id) }
  }, [])

  const filtered = data.filter(item => {
    const matchPais = !selectedPais || selectedPais === 'Todos' || item.pais === selectedPais
    const matchSearch = !search || [item.nombre_producto, item.fabricante, item.pais, item.nombre_campana]
      .some(v => v?.toLowerCase().includes(search.toLowerCase()))
    const status = getPromoStatus(item.fecha_inicio, item.fecha_fin)
    const matchStatus = filterStatus === 'Todos' || status === filterStatus || (filterStatus === 'activo' && status === 'expira-pronto')
    return matchPais && matchSearch && matchStatus
  })

  const activeCount = getActiveCount(data.filter(d => !selectedPais || selectedPais === 'Todos' || d.pais === selectedPais))
  const discrepancias = scrapeResults?.discrepancias ?? 0
  const syncSuccess = scrapeResults
    ? Math.round(((scrapeResults.total - scrapeResults.discrepancias) / Math.max(1, scrapeResults.total)) * 1000) / 10
    : (data.length > 0 ? 99.2 : 0)

  // Llama al scraper. Si el backend Playwright está arriba, usa 'remote'
  // (Chromium real contra lentesplus.com); de lo contrario cae a mock.
  const beginScrap = async () => {
    setScraping(true)
    setScrapeProgress(0)
    setScrapeResults(null)

    const sample = filtered.length > 0 ? filtered : data
    const subset = sample.slice(0, 120) // cap para UI responsiva

    const mode = backend?.ok ? 'remote' : 'mock'
    const verdicts = await runScrape(subset, {
      mode,
      onProgress: (done, total) => {
        setScrapeProgress(Math.round((done / total) * 100))
      },
    })
    const summary = summarize(verdicts)
    setScrapeResults({ ...summary, verdicts, mode })
    setScraping(false)
  }

  // Re-scrap individual de una fila (botón Sync Web a la derecha).
  const beginScrapSingle = async (item) => {
    setSingleScraping(item.sku || item.id)
    try {
      const v = await scrapSingleRow(item)
      // Reemplazar el verdict de esa fila si ya hay scrapeResults.
      setScrapeResults((prev) => {
        const verdicts = prev?.verdicts ? [...prev.verdicts] : []
        const idx = verdicts.findIndex((r) => r.id === v.id || r.sku === v.sku)
        if (idx >= 0) verdicts[idx] = v
        else verdicts.push(v)
        const summary = summarize(verdicts)
        return { ...summary, verdicts, mode: prev?.mode || (backend?.ok ? 'remote' : 'mock') }
      })
    } finally {
      setSingleScraping(null)
    }
  }

  const cancelScrape = () => {
    // Can't truly abort the fake timers mid-loop — just clear state.
    setScraping(false)
    setScrapeProgress(0)
  }

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div>
        <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-1">LATAM Operations</p>
        <div className="flex items-center justify-between">
          <h2 className="text-2xl font-headline font-extrabold text-gray-900">Tracking Status</h2>
          <div className="flex gap-2 items-center">
            {/* Estado del backend */}
            <span
              className={`flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold rounded-full ${
                backend?.ok
                  ? 'bg-emerald-50 text-emerald-700 border border-emerald-200'
                  : 'bg-amber-50 text-amber-700 border border-amber-200'
              }`}
              title={
                backend?.ok
                  ? `Backend Playwright en línea (modo ${backend.mode})`
                  : 'Backend offline — usando datos simulados'
              }
            >
              {backend?.ok ? <Wifi size={11} /> : <WifiOff size={11} />}
              {backend?.ok ? `Backend: ${backend.mode}` : 'Backend offline'}
            </span>
            <button
              onClick={() => setShowUrlPanel(true)}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 transition-colors"
              title="Mapeo SKU → URL del producto en lentesplus.com"
            >
              <Link2 size={14} />
              Mapeo de URLs
            </button>
            <button className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 transition-colors">
              <Filter size={14} />
              Filters
            </button>
            <button
              onClick={scraping ? cancelScrape : beginScrap}
              disabled={data.length === 0}
              className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ background: scraping ? '#D32F2F' : '#0A192F' }}
              title="Analiza los sitios web para verificar si las promociones están activas conforme al CSV"
            >
              {scraping ? <><X size={14} />Cancelar Scrap</> : <><Radar size={14} />Begin Scrap</>}
            </button>
          </div>
        </div>
      </div>

      {showUrlPanel && (
        <UrlMappingsPanel onClose={() => setShowUrlPanel(false)} rows={data} />
      )}

      {/* Scrape progress / results banner */}
      {(scraping || scrapeResults) && (
        <div className={`card border ${
          scraping ? 'border-blue-200 bg-blue-50' :
          scrapeResults?.discrepancias > 0 ? 'border-red-200 bg-red-50' : 'border-emerald-200 bg-emerald-50'
        }`}>
          <div className="flex items-center gap-3">
            {scraping ? (
              <Loader2 size={16} className="animate-spin text-blue-600" />
            ) : scrapeResults?.discrepancias > 0 ? (
              <AlertTriangle size={16} className="text-red-600" />
            ) : (
              <CheckCircle size={16} className="text-emerald-600" />
            )}
            <div className="flex-1">
              <p className={`text-sm font-semibold ${
                scraping ? 'text-blue-700' :
                scrapeResults?.discrepancias > 0 ? 'text-red-700' : 'text-emerald-700'
              }`}>
                {scraping
                  ? `Analizando sitios... ${scrapeProgress}% (${Math.round((scrapeProgress / 100) * (scrapeResults?.total || 0))} revisadas)`
                  : scrapeResults
                  ? `Scrap finalizado · ${scrapeResults.total} URLs revisadas · ${scrapeResults.discrepancias} discrepancias`
                  : ''}
              </p>
              {scraping && (
                <div className="w-full h-1.5 bg-blue-100 rounded-full mt-2 overflow-hidden">
                  <div className="h-full bg-blue-600 transition-all" style={{ width: `${scrapeProgress}%` }} />
                </div>
              )}
            </div>
          </div>
        </div>
      )}

      {/* KPI Cards */}
      <div className="grid grid-cols-4 gap-4">
        <div className="card">
          <p className="text-xs text-gray-400 font-medium mb-1">Active Promos</p>
          <p className="text-3xl font-headline font-extrabold text-gray-900">{activeCount.toLocaleString()}</p>
          <p className="text-xs text-emerald-600 font-semibold mt-1">↑ +12.5% vs LW</p>
        </div>
        <div className="card border-red-200 bg-red-50">
          <p className="text-xs text-red-400 font-medium mb-1">Discrepancias</p>
          <p className="text-3xl font-headline font-extrabold text-red-600">{String(discrepancias).padStart(2, '0')}</p>
          <p className="text-xs text-red-500 font-semibold mt-1 flex items-center gap-1">
            <AlertTriangle size={10} />
            {scrapeResults ? 'Desde último scrap' : 'Pendiente scrap'}
          </p>
        </div>
        <div className="card">
          <p className="text-xs text-gray-400 font-medium mb-1">Sync Success</p>
          <p className="text-3xl font-headline font-extrabold text-gray-900">{syncSuccess}%</p>
          <p className="text-xs text-emerald-600 font-semibold mt-1 flex items-center gap-1">
            <CheckCircle size={10} />
            Healthy Operations
          </p>
        </div>
        <div className="card" style={{ background: '#0A192F' }}>
          <p className="text-xs text-slate-400 font-medium mb-1">Avg. Resolution Time</p>
          <p className="text-3xl font-headline font-extrabold text-white">42m</p>
          <p className="text-xs text-slate-400 font-semibold mt-1 flex items-center gap-1">
            <Clock size={10} />
            Real-time tracking
          </p>
        </div>
      </div>

      {/* Table */}
      <div className="card">
        <div className="flex items-center justify-between mb-4">
          <h3 className="font-headline font-bold text-gray-800">Detailed Reconciliation</h3>
          <div className="flex gap-2">
            <div className="relative">
              <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
              <input
                type="text"
                placeholder="Search brand, country..."
                value={search}
                onChange={e => setSearch(e.target.value)}
                className="pl-8 pr-3 py-2 text-sm bg-gray-50 border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/20 w-52"
              />
            </div>
            <select
              value={filterStatus}
              onChange={e => setFilterStatus(e.target.value)}
              className="filter-select"
            >
              <option value="Todos">Todos</option>
              <option value="activo">Activos</option>
              <option value="expira-pronto">Expiran Pronto</option>
              <option value="expirado">Expirados</option>
              <option value="pendiente">Pendientes</option>
            </select>
          </div>
        </div>

        <div className="space-y-2 max-h-[32rem] overflow-y-auto pr-1">
          {filtered.slice(0, 50).map((item) => {
            const status = getPromoStatus(item.fecha_inicio, item.fecha_fin)
            const config = getStatusConfig(status)
            const scrapeHit = scrapeResults?.verdicts?.find(r => r.id === item.id)
            const rowIsDiscrepancy = scrapeHit ? isDiscrepancy(scrapeHit) : false
            const withBanner = hasBannerCopy(item.promocion_marca)
            const withWA = hasWhatsApp(item.promocion_marca)
            const discount = item.total_descuento_colP

            return (
              <div
                key={item.id}
                className={`flex items-center gap-4 px-4 py-3 rounded-xl border transition-all ${
                  rowIsDiscrepancy
                    ? 'animate-pulse-red border-red-300 bg-red-50'
                    : 'bg-gray-50 border-gray-100 hover:bg-gray-100'
                }`}
              >
                {/* País */}
                <div className="flex items-center gap-2 w-24 shrink-0">
                  <span className="text-lg">{PAIS_FLAGS[item.pais] || '🌎'}</span>
                  <span className="text-sm font-semibold text-gray-700">{PAIS_NOMBRES[item.pais] || item.pais}</span>
                </div>

                {/* Fabricante */}
                <div className="w-32 shrink-0">
                  <p className="text-sm font-medium text-gray-600 truncate">{item.fabricante}</p>
                </div>

                {/* Producto */}
                <div className="w-56 shrink-0 min-w-0">
                  <p className="text-sm font-semibold text-gray-800 truncate">{item.nombre_producto}</p>
                  <p className="text-xs text-gray-400 truncate">{item.nombre_campana}</p>
                </div>

                {/* Promoción Marca (nueva columna) */}
                <div className="flex-1 min-w-0">
                  <p
                    className="text-xs text-gray-600 truncate"
                    title={item.promocion_marca || ''}
                  >
                    {item.promocion_marca || <span className="text-gray-300 italic">Sin copy</span>}
                  </p>
                </div>

                {/* Descuento % (nueva columna) */}
                <div className="w-20 shrink-0 text-center">
                  {discount > 0 ? (
                    <span
                      className="text-xs font-bold px-2 py-0.5 rounded-full text-white inline-block"
                      style={{
                        background:
                          discount >= 30 ? '#D32F2F' :
                          discount >= 15 ? '#0A192F' : '#64748b',
                      }}
                    >
                      {discount}%
                    </span>
                  ) : (
                    <span className="text-xs text-gray-300">—</span>
                  )}
                </div>

                {/* Fechas */}
                <div className="hidden lg:block text-xs text-gray-400 w-32 text-center shrink-0">
                  {formatDate(item.fecha_inicio)} → {formatDate(item.fecha_fin)}
                </div>

                {/* Icons */}
                <div className="flex items-center gap-1.5 w-12 shrink-0">
                  {withBanner && (
                    <span title="Banner activo" className="w-5 h-5 bg-blue-100 text-blue-600 rounded-full flex items-center justify-center">
                      <Image size={10} />
                    </span>
                  )}
                  {withWA && (
                    <span title="WhatsApp" className="w-5 h-5 bg-emerald-100 text-emerald-600 rounded-full flex items-center justify-center">
                      <MessageSquare size={10} />
                    </span>
                  )}
                </div>

                {/* Status */}
                <div className="w-28 shrink-0 flex justify-end">
                  {rowIsDiscrepancy ? (
                    <span className="badge-discrepancy">
                      <span className="w-1.5 h-1.5 rounded-full bg-red-500 animate-pulse" />
                      Discrepancia
                    </span>
                  ) : (
                    <span className={config.className}>
                      <span className={`w-1.5 h-1.5 rounded-full ${config.dot}`} />
                      {config.label}
                    </span>
                  )}
                </div>

                {/* Per-row scrap button */}
                <button
                  onClick={() => beginScrapSingle(item)}
                  disabled={scraping || singleScraping !== null}
                  className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 disabled:opacity-50 transition-colors shrink-0"
                  title="Verificar este SKU en el sitio web"
                >
                  <RefreshCw
                    size={10}
                    className={singleScraping === (item.sku || item.id) ? 'animate-spin' : ''}
                  />
                  Sync Web
                </button>
              </div>
            )
          })}

          {filtered.length === 0 && (
            <div className="text-center py-10 text-gray-400">
              <Search size={28} className="mx-auto mb-2 opacity-30" />
              <p className="text-sm">No se encontraron resultados</p>
            </div>
          )}
        </div>

        <p className="text-xs text-gray-400 mt-3 pt-3 border-t border-gray-100">
          Mostrando {Math.min(filtered.length, 50)} de {filtered.length} registros
        </p>
      </div>
    </div>
  )
}
