import { useState, useMemo } from 'react'
import { Search, ChevronUp, ChevronDown, ChevronsUpDown, Download, Filter, X } from 'lucide-react'
import { getPromoStatus, getStatusConfig, formatDate, parseDate } from '../utils/dateUtils'
import { PAIS_NOMBRES } from '../data/mockData'
import ProductImage from './ProductImage'

const COLUMNS = [
  { key: 'imagen',               label: '',                width: 'w-14' },
  { key: 'pais',                 label: 'País',            width: 'w-20' },
  { key: 'fabricante',           label: 'Fabricante',      width: 'w-36' },
  { key: 'sku',                  label: 'SKU',             width: 'w-32' },
  { key: 'nombre_producto',      label: 'Producto',        width: 'w-48' },
  { key: 'nombre_campana',       label: 'Campaña',         width: 'w-40' },
  { key: 'tipo_campana',         label: 'Tipo',            width: 'w-28' },
  { key: 'fecha_inicio',         label: 'Inicio',          width: 'w-28' },
  { key: 'fecha_fin',            label: 'Fin',             width: 'w-28' },
  { key: 'promocion_marca',      label: 'Promoción Marca', width: 'w-56' },
  { key: 'total_descuento_colP', label: 'Col. P (%)',      width: 'w-20' },
  { key: 'status',               label: 'Estado',          width: 'w-28' },
]

const PAGE_SIZE_OPTIONS = [25, 50, 100, 250]
const PAIS_FLAGS = { CL: '🇨🇱', MX: '🇲🇽', CO: '🇨🇴', AR: '🇦🇷', BR: '🇧🇷' }
const ESTADOS = [
  { value: 'Todos',        label: 'Todos' },
  { value: 'activo',       label: 'Activos' },
  { value: 'expira-pronto', label: 'Expiran pronto' },
  { value: 'expirado',     label: 'Expirados' },
  { value: 'pendiente',    label: 'Pendientes' },
  { value: 'sin-fecha',    label: 'Sin fecha' },
]

export default function RawData({ data, totalCount, dateFrom, dateTo }) {
  const [search, setSearch] = useState('')
  const [sortKey, setSortKey] = useState('fecha_inicio')
  const [sortDir, setSortDir] = useState('desc')
  const [page, setPage] = useState(1)
  const [pageSize, setPageSize] = useState(50)

  // Filters (fecha inicio/fin se rigen por el Rango global de la parte superior)
  const [filterPais, setFilterPais]           = useState('Todos')
  const [filterFabricante, setFilterFabricante] = useState('Todos')
  const [filterEstado, setFilterEstado]       = useState('Todos')

  // Unique country and manufacturer options derived from visible data
  const paisOptions = useMemo(() => {
    const set = new Set(data.map(d => d.pais).filter(Boolean))
    return ['Todos', ...Array.from(set).sort()]
  }, [data])

  const fabricanteOptions = useMemo(() => {
    const set = new Set(data.map(d => d.fabricante).filter(Boolean))
    return ['Todos', ...Array.from(set).sort()]
  }, [data])

  // Augment rows with computed status
  const rows = useMemo(() => data.map(item => ({
    ...item,
    status: getPromoStatus(item.fecha_inicio, item.fecha_fin),
  })), [data])

  // Apply filters (país, fabricante, estado, search). Las fechas se rigen por
  // el Rango global definido en la parte superior (ya viene filtrado en `data`).
  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return rows.filter(r => {
      if (filterPais !== 'Todos' && r.pais !== filterPais) return false
      if (filterFabricante !== 'Todos' && r.fabricante !== filterFabricante) return false
      if (filterEstado !== 'Todos' && r.status !== filterEstado) return false
      if (q) {
        const match = [r.pais, r.fabricante, r.sku, r.nombre_producto, r.nombre_campana, r.promocion_marca, r.tipo_campana]
          .some(v => v?.toLowerCase().includes(q))
        if (!match) return false
      }
      return true
    })
  }, [rows, search, filterPais, filterFabricante, filterEstado])

  // Sort
  const sorted = useMemo(() => {
    return [...filtered].sort((a, b) => {
      let av = a[sortKey] ?? ''
      let bv = b[sortKey] ?? ''
      if (typeof av === 'number' && typeof bv === 'number') {
        return sortDir === 'asc' ? av - bv : bv - av
      }
      av = String(av).toLowerCase()
      bv = String(bv).toLowerCase()
      return sortDir === 'asc' ? av.localeCompare(bv) : bv.localeCompare(av)
    })
  }, [filtered, sortKey, sortDir])

  // Pagination
  const totalPages = Math.ceil(sorted.length / pageSize)
  const paginated = sorted.slice((page - 1) * pageSize, page * pageSize)

  const handleSort = (key) => {
    if (sortKey === key) {
      setSortDir(d => d === 'asc' ? 'desc' : 'asc')
    } else {
      setSortKey(key)
      setSortDir('asc')
    }
    setPage(1)
  }

  const handleSearch = (e) => {
    setSearch(e.target.value)
    setPage(1)
  }

  const clearFilters = () => {
    setFilterPais('Todos')
    setFilterFabricante('Todos')
    setFilterEstado('Todos')
    setSearch('')
    setPage(1)
  }

  const activeFilterCount =
    (filterPais !== 'Todos' ? 1 : 0) +
    (filterFabricante !== 'Todos' ? 1 : 0) +
    (filterEstado !== 'Todos' ? 1 : 0)

  // CSV export
  const exportCSV = () => {
    const exportCols = COLUMNS.filter(c => c.key !== 'status' && c.key !== 'imagen')
    const headers = exportCols.map(c => c.label)
    const csvRows = sorted.map(r =>
      exportCols.map(c => {
        const v = r[c.key]
        if (c.key === 'fecha_inicio' || c.key === 'fecha_fin') return formatDate(v)
        return String(v ?? '').replace(/,/g, ';')
      }).join(',')
    )
    const blob = new Blob([[headers.join(','), ...csvRows].join('\n')], { type: 'text/csv' })
    const url = URL.createObjectURL(blob)
    const a = document.createElement('a')
    a.href = url
    a.download = `rebates_raw_${new Date().toISOString().split('T')[0]}.csv`
    a.click()
    URL.revokeObjectURL(url)
  }

  const SortIcon = ({ col }) => {
    if (sortKey !== col) return <ChevronsUpDown size={11} className="text-gray-300" />
    return sortDir === 'asc'
      ? <ChevronUp size={11} className="text-primary" />
      : <ChevronDown size={11} className="text-primary" />
  }

  // Status summary counts (of currently filtered rows)
  const counts = useMemo(() => {
    const c = { activo: 0, 'expira-pronto': 0, expirado: 0, pendiente: 0 }
    filtered.forEach(r => { if (c[r.status] !== undefined) c[r.status]++ })
    return c
  }, [filtered])

  const globalRangeLabel = (dateFrom && dateTo)
    ? `Rango global activo: ${formatDate(dateFrom)} → ${formatDate(dateTo)}`
    : null

  return (
    <div className="p-6 space-y-5">
      {/* Header */}
      <div className="flex items-start justify-between">
        <div>
          <p className="text-xs font-semibold text-gray-400 uppercase tracking-widest mb-1">Datos en bruto</p>
          <h2 className="text-2xl font-headline font-extrabold text-gray-900">All Raw Data</h2>
          <p className="text-sm text-gray-400 mt-0.5">
            {data.length.toLocaleString()} registros en rango
            {typeof totalCount === 'number' && totalCount !== data.length && (
              <span className="text-gray-300"> · de {totalCount.toLocaleString()} totales en CSV</span>
            )}
          </p>
          {globalRangeLabel && (
            <p className="text-xs text-gray-400 mt-0.5 italic">{globalRangeLabel}</p>
          )}
        </div>
        <button
          onClick={exportCSV}
          className="flex items-center gap-2 px-4 py-2.5 text-sm font-semibold text-white rounded-xl transition-colors hover:opacity-90"
          style={{ background: '#0A192F' }}
        >
          <Download size={14} />
          Exportar CSV
        </button>
      </div>

      {/* Filters row */}
      <div className="card">
        <div className="flex items-center gap-2 mb-3">
          <Filter size={13} className="text-gray-500" />
          <span className="text-xs font-semibold text-gray-600 uppercase tracking-wider">Filtros</span>
          {activeFilterCount > 0 && (
            <span className="ml-1 text-[10px] font-bold text-white bg-red-600 rounded-full px-1.5 py-0.5">
              {activeFilterCount} activos
            </span>
          )}
          {activeFilterCount > 0 && (
            <button
              onClick={clearFilters}
              className="ml-auto flex items-center gap-1 text-xs font-medium text-gray-500 hover:text-gray-700 transition-colors"
            >
              <X size={12} />
              Limpiar filtros
            </button>
          )}
        </div>

        <div className="grid grid-cols-1 md:grid-cols-3 gap-3">
          {/* País */}
          <div>
            <label className="block text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-1">País</label>
            <select
              value={filterPais}
              onChange={e => { setFilterPais(e.target.value); setPage(1) }}
              className="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              {paisOptions.map(p => (
                <option key={p} value={p}>
                  {p === 'Todos' ? 'Todos los países' : (PAIS_NOMBRES[p] || p)}
                </option>
              ))}
            </select>
          </div>

          {/* Fabricante */}
          <div>
            <label className="block text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-1">Fabricante</label>
            <select
              value={filterFabricante}
              onChange={e => { setFilterFabricante(e.target.value); setPage(1) }}
              className="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              {fabricanteOptions.map(f => (
                <option key={f} value={f}>{f === 'Todos' ? 'Todos los fabricantes' : f}</option>
              ))}
            </select>
          </div>

          {/* Estado */}
          <div>
            <label className="block text-[10px] font-semibold text-gray-400 uppercase tracking-wider mb-1">Estado</label>
            <select
              value={filterEstado}
              onChange={e => { setFilterEstado(e.target.value); setPage(1) }}
              className="w-full px-2.5 py-1.5 text-xs border border-gray-200 rounded-lg bg-white text-gray-700 focus:outline-none focus:ring-2 focus:ring-primary/20"
            >
              {ESTADOS.map(s => <option key={s.value} value={s.value}>{s.label}</option>)}
            </select>
          </div>
        </div>
        <p className="text-[10px] text-gray-400 italic mt-2">
          Las fechas se controlan desde el filtro de Rango global en la parte superior.
        </p>
      </div>

      {/* Status summary pills */}
      <div className="flex gap-3 flex-wrap">
        <div className="flex items-center gap-2 px-3 py-1.5 bg-emerald-50 border border-emerald-100 rounded-xl">
          <span className="w-2 h-2 rounded-full bg-emerald-500" />
          <span className="text-xs font-semibold text-emerald-700">Activos: {counts['activo']}</span>
        </div>
        <div className="flex items-center gap-2 px-3 py-1.5 bg-amber-50 border border-amber-100 rounded-xl">
          <span className="w-2 h-2 rounded-full bg-amber-500" />
          <span className="text-xs font-semibold text-amber-700">Expiran pronto: {counts['expira-pronto']}</span>
        </div>
        <div className="flex items-center gap-2 px-3 py-1.5 bg-gray-50 border border-gray-200 rounded-xl">
          <span className="w-2 h-2 rounded-full bg-gray-400" />
          <span className="text-xs font-semibold text-gray-500">Expirados: {counts['expirado']}</span>
        </div>
        <div className="flex items-center gap-2 px-3 py-1.5 bg-blue-50 border border-blue-100 rounded-xl">
          <span className="w-2 h-2 rounded-full bg-blue-400" />
          <span className="text-xs font-semibold text-blue-600">Pendientes: {counts['pendiente']}</span>
        </div>
      </div>

      {/* Search + page size */}
      <div className="flex items-center justify-between gap-3">
        <div className="relative flex-1 max-w-sm">
          <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
          <input
            type="text"
            placeholder="Buscar por producto, fabricante, SKU, país..."
            value={search}
            onChange={handleSearch}
            className="w-full pl-8 pr-3 py-2 text-sm bg-white border border-gray-200 rounded-xl focus:outline-none focus:ring-2 focus:ring-primary/20"
          />
        </div>
        <div className="flex items-center gap-2 text-xs text-gray-500">
          <span>Filas por página:</span>
          <select
            value={pageSize}
            onChange={e => { setPageSize(Number(e.target.value)); setPage(1) }}
            className="px-2 py-1.5 border border-gray-200 rounded-lg bg-white text-xs focus:outline-none"
          >
            {PAGE_SIZE_OPTIONS.map(n => <option key={n}>{n}</option>)}
          </select>
        </div>
        <span className="text-xs text-gray-400">
          {filtered.length.toLocaleString()} resultados
          {(search || activeFilterCount > 0) && ` de ${data.length.toLocaleString()}`}
        </span>
      </div>

      {/* Table */}
      <div className="card p-0 overflow-hidden">
        <div className="overflow-x-auto">
          <table className="w-full text-sm min-w-max">
            <thead>
              <tr className="border-b border-gray-100" style={{ background: '#F8FAFC' }}>
                {COLUMNS.map(col => {
                  const sortable = col.key !== 'imagen'
                  return (
                    <th
                      key={col.key}
                      onClick={sortable ? () => handleSort(col.key) : undefined}
                      className={`px-4 py-3 text-left text-xs font-semibold text-gray-500 uppercase tracking-wider select-none ${
                        sortable ? 'cursor-pointer hover:text-gray-700' : ''
                      } ${col.width}`}
                    >
                      <div className="flex items-center gap-1.5">
                        {col.label}
                        {sortable && <SortIcon col={col.key} />}
                      </div>
                    </th>
                  )
                })}
              </tr>
            </thead>
            <tbody className="divide-y divide-gray-50">
              {paginated.map((row) => {
                const statusConfig = getStatusConfig(row.status)
                return (
                  <tr key={row.id} className="hover:bg-gray-50 transition-colors">
                    {/* Imagen */}
                    <td className="px-3 py-2">
                      <ProductImage
                        src={row.url_image}
                        alt={row.nombre_producto}
                        size="xs"
                        rounded="md"
                      />
                    </td>

                    {/* País */}
                    <td className="px-4 py-2.5">
                      <span className="flex items-center gap-1.5 text-xs font-semibold text-gray-700">
                        <span>{PAIS_FLAGS[row.pais] || '🌎'}</span>
                        {row.pais}
                      </span>
                    </td>

                    {/* Fabricante */}
                    <td className="px-4 py-2.5">
                      <span className="text-xs font-medium text-gray-700 truncate block max-w-[140px]">{row.fabricante}</span>
                    </td>

                    {/* SKU */}
                    <td className="px-4 py-2.5">
                      <span className="text-xs font-mono text-gray-500 bg-gray-100 px-2 py-0.5 rounded">{row.sku}</span>
                    </td>

                    {/* Producto */}
                    <td className="px-4 py-2.5">
                      <span className="text-xs font-semibold text-gray-800 truncate block max-w-[190px]">{row.nombre_producto}</span>
                    </td>

                    {/* Campaña */}
                    <td className="px-4 py-2.5">
                      <span className="text-xs text-gray-500 truncate block max-w-[155px]">{row.nombre_campana}</span>
                    </td>

                    {/* Tipo */}
                    <td className="px-4 py-2.5">
                      <span className="text-xs text-gray-500">{row.tipo_campana}</span>
                    </td>

                    {/* Fechas */}
                    <td className="px-4 py-2.5 text-xs text-gray-500">{formatDate(row.fecha_inicio)}</td>
                    <td className="px-4 py-2.5 text-xs text-gray-500">{formatDate(row.fecha_fin)}</td>

                    {/* Promoción */}
                    <td className="px-4 py-2.5">
                      <span className="text-xs text-gray-500 truncate block max-w-[220px]" title={row.promocion_marca}>
                        {row.promocion_marca || <span className="text-gray-300 italic">Sin copy</span>}
                      </span>
                    </td>

                    {/* Col P */}
                    <td className="px-4 py-2.5">
                      {row.total_descuento_colP > 0 ? (
                        <span
                          className="text-xs font-bold px-2 py-0.5 rounded-full text-white"
                          style={{ background: row.total_descuento_colP >= 30 ? '#D32F2F' : row.total_descuento_colP >= 15 ? '#0A192F' : '#64748b' }}
                        >
                          {row.total_descuento_colP}%
                        </span>
                      ) : (
                        <span className="text-xs text-gray-300">—</span>
                      )}
                    </td>

                    {/* Estado */}
                    <td className="px-4 py-2.5">
                      <span className={statusConfig.className}>
                        <span className={`w-1.5 h-1.5 rounded-full ${statusConfig.dot}`} />
                        {statusConfig.label}
                      </span>
                    </td>
                  </tr>
                )
              })}
              {paginated.length === 0 && (
                <tr>
                  <td colSpan={COLUMNS.length} className="text-center py-12 text-gray-400 text-sm">
                    No se encontraron registros con los filtros seleccionados.
                  </td>
                </tr>
              )}
            </tbody>
          </table>
        </div>

        {/* Pagination footer */}
        <div className="px-4 py-3 border-t border-gray-100 flex items-center justify-between bg-gray-50">
          <span className="text-xs text-gray-400">
            Mostrando {((page - 1) * pageSize) + 1}–{Math.min(page * pageSize, sorted.length)} de {sorted.length.toLocaleString()} registros
          </span>
          <div className="flex items-center gap-1">
            <button
              onClick={() => setPage(1)}
              disabled={page === 1}
              className="px-2 py-1 text-xs rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >«</button>
            <button
              onClick={() => setPage(p => Math.max(1, p - 1))}
              disabled={page === 1}
              className="px-2 py-1 text-xs rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >‹</button>

            {/* Page numbers */}
            {Array.from({ length: Math.min(5, totalPages) }, (_, i) => {
              let p
              if (totalPages <= 5) p = i + 1
              else if (page <= 3) p = i + 1
              else if (page >= totalPages - 2) p = totalPages - 4 + i
              else p = page - 2 + i
              return (
                <button
                  key={p}
                  onClick={() => setPage(p)}
                  className={`w-7 h-7 text-xs rounded-lg border transition-colors font-medium ${
                    page === p
                      ? 'text-white border-transparent'
                      : 'border-gray-200 bg-white text-gray-600 hover:bg-gray-100'
                  }`}
                  style={page === p ? { background: '#0A192F' } : {}}
                >{p}</button>
              )
            })}

            <button
              onClick={() => setPage(p => Math.min(totalPages, p + 1))}
              disabled={page === totalPages || totalPages === 0}
              className="px-2 py-1 text-xs rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >›</button>
            <button
              onClick={() => setPage(totalPages)}
              disabled={page === totalPages || totalPages === 0}
              className="px-2 py-1 text-xs rounded-lg border border-gray-200 bg-white text-gray-600 hover:bg-gray-100 disabled:opacity-30 disabled:cursor-not-allowed transition-colors"
            >»</button>
          </div>
        </div>
      </div>
    </div>
  )
}
