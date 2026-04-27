// ============================================================================
// BatchResultToast — notificación flotante que aparece al finalizar un run
// de scrap en batch.
//
// Muestra un resumen compacto (total · OK · discrepancias · errores) y un CTA
// para limpiar filtros de status/filtrar a discrepancias. Auto-cierra a los
// ~12s salvo que haya discrepancias (en ese caso queda fijo hasta que el
// usuario lo cierre manualmente — porque es información accionable).
//
// Diseñado para ser "sutil pero imposible de ignorar": aparece en la esquina
// inferior derecha, sobre la tabla, con un pequeño indicador de progreso de
// auto-cierre.
// ============================================================================
import { useEffect, useState } from 'react'
import {
  CheckCircle, AlertTriangle, XCircle, X, Filter, Percent,
} from 'lucide-react'

/**
 * @param {object} props
 * @param {object|null} props.result           Resultado del último scrape: { total, ok, warnings, errors, discrepancias, alerts, mismatches, cartFlowTotal, cartFlowOk, mode, ranAt }
 * @param {() => void} props.onClose           Cerrar el toast.
 * @param {() => void} [props.onFilterIssues]  Click en "Ver discrepancias" — idealmente cambia el filtro de la tabla.
 */
export default function BatchResultToast({ result, onClose, onFilterIssues }) {
  const [visible, setVisible] = useState(false)
  const [progress, setProgress] = useState(100)

  // Mount animation — un pequeño slide-up al aparecer.
  useEffect(() => {
    if (!result) { setVisible(false); return }
    const t = setTimeout(() => setVisible(true), 20)
    return () => clearTimeout(t)
  }, [result?.ranAt])

  // Auto-close: sólo si no hay discrepancias. Si hay, lo dejamos pegado.
  useEffect(() => {
    if (!result) return
    const hasIssues = (result.discrepancias || 0) > 0 || (result.errors || 0) > 0
    if (hasIssues) { setProgress(100); return }
    const AUTO_MS = 12000
    const startedAt = Date.now()
    const interval = setInterval(() => {
      const pct = Math.max(0, 100 - ((Date.now() - startedAt) / AUTO_MS) * 100)
      setProgress(pct)
      if (pct <= 0) {
        clearInterval(interval)
        onClose?.()
      }
    }, 100)
    return () => clearInterval(interval)
  }, [result?.ranAt])

  if (!result) return null

  const total         = result.total         || 0
  const ok            = result.ok            || 0
  const discrepancias = result.discrepancias || 0
  const errors        = result.errors        || 0
  const warnings      = result.warnings      || 0
  const mismatches    = result.mismatches    || 0
  const cartTotal     = result.cartFlowTotal || 0
  const cartOk        = result.cartFlowOk    || 0

  const hasIssues = discrepancias > 0 || errors > 0
  const tone = hasIssues
    ? 'border-red-300 bg-white text-red-900 shadow-red-100'
    : warnings > 0
      ? 'border-amber-300 bg-white text-amber-900 shadow-amber-100'
      : 'border-emerald-300 bg-white text-emerald-900 shadow-emerald-100'

  const iconTone = hasIssues ? 'text-red-600'
    : warnings > 0 ? 'text-amber-600'
    : 'text-emerald-600'

  const HeadIcon = hasIssues ? AlertTriangle
    : warnings > 0 ? AlertTriangle
    : CheckCircle

  const headline = hasIssues
    ? `Se detectaron ${discrepancias} discrepancia${discrepancias === 1 ? '' : 's'}`
    : warnings > 0
      ? `Scrap con ${warnings} advertencia${warnings === 1 ? '' : 's'}`
      : `Todas las promos están correctas`

  const subline = (() => {
    const bits = []
    bits.push(`${total} producto${total === 1 ? '' : 's'} analizados`)
    if (cartTotal > 0) bits.push(`${cartOk}/${cartTotal} carritos OK`)
    if (mismatches > 0) bits.push(`${mismatches} % no coinciden`)
    if (errors > 0) bits.push(`${errors} error${errors === 1 ? '' : 'es'}`)
    return bits.join(' · ')
  })()

  return (
    <div
      className={`fixed bottom-6 right-6 z-40 w-96 max-w-[95vw] transform transition-all duration-300 ${
        visible ? 'translate-y-0 opacity-100' : 'translate-y-4 opacity-0'
      }`}
      role="status"
      aria-live="polite"
    >
      <div className={`relative rounded-xl border shadow-lg overflow-hidden ${tone}`}>
        {/* Barra de auto-cierre */}
        {!hasIssues && (
          <div
            className="absolute top-0 left-0 h-0.5 bg-emerald-500"
            style={{ width: `${progress}%`, transition: 'width 100ms linear' }}
          />
        )}

        <div className="p-4 flex items-start gap-3">
          <HeadIcon size={20} className={`shrink-0 mt-0.5 ${iconTone}`} />
          <div className="flex-1 min-w-0">
            <div className="flex items-start justify-between gap-2">
              <div className="min-w-0">
                <p className="text-sm font-bold truncate">{headline}</p>
                <p className="text-xs opacity-75 mt-0.5">{subline}</p>
              </div>
              <button
                onClick={onClose}
                className="p-1 -mt-1 -mr-1 rounded hover:bg-black/5 text-gray-500 hover:text-gray-800 shrink-0"
                title="Cerrar"
              >
                <X size={14} />
              </button>
            </div>

            {/* Tarjetas compactas: OK · Discrepancias · Errores */}
            <div className="grid grid-cols-3 gap-2 mt-3">
              <div className="rounded-lg border border-emerald-200 bg-emerald-50 px-2 py-1.5 text-center">
                <p className="text-[10px] uppercase tracking-wider text-emerald-700 font-semibold flex items-center justify-center gap-1">
                  <CheckCircle size={10} /> OK
                </p>
                <p className="text-lg font-extrabold text-emerald-700 leading-tight">{ok}</p>
              </div>
              <div className={`rounded-lg border px-2 py-1.5 text-center ${
                discrepancias > 0 ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-gray-50'
              }`}>
                <p className={`text-[10px] uppercase tracking-wider font-semibold flex items-center justify-center gap-1 ${
                  discrepancias > 0 ? 'text-red-700' : 'text-gray-500'
                }`}>
                  <Percent size={10} /> Discrep.
                </p>
                <p className={`text-lg font-extrabold leading-tight ${
                  discrepancias > 0 ? 'text-red-700' : 'text-gray-400'
                }`}>{discrepancias}</p>
              </div>
              <div className={`rounded-lg border px-2 py-1.5 text-center ${
                errors > 0 ? 'border-red-200 bg-red-50' : 'border-gray-200 bg-gray-50'
              }`}>
                <p className={`text-[10px] uppercase tracking-wider font-semibold flex items-center justify-center gap-1 ${
                  errors > 0 ? 'text-red-700' : 'text-gray-500'
                }`}>
                  <XCircle size={10} /> Errores
                </p>
                <p className={`text-lg font-extrabold leading-tight ${
                  errors > 0 ? 'text-red-700' : 'text-gray-400'
                }`}>{errors}</p>
              </div>
            </div>

            {hasIssues && onFilterIssues && (
              <button
                onClick={onFilterIssues}
                className="mt-3 w-full flex items-center justify-center gap-2 px-3 py-1.5 rounded-lg text-xs font-semibold bg-red-600 text-white hover:bg-red-700 transition-colors"
              >
                <Filter size={12} />
                Ver sólo discrepancias
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
  )
}
