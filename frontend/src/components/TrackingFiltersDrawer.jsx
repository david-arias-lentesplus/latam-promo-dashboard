import { useMemo } from 'react'
import { X, RotateCcw } from 'lucide-react'
import { FABRICANTES } from '../data/mockData'

// ---------------------------------------------------------------------------
// TrackingFiltersDrawer
//
// Drawer lateral para configurar filtros de la tabla de tracking. Los valores
// se guardan en el padre (TrackingTable) y se aplican tanto a lo que se
// muestra como a lo que el botón "Begin Scrap" procesa.
//
// Soporta:
//   - fabricante (lista derivada del dataset + FABRICANTES por defecto)
//   - tipo_producto (Diarios, Mensuales, Quincenales, Solución)
//   - tipo_campana (filtro sub-string sobre el campo)
//   - sku (filtro sub-string)
//   - soloActivos (boolean)
// ---------------------------------------------------------------------------

const TIPOS_PRODUCTO = ['Todos', 'Diarios', 'Mensuales', 'Quincenales', 'Solución']

export default function TrackingFiltersDrawer({ data = [], filters, setFilters, onClose }) {
  // Derivamos listas únicas del dataset para que el usuario sólo elija valores
  // que realmente existan (más útil que mostrar opciones vacías).
  const fabricanteOptions = useMemo(() => {
    const set = new Set(data.map((d) => d.fabricante).filter(Boolean))
    // Arrancamos con la lista canónica y completamos con lo del dataset.
    const ordered = ['Todos', ...FABRICANTES.filter((f) => f !== 'Todos')]
    for (const f of set) if (!ordered.includes(f)) ordered.push(f)
    return ordered
  }, [data])

  const campanaOptions = useMemo(() => {
    const set = new Set(data.map((d) => d.tipo_campana).filter(Boolean))
    return ['Todos', ...Array.from(set).sort()]
  }, [data])

  const update = (patch) => setFilters({ ...filters, ...patch })

  const reset = () => setFilters({
    fabricante:    'Todos',
    tipo_producto: 'Todos',
    tipo_campana:  'Todos',
    sku:           '',
    soloActivos:   false,
  })

  return (
    <div className="fixed inset-0 bg-black/40 z-40 flex justify-end" onClick={onClose}>
      <div
        className="w-[420px] max-w-full h-full bg-white shadow-2xl flex flex-col"
        onClick={(e) => e.stopPropagation()}
      >
        {/* Header */}
        <div className="flex items-center justify-between border-b border-gray-100 px-5 py-3">
          <div>
            <h3 className="font-headline font-bold text-gray-800">Filtros de Tracking</h3>
            <p className="text-xs text-gray-400 mt-0.5">
              Los filtros aplican tanto a la tabla como a las filas que procesa el scrap.
            </p>
          </div>
          <button
            onClick={onClose}
            className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg"
          >
            <X size={16} />
          </button>
        </div>

        {/* Form */}
        <div className="flex-1 overflow-y-auto p-5 space-y-4 text-sm">
          {/* Fabricante */}
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
              Fabricante
            </label>
            <select
              value={filters.fabricante || 'Todos'}
              onChange={(e) => update({ fabricante: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              {fabricanteOptions.map((f) => (
                <option key={f} value={f}>{f}</option>
              ))}
            </select>
          </div>

          {/* Tipo producto */}
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
              Tipo de producto
            </label>
            <div className="flex flex-wrap gap-1.5">
              {TIPOS_PRODUCTO.map((t) => {
                const active = (filters.tipo_producto || 'Todos') === t
                return (
                  <button
                    key={t}
                    onClick={() => update({ tipo_producto: t })}
                    className={`px-3 py-1.5 text-xs font-medium rounded-lg border ${
                      active
                        ? 'bg-slate-900 text-white border-slate-900'
                        : 'bg-white text-gray-600 border-gray-200 hover:bg-gray-50'
                    }`}
                  >
                    {t}
                  </button>
                )
              })}
            </div>
          </div>

          {/* Tipo campaña */}
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
              Tipo de campaña
            </label>
            <select
              value={filters.tipo_campana || 'Todos'}
              onChange={(e) => update({ tipo_campana: e.target.value })}
              className="w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              {campanaOptions.map((c) => (
                <option key={c} value={c}>{c}</option>
              ))}
            </select>
            <p className="text-[11px] text-gray-400 mt-1">
              Filtra por coincidencia parcial (ej. elegir "CRM" incluye "CRM Push", "CRM Email"...).
            </p>
          </div>

          {/* SKU específico */}
          <div>
            <label className="block text-xs font-semibold text-gray-500 uppercase tracking-wider mb-1.5">
              SKU específico
            </label>
            <input
              type="text"
              value={filters.sku || ''}
              onChange={(e) => update({ sku: e.target.value })}
              placeholder="Ej. 30133"
              className="w-full px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <p className="text-[11px] text-gray-400 mt-1">
              También filtra por coincidencia parcial. Ideal para re-correr el scrap sobre un SKU que está dando problemas.
            </p>
          </div>

          {/* Solo activos */}
          <label className="flex items-center gap-2 text-sm text-gray-700 cursor-pointer">
            <input
              type="checkbox"
              checked={!!filters.soloActivos}
              onChange={(e) => update({ soloActivos: e.target.checked })}
              className="rounded border-gray-300"
            />
            <span>Solo promos activas hoy</span>
          </label>
        </div>

        {/* Footer */}
        <div className="border-t border-gray-100 px-5 py-3 flex items-center justify-between">
          <button
            onClick={reset}
            className="flex items-center gap-1.5 text-xs font-semibold text-gray-500 hover:text-gray-700"
          >
            <RotateCcw size={12} />
            Restablecer filtros
          </button>
          <button
            onClick={onClose}
            className="px-4 py-1.5 text-xs font-semibold text-white rounded-lg"
            style={{ background: '#0A192F' }}
          >
            Listo
          </button>
        </div>
      </div>
    </div>
  )
}
