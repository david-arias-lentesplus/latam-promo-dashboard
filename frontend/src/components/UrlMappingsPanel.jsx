// ============================================================================
// UrlMappingsPanel — Modal para gestionar el mapeo SKU → URL del backend.
//
// Permite:
//   • Listar todos los mapeos existentes
//   • Editar / borrar / agregar manual
//   • Auto-poblar SKUs que están en el CSV pero todavía no tienen URL
//   • Filtrar por SKU/producto/fabricante
//
// Conecta con el backend Express:
//   GET    /api/urls
//   PUT    /api/urls/:sku
//   DELETE /api/urls/:sku
// ============================================================================

import { useEffect, useMemo, useState } from 'react'
import { X, Search, Trash2, Save, Plus, AlertTriangle, Link2, ExternalLink, RefreshCw, Image as ImageIcon } from 'lucide-react'
import { listUrlMappings, upsertUrlMapping, deleteUrlMapping } from '../utils/scraper'
import ProductImage from './ProductImage'

const empty = { sku: '', url: '', url_image: '', producto: '', fabricante: '', slug: '' }

export default function UrlMappingsPanel({ onClose, rows = [] }) {
  const [items, setItems] = useState([])
  const [loading, setLoading] = useState(true)
  const [error, setError] = useState(null)
  const [search, setSearch] = useState('')
  const [draft, setDraft] = useState(empty)
  const [saving, setSaving] = useState(false)
  const [filter, setFilter] = useState('all') // 'all' | 'mapped' | 'missing'

  const refresh = async () => {
    setLoading(true)
    setError(null)
    try {
      const list = await listUrlMappings()
      setItems(list)
    } catch (e) {
      setError(e.message || 'No se pudo cargar el backend')
    } finally {
      setLoading(false)
    }
  }

  useEffect(() => { refresh() }, [])

  // Indice por SKU para detectar qué filas del CSV están sin mapear.
  const indexBySku = useMemo(() => {
    const m = new Map()
    items.forEach((it) => m.set(it.sku, it))
    return m
  }, [items])

  // Universo unificado: filas del CSV con su mapeo (si existe).
  const universe = useMemo(() => {
    // Deduplicar SKUs del CSV
    const skus = new Map()
    rows.forEach((r) => {
      if (!r.sku) return
      if (!skus.has(r.sku)) {
        skus.set(r.sku, {
          sku: r.sku,
          producto: r.nombre_producto,
          fabricante: r.fabricante,
        })
      }
    })

    const list = []
    // Primero: todos los SKUs del CSV (con o sin mapeo)
    skus.forEach((info, sku) => {
      const map = indexBySku.get(sku)
      list.push({
        sku,
        producto: map?.producto || info.producto,
        fabricante: map?.fabricante || info.fabricante,
        url: map?.url || '',
        url_image: map?.url_image || '',
        slug: map?.slug || '',
        actualizado: map?.actualizado || null,
        mapped: !!map,
        inCsv: true,
      })
    })
    // Después: mapeos huérfanos (en backend pero no en el CSV cargado)
    items.forEach((it) => {
      if (!skus.has(it.sku)) {
        list.push({ ...it, mapped: true, inCsv: false })
      }
    })
    return list
  }, [items, rows, indexBySku])

  const filtered = useMemo(() => {
    const q = search.trim().toLowerCase()
    return universe.filter((u) => {
      if (filter === 'mapped' && !u.mapped) return false
      if (filter === 'missing' && u.mapped) return false
      if (!q) return true
      return (
        u.sku?.toLowerCase().includes(q) ||
        u.producto?.toLowerCase().includes(q) ||
        u.fabricante?.toLowerCase().includes(q) ||
        u.url?.toLowerCase().includes(q) ||
        u.url_image?.toLowerCase().includes(q)
      )
    })
  }, [universe, filter, search])

  const counts = useMemo(() => {
    const total = universe.length
    const mapped = universe.filter((u) => u.mapped).length
    return { total, mapped, missing: total - mapped }
  }, [universe])

  const saveRow = async (row, patch) => {
    setSaving(true)
    try {
      const payload = {
        url: patch.url ?? row.url,
        url_image: patch.url_image ?? row.url_image,
        slug: patch.slug ?? row.slug,
        producto: patch.producto ?? row.producto,
        fabricante: patch.fabricante ?? row.fabricante,
      }
      await upsertUrlMapping(row.sku, payload)
      await refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  const removeRow = async (sku) => {
    if (!confirm(`¿Borrar el mapeo de ${sku}?`)) return
    setSaving(true)
    try {
      await deleteUrlMapping(sku)
      await refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  const saveDraft = async () => {
    if (!draft.sku || !draft.url) {
      setError('SKU y URL son obligatorios')
      return
    }
    setSaving(true)
    try {
      await upsertUrlMapping(draft.sku, draft)
      setDraft(empty)
      await refresh()
    } catch (e) {
      setError(e.message)
    } finally {
      setSaving(false)
    }
  }

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/40 p-4">
      <div className="bg-white rounded-2xl shadow-2xl w-full max-w-5xl max-h-[90vh] flex flex-col">
        {/* Header */}
        <div className="flex items-center justify-between px-6 py-4 border-b border-gray-100">
          <div className="flex items-center gap-3">
            <div className="w-9 h-9 rounded-xl bg-blue-50 text-blue-600 flex items-center justify-center">
              <Link2 size={18} />
            </div>
            <div>
              <h3 className="font-headline font-bold text-gray-900">Mapeo SKU → URL</h3>
              <p className="text-xs text-gray-500">
                {counts.mapped}/{counts.total} SKUs mapeados · {counts.missing} pendientes
              </p>
            </div>
          </div>
          <div className="flex items-center gap-2">
            <button
              onClick={refresh}
              className="p-2 hover:bg-gray-100 rounded-lg text-gray-500"
              title="Recargar desde backend"
            >
              <RefreshCw size={16} className={loading ? 'animate-spin' : ''} />
            </button>
            <button onClick={onClose} className="p-2 hover:bg-gray-100 rounded-lg text-gray-500">
              <X size={18} />
            </button>
          </div>
        </div>

        {/* Filtros */}
        <div className="flex items-center gap-3 px-6 py-3 border-b border-gray-100 bg-gray-50">
          <div className="relative flex-1">
            <Search size={14} className="absolute left-3 top-1/2 -translate-y-1/2 text-gray-400" />
            <input
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              placeholder="Buscar por SKU, producto, fabricante o URL..."
              className="pl-8 pr-3 py-2 text-sm bg-white border border-gray-200 rounded-xl w-full focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
          <div className="flex bg-white border border-gray-200 rounded-xl overflow-hidden text-xs font-medium">
            {[
              { k: 'all', label: 'Todos' },
              { k: 'mapped', label: 'Mapeados' },
              { k: 'missing', label: 'Pendientes' },
            ].map((opt) => (
              <button
                key={opt.k}
                onClick={() => setFilter(opt.k)}
                className={`px-3 py-2 ${
                  filter === opt.k ? 'bg-gray-900 text-white' : 'text-gray-600 hover:bg-gray-50'
                }`}
              >
                {opt.label}
              </button>
            ))}
          </div>
        </div>

        {/* Error global */}
        {error && (
          <div className="mx-6 mt-3 px-3 py-2 rounded-lg bg-red-50 text-red-700 text-xs flex items-center gap-2">
            <AlertTriangle size={14} />
            {error}
            <button onClick={() => setError(null)} className="ml-auto text-red-500 hover:underline">
              cerrar
            </button>
          </div>
        )}

        {/* Tabla */}
        <div className="flex-1 overflow-y-auto px-6 py-4 space-y-2">
          {loading ? (
            <div className="text-center py-10 text-gray-400 text-sm">Cargando mapeos...</div>
          ) : filtered.length === 0 ? (
            <div className="text-center py-10 text-gray-400 text-sm">Sin resultados</div>
          ) : (
            filtered.map((row) => (
              <UrlRow
                key={row.sku + (row.inCsv ? '' : ':orphan')}
                row={row}
                disabled={saving}
                onSave={(patch) => saveRow(row, patch)}
                onDelete={() => removeRow(row.sku)}
              />
            ))
          )}
        </div>

        {/* Agregar manual */}
        <div className="border-t border-gray-100 px-6 py-4 bg-gray-50 rounded-b-2xl">
          <p className="text-xs font-semibold text-gray-500 uppercase tracking-wider mb-2">
            Agregar mapeo manual
          </p>
          <div className="grid grid-cols-12 gap-2 items-center">
            <input
              value={draft.sku}
              onChange={(e) => setDraft({ ...draft, sku: e.target.value })}
              placeholder="SKU"
              className="col-span-2 px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <input
              value={draft.url}
              onChange={(e) => setDraft({ ...draft, url: e.target.value })}
              placeholder="https://www.lentesplus.com/lentes-de-contacto/..."
              className="col-span-4 px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <input
              value={draft.url_image}
              onChange={(e) => setDraft({ ...draft, url_image: e.target.value })}
              placeholder="URL de la imagen"
              className="col-span-3 px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <input
              value={draft.producto}
              onChange={(e) => setDraft({ ...draft, producto: e.target.value })}
              placeholder="Producto"
              className="col-span-2 px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
            <button
              onClick={saveDraft}
              disabled={saving || !draft.sku || !draft.url}
              className="col-span-1 flex items-center justify-center gap-1 px-3 py-2 text-xs font-semibold text-white bg-gray-900 rounded-lg hover:bg-gray-800 disabled:opacity-50"
            >
              <Plus size={12} />
              Add
            </button>
            <input
              value={draft.fabricante}
              onChange={(e) => setDraft({ ...draft, fabricante: e.target.value })}
              placeholder="Fabricante"
              className="col-span-12 px-3 py-2 text-sm bg-white border border-gray-200 rounded-lg focus:outline-none focus:ring-2 focus:ring-primary/20"
            />
          </div>
        </div>
      </div>
    </div>
  )
}

function UrlRow({ row, disabled, onSave, onDelete }) {
  const [editing, setEditing] = useState(false)
  const [url, setUrl] = useState(row.url || '')
  const [urlImage, setUrlImage] = useState(row.url_image || '')

  // Si la fila se actualiza desde fuera (otra fila guardada), sincronizar.
  useEffect(() => { setUrl(row.url || '') }, [row.url])
  useEffect(() => { setUrlImage(row.url_image || '') }, [row.url_image])

  return (
    <div
      className={`flex items-start gap-3 px-3 py-2 rounded-lg border ${
        row.mapped
          ? 'bg-white border-gray-200'
          : 'bg-amber-50 border-amber-200'
      }`}
    >
      {/* Thumbnail */}
      <ProductImage
        src={row.url_image}
        alt={row.producto || row.sku}
        size="sm"
        rounded="md"
      />

      <div className="w-28 shrink-0 pt-1">
        <p className="text-xs font-mono font-semibold text-gray-800 truncate" title={row.sku}>
          {row.sku}
        </p>
        {!row.inCsv && (
          <p className="text-[10px] text-gray-400 italic">no en CSV actual</p>
        )}
      </div>
      <div className="w-44 shrink-0 min-w-0 pt-1">
        <p className="text-xs font-semibold text-gray-700 truncate" title={row.producto}>
          {row.producto || <span className="text-gray-300 italic">sin nombre</span>}
        </p>
        <p className="text-[10px] text-gray-400 truncate">{row.fabricante}</p>
      </div>
      <div className="flex-1 min-w-0 space-y-1 pt-1">
        {editing ? (
          <>
            <input
              autoFocus
              value={url}
              onChange={(e) => setUrl(e.target.value)}
              placeholder="URL del producto: https://www.lentesplus.com/..."
              className="w-full px-2 py-1 text-xs bg-white border border-blue-300 rounded focus:outline-none focus:ring-1 focus:ring-blue-200"
            />
            <input
              value={urlImage}
              onChange={(e) => setUrlImage(e.target.value)}
              placeholder="URL de la imagen del producto"
              className="w-full px-2 py-1 text-xs bg-white border border-blue-200 rounded focus:outline-none focus:ring-1 focus:ring-blue-200"
            />
          </>
        ) : (
          <>
            <p className="text-xs text-gray-600 truncate" title={row.url}>
              {row.url || <span className="text-amber-600 italic">sin URL</span>}
            </p>
            <p className="text-[10px] text-gray-400 truncate flex items-center gap-1" title={row.url_image}>
              <ImageIcon size={10} />
              {row.url_image || <span className="italic text-gray-300">sin imagen</span>}
            </p>
          </>
        )}
      </div>
      <div className="flex items-center gap-1 shrink-0 pt-1">
        {row.url && !editing && (
          <a
            href={row.url}
            target="_blank"
            rel="noreferrer"
            className="p-1.5 text-gray-400 hover:text-gray-700"
            title="Abrir URL"
          >
            <ExternalLink size={12} />
          </a>
        )}
        {editing ? (
          <>
            <button
              onClick={() => { onSave({ url, url_image: urlImage }); setEditing(false) }}
              disabled={disabled}
              className="flex items-center gap-1 px-2 py-1 text-[10px] font-semibold text-white bg-emerald-600 rounded hover:bg-emerald-700"
            >
              <Save size={10} /> Guardar
            </button>
            <button
              onClick={() => { setUrl(row.url || ''); setUrlImage(row.url_image || ''); setEditing(false) }}
              className="px-2 py-1 text-[10px] font-medium text-gray-500 hover:text-gray-800"
            >
              Cancelar
            </button>
          </>
        ) : (
          <button
            onClick={() => setEditing(true)}
            className="px-2 py-1 text-[10px] font-medium text-blue-600 hover:bg-blue-50 rounded"
          >
            Editar
          </button>
        )}
        {row.mapped && (
          <button
            onClick={onDelete}
            disabled={disabled}
            className="p-1.5 text-gray-400 hover:text-red-600"
            title="Borrar mapeo"
          >
            <Trash2 size={12} />
          </button>
        )}
      </div>
    </div>
  )
}
