import { useEffect, useState } from 'react'
import { X, RefreshCw, Trash2, AlertTriangle, CheckCircle2, Info, XCircle } from 'lucide-react'
import { fetchScrapeLog, clearScrapeLog } from '../utils/scraper'

// ---------------------------------------------------------------------------
// ScrapeLogPanel — drawer lateral que muestra el log en vivo del backend.
//
// Polls /api/scrap/log cada 2s mientras está abierto. Cada entrada trae:
//   { ts, level, event, sku?, url?, verdict?, severity?, reasons?, message? }
//
// No intenta ser persistente ni colaborativo: es un "tail -f" para el usuario
// mientras corre el scrap.
// ---------------------------------------------------------------------------

const LEVEL_STYLES = {
  ok:    { bg: 'bg-emerald-50',  border: 'border-emerald-200', text: 'text-emerald-700', Icon: CheckCircle2 },
  info:  { bg: 'bg-slate-50',    border: 'border-slate-200',   text: 'text-slate-600',   Icon: Info },
  warn:  { bg: 'bg-amber-50',    border: 'border-amber-200',   text: 'text-amber-700',   Icon: AlertTriangle },
  error: { bg: 'bg-red-50',      border: 'border-red-200',     text: 'text-red-700',     Icon: XCircle },
}

const VERDICT_LABEL = {
  'active':           'Promo activa',
  'pct-mismatch':     '% no coincide',
  'discount-mismatch':'% no coincide',
  'tier-not-found':   'Sin tier de volumen',
  'tier-mismatch':    'Tier no cuadra',
  'missing':          'Sin promo visible',
  'out-of-stock':     'Agotado',
  'no-url':           'Sin URL',
  'guess-url':        'URL adivinada',
  'page-error':       'Error de página',
  'unknown':          'Sin datos',
}

// Etiqueta legible para cada evento del flujo de carrito (Tier Price, Pack,
// Obsequios). Sirve para que el usuario distinga los pasos del proceso en
// el drawer de log.
const EVENT_LABEL = {
  'cart-flow-start':   'Carrito · inicio',
  'cart-prescription': 'Carrito · receta',
  'cart-qty':          'Carrito · cantidad',
  'cart-add-button':   'Carrito · botón',
  'cart-added':        'Carrito · agregado',
  'cart-navigated':    'Carrito · navegación',
  'cart-summary':      'Carrito · detalle del pedido',
  'cart-flow-end':     'Carrito · fin',
}

const fmtMoney = (n) =>
  Number.isFinite(n) ? `$${Math.round(n).toLocaleString('es-CO')}` : '—'

const fmtTs = (iso) => {
  try {
    const d = new Date(iso)
    return d.toLocaleTimeString('es-CO', { hour12: false }) + '.' + String(d.getMilliseconds()).padStart(3, '0')
  } catch { return iso }
}

export default function ScrapeLogPanel({ onClose }) {
  const [entries, setEntries] = useState([])
  const [filter, setFilter]   = useState('all')  // all | warn | error | ok
  const [auto, setAuto]       = useState(true)
  const [loading, setLoading] = useState(false)

  const load = async () => {
    setLoading(true)
    try {
      const j = await fetchScrapeLog()
      setEntries(Array.isArray(j.entries) ? j.entries : [])
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => {
    load()
    if (!auto) return
    const id = setInterval(load, 2000)
    return () => clearInterval(id)
  }, [auto])

  const filtered = entries.filter((e) => {
    if (filter === 'all') return true
    return e.level === filter
  })

  const handleClear = async () => {
    if (!confirm('¿Borrar el log del backend?')) return
    await clearScrapeLog()
    await load()
  }

  return (
    <div className="fixed inset-0 bg-black/40 z-40 flex justify-end" onClick={onClose}>
      <div
        className="w-[580px] max-w-full h-full bg-white shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          <div>
            <h3 className="font-headline font-bold text-gray-800">Log del Scrap</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Actividad del backend: qué URL se revisó, el resultado y la razón.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg"
          >
            <X size={16} />
          </button>
        </div>

        {/* Toolbar */}
        <div className="flex items-center gap-2 px-5 py-2 border-b border-gray-100 text-xs">
          <div className="flex gap-1">
            {[
              { k: 'all',   label: 'Todo' },
              { k: 'ok',    label: 'OK' },
              { k: 'warn',  label: 'Alerta' },
              { k: 'error', label: 'Error' },
              { k: 'info',  label: 'Info' },
            ].map((f) => (
              <button
                key={f.k}
                onClick={() => setFilter(f.k)}
                className={`px-2.5 py-1 rounded-md font-medium ${
                  filter === f.k
                    ? 'bg-slate-900 text-white'
                    : 'bg-gray-100 text-gray-600 hover:bg-gray-200'
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="ml-auto flex items-center gap-2">
            <label className="flex items-center gap-1 text-gray-500 cursor-pointer">
              <input
                type="checkbox"
                checked={auto}
                onChange={(e) => setAuto(e.target.checked)}
              />
              <span>Auto-refresh</span>
            </label>
            <button
              onClick={load}
              className="p-1 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded"
              title="Refrescar"
            >
              <RefreshCw size={13} className={loading ? 'animate-spin' : ''} />
            </button>
            <button
              onClick={handleClear}
              className="p-1 text-gray-400 hover:text-red-600 hover:bg-red-50 rounded"
              title="Limpiar log"
            >
              <Trash2 size={13} />
            </button>
          </div>
        </div>

        {/* Entries */}
        <div className="flex-1 overflow-y-auto p-3 space-y-1.5 bg-slate-50">
          {filtered.length === 0 ? (
            <p className="text-xs text-gray-400 text-center py-10">
              {entries.length === 0
                ? 'El log aún está vacío. Inicia un scrap para ver lo que pasa.'
                : 'Ningún evento coincide con el filtro actual.'}
            </p>
          ) : (
            [...filtered].reverse().map((e, i) => {
              const style = LEVEL_STYLES[e.level] || LEVEL_STYLES.info
              const Icon = style.Icon
              return (
                <div
                  key={i}
                  className={`rounded-md border px-2.5 py-1.5 text-xs ${style.bg} ${style.border} ${style.text}`}
                >
                  <div className="flex items-center gap-2">
                    <Icon size={12} className="shrink-0" />
                    <span className="font-bold uppercase tracking-wider text-[10px] opacity-80">
                      {EVENT_LABEL[e.event] || e.event}
                    </span>
                    {e.verdict && (
                      <span className="text-[10px] font-semibold bg-white/70 px-1.5 py-0.5 rounded">
                        {VERDICT_LABEL[e.verdict] || e.verdict}
                      </span>
                    )}
                    <span className="ml-auto text-[10px] opacity-60 font-mono">{fmtTs(e.ts)}</span>
                  </div>

                  {/* Detalle del pedido — resumen del carrito */}
                  {e.event === 'cart-summary' &&
                    (e.subtotal != null || e.discount != null || e.tax != null || e.total != null) && (
                    <div className="mt-1 grid grid-cols-4 gap-1 text-[10px] font-mono bg-white/60 rounded p-1.5">
                      <div>
                        <div className="opacity-60">Subtotal</div>
                        <div className="font-semibold">{fmtMoney(e.subtotal)}</div>
                      </div>
                      <div>
                        <div className="opacity-60">Descuento</div>
                        <div className="font-semibold">{fmtMoney(e.discount)}</div>
                      </div>
                      <div>
                        <div className="opacity-60">Impuesto</div>
                        <div className="font-semibold">{fmtMoney(e.tax)}</div>
                      </div>
                      <div>
                        <div className="opacity-60">Total</div>
                        <div className="font-semibold">{fmtMoney(e.total)}</div>
                      </div>
                    </div>
                  )}

                  {/* Si el resumen NO se pudo parsear, mostramos el dump
                      crudo del bloque del DOM para depurar selectores. */}
                  {e.event === 'cart-summary' &&
                    e.subtotal == null && e.total == null &&
                    (e.debugSummaryText || (Array.isArray(e.rawLines) && e.rawLines.length > 0)) && (
                    <div className="mt-1 bg-white/70 rounded p-1.5">
                      <div className="text-[10px] font-bold opacity-70 mb-0.5">
                        DOM crudo del resumen (debug)
                      </div>
                      {e.pageTitle && (
                        <div className="text-[10px] opacity-60 mb-0.5">
                          {e.pageTitle}
                        </div>
                      )}
                      {Array.isArray(e.rawLines) && e.rawLines.length > 0 ? (
                        <ul className="text-[10px] font-mono opacity-90 space-y-0.5 max-h-32 overflow-y-auto">
                          {e.rawLines.slice(0, 10).map((l, li) => <li key={li}>{l}</li>)}
                        </ul>
                      ) : (
                        <pre className="text-[10px] font-mono whitespace-pre-wrap break-words opacity-90 max-h-32 overflow-y-auto">
                          {e.debugSummaryText}
                        </pre>
                      )}
                    </div>
                  )}

                  {/* Primera línea de datos relevantes */}
                  {(e.sku || e.nombre || e.url) && (
                    <div className="mt-1 space-y-0.5 opacity-90">
                      {(e.sku || e.nombre) && (
                        <div>
                          <span className="font-semibold">{e.sku || '—'}</span>
                          {e.nombre && <span className="opacity-70"> · {e.nombre}</span>}
                        </div>
                      )}
                      {e.url && (
                        <a
                          href={e.url}
                          target="_blank"
                          rel="noreferrer"
                          className="underline break-all text-[10px] opacity-70 hover:opacity-100"
                        >
                          {e.url}
                        </a>
                      )}
                    </div>
                  )}

                  {/* Razones / mensajes */}
                  {Array.isArray(e.reasons) && e.reasons.length > 0 && (
                    <ul className="list-disc ml-4 mt-1 opacity-90">
                      {e.reasons.slice(0, 2).map((r, ri) => <li key={ri}>{r}</li>)}
                    </ul>
                  )}
                  {e.message && !e.reasons?.length && (
                    <p className="mt-1 opacity-90 font-mono text-[11px]">{e.message}</p>
                  )}

                  {/* Metadata numérica chica */}
                  {(e.httpStatus || e.elapsedMs != null || e.done) && (
                    <div className="mt-1 flex gap-2 text-[10px] opacity-60">
                      {e.httpStatus ? <span>HTTP {e.httpStatus}</span> : null}
                      {e.elapsedMs != null ? <span>{e.elapsedMs}ms</span> : null}
                      {e.done && e.total ? <span>{e.done}/{e.total}</span> : null}
                    </div>
                  )}
                </div>
              )
            })
          )}
        </div>

        <div className="border-t border-gray-100 px-5 py-2 text-[11px] text-gray-400">
          {entries.length} eventos en memoria (máx 1000)
        </div>
      </div>
    </div>
  )
}
