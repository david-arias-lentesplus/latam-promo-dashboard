import { useEffect, useMemo, useState } from 'react'
import {
  Search, Filter, AlertTriangle, CheckCircle, Clock, Image,
  MessageSquare, Radar, Loader2, X, Link2, Wifi, WifiOff, FileText, Trash2,
  ExternalLink,
} from 'lucide-react'
import { getPromoStatus, getStatusConfig, formatDate } from '../utils/dateUtils'
import { getActiveCount, hasBannerCopy, hasWhatsApp, filterData } from '../utils/filterUtils'
import {
  runScrape, summarize, isDiscrepancy, getBackendHealth,
} from '../utils/scraper'
import UrlMappingsPanel from './UrlMappingsPanel'
import ProductImage from './ProductImage'
import TrackingFiltersDrawer from './TrackingFiltersDrawer'
import ScrapeLogPanel from './ScrapeLogPanel'
import { PAIS_NOMBRES } from '../data/mockData'
import {
  useScrapeStore, setScrapeState, clearScrapeState,
} from '../hooks/useScrapeStore'

const PAIS_FLAGS = { CL: '🇨🇱', MX: '🇲🇽', CO: '🇨🇴', AR: '🇦🇷', BR: '🇧🇷' }

const DEFAULT_FILTERS = {
  fabricante:    'Todos',
  tipo_producto: 'Todos',
  tipo_campana:  'Todos',
  sku:           '',
  soloActivos:   false,
}

export default function TrackingTable({ data, selectedPais }) {
  const [search, setSearch] = useState('')
  const [filterStatus, setFilterStatus] = useState('Todos')

  // --- Scraping state ------------------------------------------------------
  const [scraping, setScraping] = useState(false)
  const [scrapeProgress, setScrapeProgress] = useState(0)
  const [scrapeTotal, setScrapeTotal] = useState(0)
  const [showUrlPanel, setShowUrlPanel] = useState(false)
  const [showFilters, setShowFilters]   = useState(false)
  const [showLog, setShowLog]           = useState(false)
  const [backend, setBackend] = useState({ ok: false, mode: null })

  // Filtros avanzados (persisten en localStorage a través del store).
  const [filters, setFilters] = useState(DEFAULT_FILTERS)

  // Resultados del scrape — globales, compartidos con Dashboard y persistidos.
  const store = useScrapeStore()
  const scrapeResults = store.verdicts.length > 0
    ? { verdicts: store.verdicts, ...summarize(store.verdicts), mode: store.summary?.mode || (backend?.ok ? 'remote' : 'mock') }
    : null

  // Detectamos si el backend está vivo para decidir mock vs remote.
  useEffect(() => {
    let mounted = true
    getBackendHealth().then((h) => { if (mounted) setBackend(h) })
    const id = setInterval(() => {
      getBackendHealth().then((h) => { if (mounted) setBackend(h) })
    }, 30000)
    return () => { mounted = false; clearInterval(id) }
  }, [])

  // Filtrado: país + búsqueda + estado + filtros avanzados.
  const filtered = useMemo(() => {
    const base = filterData(data, {
      pais:          selectedPais,
      fabricante:    filters.fabricante,
      tipo_producto: filters.tipo_producto,
      tipo_campana:  filters.tipo_campana,
      sku:           filters.sku,
      soloActivos:   filters.soloActivos,
    })
    return base.filter(item => {
      const matchSearch = !search || [item.nombre_producto, item.fabricante, item.pais, item.nombre_campana]
        .some(v => v?.toLowerCase().includes(search.toLowerCase()))
      const status = getPromoStatus(item.fecha_inicio, item.fecha_fin)
      const matchStatus =
        filterStatus === 'Todos' || status === filterStatus ||
        (filterStatus === 'activo' && status === 'expira-pronto')
      return matchSearch && matchStatus
    })
  }, [data, selectedPais, filters, search, filterStatus])

  const activeCount = getActiveCount(data.filter(d => !selectedPais || selectedPais === 'Todos' || d.pais === selectedPais))
  const discrepancias = scrapeResults?.discrepancias ?? 0
  const syncSuccess = scrapeResults
    ? Math.round(((scrapeResults.total - scrapeResults.discrepancias) / Math.max(1, scrapeResults.total)) * 1000) / 10
    : (data.length > 0 ? 99.2 : 0)

  // Count de filtros activos (para badge en el botón Filters).
  const activeFilterCount =
    (filters.fabricante    !== 'Todos' ? 1 : 0) +
    (filters.tipo_producto !== 'Todos' ? 1 : 0) +
    (filters.tipo_campana  !== 'Todos' ? 1 : 0) +
    ((filters.sku || '').trim() !== ''  ? 1 : 0) +
    (filters.soloActivos              ? 1 : 0)

  // Llama al scraper. Si el backend Playwright está arriba, usa 'remote'
  // (Chromium real contra lentesplus.com); de lo contrario cae a mock.
  const beginScrap = async () => {
    // El usuario quiere procesar justamente lo que ve; si no hay filtros
    // aplicados, procesamos todo el dataset visible.
    const sample = filtered.length > 0 ? filtered : data
    const subset = sample.slice(0, 120) // cap para UI responsiva

    setScraping(true)
    setScrapeProgress(0)
    setScrapeTotal(subset.length)

    const mode = backend?.ok ? 'remote' : 'mock'
    const verdicts = await runScrape(subset, {
      mode,
      onProgress: (done, total) => {
        setScrapeProgress(total > 0 ? Math.round((done / total) * 100) : 0)
      },
    })
    const summary = summarize(verdicts)
    // Persistimos en el store global (lo usa Dashboard y se sobrevive al
    // cambio de pestaña).
    setScrapeState({
      verdicts,
      ranAt:   Date.now(),
      summary: { ...summary, mode },
    })
    setScraping(false)
  }

  const cancelScrape = () => {
    // Can't truly abort the fake timers mid-loop — just clear UI state.
    setScraping(false)
    setScrapeProgress(0)
  }

  const handleClearResults = () => {
    if (!confirm('¿Limpiar los resultados del scrap en memoria?')) return
    clearScrapeState()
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
            <button
              onClick={() => setShowLog(true)}
              className="flex items-center gap-2 px-4 py-2 text-sm font-medium text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 transition-colors"
              title="Ver el log en vivo del scrap"
            >
              <FileText size={14} />
              Log del scrap
            </button>
            <button
              onClick={() => setShowFilters(true)}
              className="relative flex items-center gap-2 px-4 py-2 text-sm font-medium text-gray-600 bg-white border border-gray-200 rounded-xl hover:bg-gray-50 transition-colors"
            >
              <Filter size={14} />
              Filters
              {activeFilterCount > 0 && (
                <span className="absolute -top-1 -right-1 bg-slate-900 text-white text-[10px] font-bold rounded-full w-4 h-4 flex items-center justify-center">
                  {activeFilterCount}
                </span>
              )}
            </button>
            <button
              onClick={scraping ? cancelScrape : beginScrap}
              disabled={data.length === 0}
              className="flex items-center gap-2 px-4 py-2 text-sm font-semibold text-white rounded-xl transition-colors disabled:opacity-50 disabled:cursor-not-allowed"
              style={{ background: scraping ? '#D32F2F' : '#0A192F' }}
              title={
                scraping
                  ? 'Cancelar el scrap en curso'
                  : `Analiza las ${Math.min(120, filtered.length)} filas filtradas y verifica que las promos estén vigentes`
              }
            >
              {scraping ? <><X size={14} />Cancelar Scrap</> : <><Radar size={14} />Begin Scrap</>}
            </button>
          </div>
        </div>
      </div>

      {showUrlPanel && (
        <UrlMappingsPanel onClose={() => setShowUrlPanel(false)} rows={data} />
      )}
      {showFilters && (
        <TrackingFiltersDrawer
          data={data}
          filters={filters}
          setFilters={setFilters}
          onClose={() => setShowFilters(false)}
        />
      )}
      {showLog && <ScrapeLogPanel onClose={() => setShowLog(false)} />}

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
                  ? `Analizando sitios... ${scrapeProgress}% (${Math.round((scrapeProgress / 100) * scrapeTotal)}/${scrapeTotal})`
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
            {scrapeResults && !scraping && (
              <button
                onClick={handleClearResults}
                className="flex items-center gap-1 text-xs font-semibold text-gray-500 hover:text-red-600 px-2 py-1 rounded"
                title="Limpia los resultados guardados del último scrap"
              >
                <Trash2 size={11} />
                Limpiar
              </button>
            )}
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
          <div>
            <h3 className="font-headline font-bold text-gray-800">Detailed Reconciliation</h3>
            <div className="flex items-center gap-3 mt-1 text-[11px] text-gray-500">
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-sm bg-indigo-500" />
                Descuento Marca
              </span>
              <span className="flex items-center gap-1">
                <span className="w-2 h-2 rounded-sm bg-amber-500" />
                Descuento Propio
              </span>
              <span className="text-gray-400">· suman el % total mostrado a la derecha</span>
            </div>
          </div>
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
            const scrapeHit = scrapeResults?.verdicts?.find(
              r => r.id === item.id || (r.sku && r.sku === item.sku)
            )
            const isOk = scrapeHit && scrapeHit.severity === 'ok'
            const rowIsDiscrepancy = scrapeHit ? isDiscrepancy(scrapeHit) : false
            const withBanner = hasBannerCopy(item.promocion_marca)
            const withWA = hasWhatsApp(item.promocion_marca)
            const discount = item.total_descuento_colP

            // Color de fondo de la fila según veredicto:
            //   ok   → verde claro
            //   error/warn discrepante → rojo claro animado
            //   sin veredicto → gris neutro
            const rowClass = isOk
              ? 'border-emerald-200 bg-emerald-50 hover:bg-emerald-100'
              : rowIsDiscrepancy
                ? 'animate-pulse-red border-red-300 bg-red-50'
                : 'bg-gray-50 border-gray-100 hover:bg-gray-100'

            return (
              <div
                key={item.id}
                className={`rounded-xl border transition-all ${rowClass}`}
              >
              <div className="flex items-center gap-4 px-4 py-3">
                {/* Imagen */}
                <ProductImage
                  src={item.url_image}
                  alt={item.nombre_producto}
                  size="sm"
                  rounded="lg"
                />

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
                <div className="w-48 shrink-0 min-w-0">
                  <p className="text-sm font-semibold text-gray-800 truncate">{item.nombre_producto}</p>
                  <p className="text-xs text-gray-400 truncate">{item.nombre_campana}</p>
                </div>

                {/* Promoción Marca (copy) */}
                <div className="flex-1 min-w-0">
                  {item.promocion_marca ? (
                    <p
                      className="text-xs text-gray-700 leading-snug line-clamp-2"
                      title={item.promocion_marca}
                    >
                      {item.promocion_marca}
                    </p>
                  ) : (
                    <p className="text-xs text-gray-300 italic">Sin copy de marca</p>
                  )}
                </div>

                {/* Descuento total (con desglose visual) */}
                <div className="w-24 shrink-0 text-center">
                  {discount > 0 ? (
                    <>
                      <span
                        className="text-xs font-bold px-2 py-0.5 rounded-full text-white inline-block"
                        style={{
                          background:
                            discount >= 30 ? '#D32F2F' :
                            discount >= 15 ? '#0A192F' : '#64748b',
                        }}
                        title={`Total: ${discount}% = Marca ${item.descuento_marca || 0}% + Propio ${item.descuento_propio || 0}%`}
                      >
                        {discount}%
                      </span>
                      {(item.descuento_marca > 0 || item.descuento_propio > 0) && (
                        <div className="flex h-1 mt-1 rounded-full overflow-hidden bg-gray-100">
                          {item.descuento_marca > 0 && (
                            <div
                              className="bg-indigo-500"
                              style={{ width: `${(item.descuento_marca / discount) * 100}%` }}
                              title={`Marca ${item.descuento_marca}%`}
                            />
                          )}
                          {item.descuento_propio > 0 && (
                            <div
                              className="bg-amber-500"
                              style={{ width: `${(item.descuento_propio / discount) * 100}%` }}
                              title={`Propio ${item.descuento_propio}%`}
                            />
                          )}
                        </div>
                      )}
                    </>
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
                  {isOk ? (
                    <span className="flex items-center gap-1.5 px-2.5 py-1 text-xs font-semibold rounded-full bg-emerald-100 text-emerald-700">
                      <CheckCircle size={10} />
                      Promo OK
                    </span>
                  ) : rowIsDiscrepancy ? (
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

                {/* Link a la ficha del producto en lentesplus.com */}
                {item.url ? (
                  <a
                    href={item.url}
                    target="_blank"
                    rel="noopener noreferrer"
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-gray-600 bg-white border border-gray-200 rounded-lg hover:bg-gray-50 hover:text-slate-900 hover:border-slate-300 transition-colors shrink-0"
                    title={`Abrir ficha en lentesplus.com: ${item.url}`}
                  >
                    <ExternalLink size={10} />
                    Ver en web
                  </a>
                ) : (
                  <span
                    className="flex items-center gap-1.5 px-3 py-1.5 text-xs font-semibold text-gray-300 bg-gray-50 border border-gray-100 rounded-lg cursor-not-allowed shrink-0"
                    title="No hay URL mapeada para este SKU"
                  >
                    <ExternalLink size={10} />
                    Sin URL
                  </span>
                )}
              </div>
              {/* Detalles del scrap (si hay resultado) */}
              {scrapeHit && <ScrapeDetails hit={scrapeHit} />}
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
          {activeFilterCount > 0 && (
            <span className="ml-2 text-slate-700 font-medium">· {activeFilterCount} filtro{activeFilterCount > 1 ? 's' : ''} activo{activeFilterCount > 1 ? 's' : ''}</span>
          )}
        </p>
      </div>
    </div>
  )
}

// ───────────────────────────────────────────────────────────────────────────
// ScrapeDetails — bloque compacto debajo de la fila cuando hay veredicto.
// Muestra el tipo de promo inferido, lo esperado vs observado en la PDP y
// las razones que devolvió el clasificador del backend.
// ───────────────────────────────────────────────────────────────────────────
function ScrapeDetails({ hit }) {
  const rule = hit.expectedRule || {}
  const obs  = hit.observed || hit.found || {}
  const v    = hit.verdict

  const severityColor =
    hit.severity === 'error' ? 'border-red-200 bg-red-50 text-red-700' :
    hit.severity === 'warn'  ? 'border-amber-200 bg-amber-50 text-amber-700' :
                                'border-emerald-200 bg-emerald-50 text-emerald-700'

  const verdictLabel = {
    'active':           'Promoción activa',
    'pct-mismatch':     '% no coincide',
    'discount-mismatch': '% no coincide',
    'tier-not-found':   'Falta opción de volumen',
    'tier-mismatch':    'Precio de volumen no cuadra',
    'missing':          'Promo no encontrada',
    'out-of-stock':     'Producto agotado',
    'no-url':           'Sin URL mapeada',
    'guess-url':        'URL adivinada',
    'page-error':       'Error de página',
    'unknown':          'Sin datos suficientes',
  }[v] || v

  const fmtMoney = (n) =>
    Number.isFinite(n) ? `$${Math.round(n).toLocaleString('es-CO')}` : '—'

  // ¿Este veredicto viene del flujo de carrito? Lo detectamos por el tag
  // tipoPromo del CSV o por la presencia del objeto cart en observed.
  const CART_TAGS = new Set(['tier-price', 'obsequios', 'pack'])
  const isCartFlow = CART_TAGS.has(rule.tipoPromo) || !!obs.cart
  const cart = obs.cart || null
  const cartTagLabel = {
    'tier-price': 'Tier Price',
    'obsequios':  'Obsequios',
    'pack':       'Pack',
  }[rule.tipoPromo] || null

  return (
    <div className={`mx-4 mb-3 rounded-lg border px-3 py-2 text-xs ${severityColor}`}>
      <div className="flex items-center gap-2 mb-1 flex-wrap">
        <span className="font-bold uppercase tracking-wider">{verdictLabel}</span>
        {isCartFlow && cartTagLabel && (
          <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/70">
            Carrito · {cartTagLabel}{rule.qtyMax ? ` · ${rule.qtyMax} cajas` : ''}
          </span>
        )}
        {!isCartFlow && rule.tipo && rule.tipo !== 'unknown' && (
          <span className="text-[10px] font-semibold uppercase tracking-wider px-1.5 py-0.5 rounded bg-white/70">
            {rule.tipo === 'volumen'
              ? `Volumen · lleve ${rule.volumen?.buy} pague ${rule.volumen?.pay}`
              : `Unitario · ${rule.descuentoPct ?? '—'}%`}
          </span>
        )}
        {hit.httpStatus && (
          <span className="text-[10px] opacity-60">HTTP {hit.httpStatus}</span>
        )}
      </div>

      {/* Resumen del CARRITO — sólo para Tier Price / Obsequios / Pack */}
      {isCartFlow && cart && cart.summary ? (
        <>
          <div className="grid grid-cols-4 gap-2 mb-1 bg-white/60 rounded p-2">
            <div>
              <p className="opacity-60 text-[10px] uppercase tracking-wider">Subtotal</p>
              <p className="font-semibold">{fmtMoney(cart.summary.subtotal)}</p>
              {Number.isFinite(obs.expectedSubtotal) && (
                <p className="text-[10px] opacity-70">esp. {fmtMoney(obs.expectedSubtotal)}</p>
              )}
            </div>
            <div>
              <p className="opacity-60 text-[10px] uppercase tracking-wider">Descuento</p>
              <p className="font-semibold">{fmtMoney(cart.summary.discount)}</p>
              {Number.isFinite(obs.expectedDiscount) && (
                <p className="text-[10px] opacity-70">esp. {fmtMoney(obs.expectedDiscount)}</p>
              )}
            </div>
            <div>
              <p className="opacity-60 text-[10px] uppercase tracking-wider">Impuesto</p>
              <p className="font-semibold">{fmtMoney(cart.summary.tax)}</p>
            </div>
            <div>
              <p className="opacity-60 text-[10px] uppercase tracking-wider">Total</p>
              <p className="font-bold">{fmtMoney(cart.summary.total)}</p>
              {Number.isFinite(obs.basePerBox) && Number.isFinite(rule.qtyMax) && (
                <p className="text-[10px] opacity-70">
                  {rule.qtyMax} × {fmtMoney(obs.basePerBox)}
                </p>
              )}
            </div>
          </div>
          {/* Diagnóstico del flujo: qty / add-to-cart / prescripción */}
          <div className="flex items-center gap-3 text-[10px] opacity-80 mb-1">
            {cart.quantity && (
              <span>
                Qty {cart.quantity.ok ? '✓' : '✗'} ({cart.quantity.qty ?? '—'}
                {cart.quantity.clicks != null ? ` · ${cart.quantity.clicks} clicks` : ''})
              </span>
            )}
            <span>Add-to-cart {cart.addedToCart ? '✓' : '✗'}</span>
            {Array.isArray(cart.prescriptionFill) && cart.prescriptionFill.length > 0 && (
              <span>
                Receta {cart.prescriptionFill.filter(f => f.ok).length}/
                {cart.prescriptionFill.filter(f => !f.skipped).length}
              </span>
            )}
          </div>
        </>
      ) : isCartFlow ? (
        // Carrito esperado pero el scraper no llegó al resumen.
        <p className="mb-1 opacity-90">
          Flujo de carrito activado, pero el resumen aún no se leyó.
        </p>
      ) : (
        // Flujo clásico (unitario / volumen) — comparación compacta.
        <div className="grid grid-cols-2 gap-3 mb-1">
          <div>
            <span className="font-semibold">Esperado:</span>{' '}
            {rule.tipo === 'volumen'
              ? `${rule.volumen?.buy} cajas al precio de ${rule.volumen?.pay}`
              : rule.descuentoPct != null
                ? `${rule.descuentoPct}% de descuento`
                : '—'}
          </div>
          <div>
            <span className="font-semibold">Observado:</span>{' '}
            {rule.tipo === 'volumen' && obs.matchedTier
              ? `${obs.matchedTier.qty} cajas = ${fmtMoney(obs.observedTotal ?? obs.matchedTier.total)}`
                  + (obs.expectedTotal ? ` (esperado ${fmtMoney(obs.expectedTotal)})` : '')
              : obs.priceNow && obs.priceMarked
                ? `${fmtMoney(obs.priceMarked)} → ${fmtMoney(obs.priceNow)}`
                  + (obs.observedPct != null ? ` (${obs.observedPct}%)` : '')
                : obs.priceNow
                  ? fmtMoney(obs.priceNow)
                  : '—'}
          </div>
        </div>
      )}

      {/* Razones del clasificador */}
      {Array.isArray(hit.reasons) && hit.reasons.length > 0 && (
        <ul className="list-disc ml-4 space-y-0.5 opacity-90">
          {hit.reasons.slice(0, 3).map((r, i) => <li key={i}>{r}</li>)}
        </ul>
      )}
    </div>
  )
}
