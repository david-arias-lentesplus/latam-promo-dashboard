import { useEffect, useMemo, useState } from 'react'
import {
  X, Play, Loader2, AlertTriangle, CheckCircle2, XCircle, Info,
  ChevronRight, Camera, Link as LinkIcon, ShoppingCart, ZoomIn,
} from 'lucide-react'
import { scrapDebugRow } from '../utils/scraper'

// ---------------------------------------------------------------------------
// ScrapeDebugPanel — diagnóstico paso-a-paso de UN solo SKU.
//
// Concebido para depurar el flujo de carrito (Tier Price): cada paso del
// scraper (carga PDP → llenar receta → subir qty → click agregar → navegar al
// carrito → leer resumen) genera eventos y, en los puntos clave, screenshots.
//
// Lo que muestra:
//   1) Resumen del intento (SKU, URL, duración, veredicto)
//   2) Línea de tiempo de eventos ordenados cronológicamente
//   3) Screenshots inline, con el `01b-before-add-cart` y `03-cart-loaded`
//      resaltados como "pasos críticos"
//   4) Datos capturados en cada paso (qty, selects de receta, resumen carrito)
// ---------------------------------------------------------------------------

const STAGE_LABELS = {
  'cart-flow-start':            '1. Flujo de carrito iniciado',
  'cart-prescription-field':    '2a. Campo de receta',
  'cart-prescription':          '2b. Resumen de receta',
  'cart-prescription-retry':    '2c. Re-intento de receta (faltaban valores)',
  'cart-prescription-elegir-sweep': '2c·ii. Barrido de botones "Elegir" (primer td)',
  'cart-modals-dismissed':      '0a. Modales bloqueantes cerrados (cookies / geo / país)',
  'cart-prescription-invalid':  '2d. Receta inválida — abortando',
  'cart-qty':                   '3. Ajuste de cantidad',
  'cart-pre-add-state':         '4. Estado de la ficha (antes del click)',
  'cart-add-button':            '5. Detección del botón Agregar al carrito',
  'cart-add-doublecheck':       '5·0. Double-check de receta + botón habilitado (pre-click)',
  'cart-add-readiness':         '5a. Verificación de click (botón habilitado + sin overlay)',
  'cart-add-click-attempt':     '5b. Intento de click (estrategia)',
  'cart-mutation':              '6. Mutación GraphQL (addProductsToCart)',
  'cart-graphql-mutation':      '6·diag. Respuesta GraphQL (passive log)',
  'cart-unfreeze':              '5·pre. Descongelar página antes del click',
  'cart-added':                 '7. Click Agregar al carrito (confirmado)',
  'cart-navigated':             '8. Navegación al carrito',
  'cart-nav-change':            '↪ Cambio de navegación (frame / load / nueva pestaña)',
  'cart-reloads-blocked':       '🧊 Reloads bloqueados por el freeze',
  'cart-snapshot':              'Screenshot',
  'cart-video':                 'Video del flujo (grabación completa)',
  'cart-summary':               '9. Lectura del resumen del pedido',
  'cart-flow-end':              '10. Fin del flujo de carrito',
  'cart-retry':                 '↻ Reintentando flujo de carrito',
  'cart-retry-exhausted':       '✗ Intentos agotados (2/2)',
  'no-url':                     'Sin URL mapeada',
}

// Los dos momentos que el usuario pidió capturar siempre.
const CRITICAL_SNAPSHOTS = new Set(['01b-before-add-cart', '03-cart-loaded'])

const fmtMoney = (n) =>
  Number.isFinite(n) ? `$${Math.round(n).toLocaleString('es-CO')}` : '—'

const fmtMs = (ms) =>
  Number.isFinite(ms) ? `${(ms / 1000).toFixed(1)}s` : '—'

// Elige ícono y color según el payload del evento.
const eventVibe = (ev) => {
  const p = ev.payload || {}
  if (ev.stage === 'cart-flow-start' || ev.stage === 'cart-snapshot') return { Icon: Info, color: 'text-slate-500' }
  if (ev.stage === 'cart-retry') return { Icon: AlertTriangle, color: 'text-amber-600' }
  if (ev.stage === 'cart-retry-exhausted' || ev.stage === 'cart-prescription-invalid') {
    return { Icon: XCircle, color: 'text-red-600' }
  }
  if (ev.stage === 'cart-prescription-retry') return { Icon: AlertTriangle, color: 'text-amber-600' }
  if (ev.stage === 'cart-add-readiness') {
    const ready = p.ready === true || (p.disabled === false && p.covered === false && p.visible !== false)
    return ready
      ? { Icon: CheckCircle2, color: 'text-emerald-600' }
      : { Icon: AlertTriangle, color: 'text-amber-600' }
  }
  if (ev.stage === 'cart-add-doublecheck') {
    return p.ready
      ? { Icon: CheckCircle2, color: 'text-emerald-600' }
      : { Icon: AlertTriangle, color: 'text-amber-600' }
  }
  if (ev.stage === 'cart-add-click-attempt') {
    if (p.confirmed === true || p.ok === true) return { Icon: CheckCircle2, color: 'text-emerald-600' }
    if (p.confirmed === false || p.ok === false) return { Icon: AlertTriangle, color: 'text-amber-600' }
    return { Icon: ChevronRight, color: 'text-slate-400' }
  }
  if (ev.stage === 'cart-summary') {
    const has = p.subtotal != null || p.total != null
    return has
      ? { Icon: CheckCircle2, color: 'text-emerald-600' }
      : { Icon: AlertTriangle, color: 'text-red-600' }
  }
  if (ev.stage === 'cart-flow-end') {
    return p.ok
      ? { Icon: CheckCircle2, color: 'text-emerald-600' }
      : { Icon: XCircle, color: 'text-red-600' }
  }
  if (p.ok === false || p.error) return { Icon: XCircle, color: 'text-red-600' }
  if (p.ok === true || p.found === true || p.status === 200) return { Icon: CheckCircle2, color: 'text-emerald-600' }
  return { Icon: ChevronRight, color: 'text-slate-400' }
}

// Renderiza el payload como "chips" — resalta los campos más relevantes.
function PayloadChips({ payload, stage }) {
  if (!payload) return null
  const kept = {}
  // En `cart-nav-change` la URL ES el dato importante (a dónde saltó la
  // navegación) — por eso NO la saltamos para ese stage.
  const skip = new Set(['sku', 'nombre_producto', 'message', 'description', 'takenAt', 'file', 'label'])
  if (stage !== 'cart-nav-change') skip.add('url')
  for (const [k, v] of Object.entries(payload)) {
    if (skip.has(k)) continue
    if (v == null || v === '') continue
    if (typeof v === 'object' && !Array.isArray(v)) continue
    kept[k] = v
  }
  const entries = Object.entries(kept).slice(0, 8)
  if (entries.length === 0) return null

  return (
    <div className="flex flex-wrap gap-1 mt-1">
      {entries.map(([k, v]) => {
        const isArr = Array.isArray(v)
        let txt
        if (isArr) txt = `${k}: ${v.length ? v.slice(0, 3).join(', ') : '—'}${v.length > 3 ? '…' : ''}`
        else if (typeof v === 'boolean') txt = `${k}: ${v ? '✓' : '✗'}`
        else txt = `${k}: ${String(v).slice(0, 50)}`
        return (
          <span
            key={k}
            className="text-[10px] font-mono bg-white/70 border border-slate-200 rounded px-1.5 py-0.5 text-slate-700"
          >
            {txt}
          </span>
        )
      })}
    </div>
  )
}

// Bloque especial para el resumen del carrito.
function CartSummaryBlock({ payload }) {
  if (!payload) return null
  const hasAny = payload.subtotal != null || payload.discount != null || payload.tax != null || payload.total != null
  return (
    <div className="mt-2 rounded-lg bg-white/80 border border-slate-200 p-2">
      <div className="grid grid-cols-4 gap-2 text-xs">
        {[
          ['Subtotal', payload.subtotal],
          ['Descuento', payload.discount],
          ['Impuesto', payload.tax],
          ['Total', payload.total],
        ].map(([k, v]) => (
          <div key={k}>
            <p className="text-[10px] uppercase tracking-wider text-slate-400">{k}</p>
            <p className={`font-semibold ${v != null ? 'text-slate-800' : 'text-red-500'}`}>
              {fmtMoney(v)}
            </p>
          </div>
        ))}
      </div>
      {!hasAny && (payload.debugSummaryText || (payload.rawLines && payload.rawLines.length > 0)) && (
        <div className="mt-2 pt-2 border-t border-slate-100">
          <p className="text-[10px] font-bold text-red-600 mb-1">
            Ningún valor se pudo parsear. DOM crudo capturado:
          </p>
          {Array.isArray(payload.rawLines) && payload.rawLines.length > 0 ? (
            <ul className="text-[10px] font-mono text-slate-700 space-y-0.5 max-h-40 overflow-y-auto">
              {payload.rawLines.map((l, i) => <li key={i}>{l}</li>)}
            </ul>
          ) : (
            <pre className="text-[10px] font-mono whitespace-pre-wrap break-words text-slate-700 max-h-40 overflow-y-auto">
              {payload.debugSummaryText}
            </pre>
          )}
        </div>
      )}
    </div>
  )
}

function SnapshotInline({ snap, critical, onZoom }) {
  const [open, setOpen] = useState(critical)
  const url = snap.url || (snap.file ? `/debug/cart/${snap.file}` : null)
  if (!url) {
    return (
      <div className="mt-1 text-[10px] text-red-600">
        Screenshot {snap.label} no disponible{snap.error ? ` — ${snap.error}` : ''}
      </div>
    )
  }
  return (
    <div className={`mt-2 rounded-lg border ${critical ? 'border-amber-300 bg-amber-50' : 'border-slate-200 bg-slate-50'} p-2`}>
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-2">
          <Camera size={12} className={critical ? 'text-amber-600' : 'text-slate-500'} />
          <span className="text-[11px] font-semibold text-slate-700">
            {snap.label}
          </span>
          {critical && (
            <span className="text-[9px] uppercase tracking-wider font-bold bg-amber-200 text-amber-900 rounded px-1.5 py-0.5">
              paso crítico
            </span>
          )}
        </div>
        <div className="flex items-center gap-2">
          <button
            onClick={() => onZoom?.({ url, label: snap.label, description: snap.description })}
            className="text-[10px] text-slate-500 hover:text-slate-800 underline flex items-center gap-0.5"
            title="Abrir en modal"
          >
            <ZoomIn size={10} /> ampliar
          </button>
          <a
            href={url}
            target="_blank"
            rel="noreferrer"
            className="text-[10px] text-slate-500 hover:text-slate-800 underline"
            onClick={(e) => e.stopPropagation()}
          >
            nueva pestaña
          </a>
          <button
            onClick={() => setOpen((v) => !v)}
            className="text-[10px] text-slate-500 hover:text-slate-800"
          >
            {open ? 'ocultar' : 'ver'}
          </button>
        </div>
      </div>
      {snap.description && (
        <p className="text-[10px] text-slate-500 mt-0.5 ml-5">{snap.description}</p>
      )}
      {open && (
        <button
          type="button"
          onClick={() => onZoom?.({ url, label: snap.label, description: snap.description })}
          className="block mt-2 w-full text-left"
          title="Click para ampliar"
        >
          <img
            src={url}
            alt={snap.label}
            className="w-full rounded border border-slate-200 bg-white cursor-zoom-in hover:border-amber-400 transition-colors"
          />
        </button>
      )}
    </div>
  )
}

// ── Modal de imagen ampliada ────────────────────────────────────────────
// Click afuera o ESC cierra. Click en la imagen NO cierra. La imagen llena
// el viewport respetando aspect ratio.
function ScreenshotZoomModal({ zoom, onClose }) {
  useEffect(() => {
    if (!zoom) return
    const onKey = (e) => { if (e.key === 'Escape') onClose() }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [zoom, onClose])
  if (!zoom) return null
  const stopAndClose = (e) => {
    // El drawer padre escucha onClick para cerrarse; paramos el bubbling
    // para que solo se cierre el modal.
    e.stopPropagation()
    onClose()
  }
  return (
    <div
      className="fixed inset-0 z-[60] bg-black/80 flex items-center justify-center p-4"
      onClick={stopAndClose}
    >
      <button
        className="absolute top-4 right-4 text-white hover:text-amber-200"
        onClick={stopAndClose}
        aria-label="Cerrar"
      >
        <X size={28} />
      </button>
      <div
        className="max-w-[95vw] max-h-[95vh] flex flex-col items-center gap-2"
        onClick={(e) => e.stopPropagation()}
      >
        <img
          src={zoom.url}
          alt={zoom.label}
          className="max-w-[95vw] max-h-[85vh] object-contain rounded-lg shadow-2xl bg-white"
        />
        <div className="bg-black/60 text-white rounded px-3 py-1.5 text-xs max-w-[95vw] text-center">
          <span className="font-semibold">{zoom.label}</span>
          {zoom.description && <span className="text-slate-300 ml-2">· {zoom.description}</span>}
          <a
            href={zoom.url}
            target="_blank"
            rel="noreferrer"
            className="ml-3 underline text-amber-200 hover:text-amber-100"
            onClick={(e) => e.stopPropagation()}
          >
            abrir original
          </a>
        </div>
      </div>
    </div>
  )
}

// Caja compacta que muestra el estado de la PDP ANTES del click — qty, receta,
// precio visible. Es lo que David pidió ver para entender si los datos se
// diligenciaron bien.
function PreAddStateBlock({ payload }) {
  if (!payload) return null
  return (
    <div className="mt-2 rounded-lg bg-white/80 border border-slate-200 p-2 text-[11px]">
      <div className="grid grid-cols-2 gap-2">
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400">Qty visible</p>
          <p className="font-semibold text-slate-800">{payload.qty ?? '—'}</p>
        </div>
        <div>
          <p className="text-[10px] uppercase tracking-wider text-slate-400">Precio PDP</p>
          <p className="font-semibold text-slate-800">{payload.priceNow ?? '—'}</p>
        </div>
      </div>
      {Array.isArray(payload.selectsPreview) && payload.selectsPreview.length > 0 && (
        <div className="mt-2 pt-2 border-t border-slate-100">
          <p className="text-[10px] uppercase tracking-wider text-slate-400 mb-1">
            Campos de receta/selects ({payload.selectsCount})
          </p>
          <ul className="text-[10px] font-mono text-slate-600 space-y-0.5 max-h-32 overflow-y-auto">
            {payload.selectsPreview.map((s, i) => (
              <li key={i}>
                <span className="text-slate-400">[{s.tag}]</span> {s.text || '(vacío)'}
              </li>
            ))}
          </ul>
        </div>
      )}
    </div>
  )
}

export default function ScrapeDebugPanel({ onClose, rows = [], initialSku = '31CVBF104' }) {
  const [sku, setSku] = useState(initialSku)
  const [loading, setLoading] = useState(false)
  const [error, setError] = useState(null)
  const [result, setResult] = useState(null)
  // Modal de screenshot — {url, label, description} | null
  const [zoom, setZoom] = useState(null)

  // Índice por SKU para encontrar la fila a enviar.
  const rowIndex = useMemo(() => {
    const map = new Map()
    for (const r of rows) {
      if (r?.sku) map.set(String(r.sku).trim().toUpperCase(), r)
    }
    return map
  }, [rows])

  const run = async () => {
    setError(null)
    setResult(null)
    const key = (sku || '').trim().toUpperCase()
    const row = rowIndex.get(key)
    if (!row) {
      setError(`No encontré la fila con SKU ${sku}. Verificá que esté en el CSV.`)
      return
    }
    setLoading(true)
    try {
      const r = await scrapDebugRow(row)
      setResult(r)
    } catch (err) {
      setError(err?.message || String(err))
    } finally {
      setLoading(false)
    }
  }

  // NO auto-run: el debug de un SKU distinto al por defecto implicaría
  // desperdiciar una corrida. El usuario dispara manualmente el scrap con
  // el botón "Ejecutar debug".

  // Construimos una línea de tiempo: eventos + snapshots ordenados por ts.
  const timeline = useMemo(() => {
    if (!result?.events) return []
    const arr = result.events.map((e, i) => ({ ...e, _i: i }))
    arr.sort((a, b) => new Date(a.ts) - new Date(b.ts))
    return arr
  }, [result])

  // Extrae el último video del flujo (si se grabó). El scraper emite
  // `cart-video` con { file, videoUrl } al final del run cuando
  // cartFlow=true. Tomamos el más reciente (puede haber más de un intento).
  const videoInfo = useMemo(() => {
    if (!result?.events) return null
    const vids = result.events.filter((e) => e.stage === 'cart-video' && e.payload?.videoUrl)
    if (vids.length === 0) return null
    const last = vids[vids.length - 1]
    return {
      url:   last.payload.videoUrl,
      file:  last.payload.file,
    }
  }, [result])

  const verdictColor = !result?.verdict
    ? 'bg-slate-100 text-slate-600'
    : result.verdict.severity === 'ok'    ? 'bg-emerald-100 text-emerald-700'
    : result.verdict.severity === 'error' ? 'bg-red-100 text-red-700'
    :                                        'bg-amber-100 text-amber-700'

  return (
    <div className="fixed inset-0 bg-black/40 z-40 flex justify-end" onClick={onClose}>
      <div
        className="w-[780px] max-w-full h-full bg-white shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          <div className="flex items-center gap-2">
            <ShoppingCart size={16} className="text-slate-600" />
            <h3 className="font-headline font-bold text-gray-800">Debug paso-a-paso · un solo SKU</h3>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg"
          >
            <X size={16} />
          </button>
        </div>

        {/* Controles */}
        <div className="flex items-center gap-2 px-5 py-3 border-b border-gray-100 bg-slate-50">
          <label className="text-xs font-medium text-slate-600">SKU:</label>
          <input
            type="text"
            value={sku}
            onChange={(e) => setSku(e.target.value)}
            onKeyDown={(e) => e.key === 'Enter' && run()}
            placeholder="31CVBF104"
            className="px-2 py-1 text-sm bg-white border border-slate-200 rounded-md font-mono focus:outline-none focus:ring-2 focus:ring-primary/20 w-40"
            disabled={loading}
          />
          <button
            onClick={run}
            disabled={loading || !sku}
            className="flex items-center gap-2 px-3 py-1.5 text-sm font-semibold text-white bg-slate-900 rounded-md hover:bg-slate-800 disabled:opacity-50 disabled:cursor-not-allowed"
          >
            {loading ? <Loader2 size={13} className="animate-spin" /> : <Play size={13} />}
            {loading ? 'Corriendo scrap...' : 'Ejecutar debug'}
          </button>
          <p className="text-[10px] text-slate-500 ml-auto">
            Corre un solo SKU en modo verbose, con screenshots en cada paso.
          </p>
        </div>

        {/* Body */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 bg-white">
          {error && (
            <div className="rounded-lg border border-red-200 bg-red-50 p-3 text-sm text-red-700 flex items-start gap-2">
              <XCircle size={14} className="mt-0.5 shrink-0" />
              <div>
                <p className="font-semibold">Error ejecutando el debug</p>
                <p className="text-xs mt-0.5 opacity-90 break-words">{error}</p>
              </div>
            </div>
          )}

          {!error && !result && !loading && (
            <p className="text-sm text-slate-500 text-center py-10">
              Ingresá un SKU y hacé click en "Ejecutar debug" para generar el diagnóstico.
            </p>
          )}

          {loading && !result && (
            <div className="flex items-center gap-2 text-sm text-slate-500 py-10 justify-center">
              <Loader2 size={14} className="animate-spin" />
              <span>Playwright está abriendo Chromium y ejecutando el flujo...</span>
            </div>
          )}

          {result && (
            <>
              {/* Resumen general del intento */}
              <div className="rounded-xl border border-slate-200 p-3">
                <div className="flex items-center justify-between mb-2">
                  <h4 className="font-bold text-slate-800">Resumen del intento</h4>
                  <span className={`text-[10px] uppercase tracking-wider font-bold px-2 py-0.5 rounded ${verdictColor}`}>
                    {result.verdict?.verdict || 'sin veredicto'}
                  </span>
                </div>
                <div className="grid grid-cols-4 gap-3 text-xs">
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">SKU</p>
                    <p className="font-mono font-semibold">{result.sku || '—'}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Duración</p>
                    <p className="font-semibold">{fmtMs(result.elapsedMs)}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Modo</p>
                    <p className="font-semibold">{result.mode}</p>
                  </div>
                  <div>
                    <p className="text-[10px] uppercase tracking-wider text-slate-400">Eventos</p>
                    <p className="font-semibold">{timeline.length}</p>
                  </div>
                </div>
                {result.url && (
                  <a
                    href={result.url}
                    target="_blank"
                    rel="noreferrer"
                    className="mt-2 flex items-center gap-1 text-[11px] text-slate-500 hover:text-slate-900 break-all"
                  >
                    <LinkIcon size={10} />
                    {result.url}
                  </a>
                )}
                {Array.isArray(result.verdict?.reasons) && result.verdict.reasons.length > 0 && (
                  <ul className="mt-2 pt-2 border-t border-slate-100 text-[11px] text-slate-600 list-disc ml-4">
                    {result.verdict.reasons.slice(0, 5).map((r, i) => <li key={i}>{r}</li>)}
                  </ul>
                )}
              </div>

              {/* Línea de tiempo */}
              <div>
                <h4 className="font-bold text-slate-800 mb-2">Línea de tiempo</h4>
                <div className="space-y-2">
                  {timeline.length === 0 && (
                    <p className="text-xs text-slate-400">Sin eventos registrados.</p>
                  )}
                  {timeline.map((ev, i) => {
                    const { Icon, color } = eventVibe(ev)
                    const label = STAGE_LABELS[ev.stage] || ev.stage
                    const payload = ev.payload || {}
                    const isSnapshot = ev.stage === 'cart-snapshot'
                    const isCritical = isSnapshot && CRITICAL_SNAPSHOTS.has(payload.label)

                    return (
                      <div
                        key={i}
                        className={`rounded-lg border p-2.5 ${
                          isCritical
                            ? 'border-amber-300 bg-amber-50/50'
                            : 'border-slate-200 bg-white'
                        }`}
                      >
                        <div className="flex items-start gap-2">
                          <Icon size={13} className={`${color} mt-0.5 shrink-0`} />
                          <div className="flex-1 min-w-0">
                            <div className="flex items-center gap-2 flex-wrap">
                              <span className="text-xs font-semibold text-slate-800">{label}</span>
                              <span className="text-[10px] text-slate-400 font-mono">{ev.stage}</span>
                              <span className="text-[10px] text-slate-400 ml-auto">
                                {new Date(ev.ts).toLocaleTimeString('es-CO', { hour12: false })}
                              </span>
                            </div>
                            {ev.stage === 'cart-summary'
                              ? <CartSummaryBlock payload={payload} />
                              : ev.stage === 'cart-pre-add-state'
                                ? <PreAddStateBlock payload={payload} />
                                : isSnapshot
                                  ? <SnapshotInline snap={payload} critical={isCritical} onZoom={setZoom} />
                                  : <PayloadChips payload={payload} stage={ev.stage} />}
                          </div>
                        </div>
                      </div>
                    )
                  })}
                </div>
              </div>

              {/* Video de la sesión (si se grabó) — muestra el flujo
                  completo de principio a fin, útil para detectar errores
                  visuales que los screenshots aislados no capturan. */}
              {videoInfo && (
                <div>
                  <h4 className="font-bold text-slate-800 mb-2 flex items-center gap-2">
                    <Play className="w-4 h-4 text-amber-600" />
                    Video del flujo completo
                  </h4>
                  <div className="rounded-lg overflow-hidden border border-amber-300 ring-1 ring-amber-200 bg-black">
                    <video
                      src={videoInfo.url}
                      controls
                      preload="metadata"
                      playsInline
                      className="w-full max-h-[500px] bg-black"
                    >
                      Tu navegador no soporta la reproducción de webm.
                      <a href={videoInfo.url} className="text-amber-300 underline">
                        Descargar video
                      </a>
                    </video>
                  </div>
                  <p className="text-[10px] text-slate-500 mt-1">
                    Archivo: <span className="font-mono">{videoInfo.file}</span> · Se regraba en cada run
                  </p>
                </div>
              )}

              {/* Galería rápida de screenshots al final */}
              {Array.isArray(result.snapshots) && result.snapshots.length > 0 && (
                <div>
                  <h4 className="font-bold text-slate-800 mb-2">Galería de screenshots</h4>
                  <div className="grid grid-cols-2 gap-2">
                    {result.snapshots.map((s, i) => (
                      <button
                        key={i}
                        type="button"
                        onClick={() => setZoom({ url: s.url, label: s.label, description: s.description })}
                        className={`block text-left border rounded-lg overflow-hidden cursor-zoom-in hover:border-amber-400 transition-colors ${
                          CRITICAL_SNAPSHOTS.has(s.label)
                            ? 'border-amber-300 ring-1 ring-amber-200'
                            : 'border-slate-200'
                        }`}
                        title="Click para ampliar"
                      >
                        <img
                          src={s.url}
                          alt={s.label}
                          className="w-full h-40 object-cover object-top bg-white"
                        />
                        <div className="p-1.5 bg-slate-50 border-t border-slate-200">
                          <p className="text-[10px] font-semibold text-slate-800 truncate">{s.label}</p>
                          {s.description && (
                            <p className="text-[9px] text-slate-500 truncate">{s.description}</p>
                          )}
                        </div>
                      </button>
                    ))}
                  </div>
                </div>
              )}
            </>
          )}
        </div>
      </div>

      {/* Modal de imagen ampliada — z-index más alto que el drawer */}
      <ScreenshotZoomModal zoom={zoom} onClose={() => setZoom(null)} />
    </div>
  )
}
