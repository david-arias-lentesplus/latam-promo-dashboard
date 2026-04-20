import { useState } from 'react'
import { Image as ImageIcon } from 'lucide-react'

// ---------------------------------------------------------------------------
// ProductImage — Thumbnail con fallback a un icono cuando:
//   1) no hay url_image en la fila (SKU sin mapear), o
//   2) la imagen remota falla al cargar.
//
// Props:
//   src:      string con la URL (puede ser '' o undefined)
//   alt:      string con el nombre del producto (requerido para a11y)
//   size:     'xs' | 'sm' | 'md' | 'lg' (default 'sm')
//   rounded:  'md' | 'lg' | 'xl' (default 'lg')
//   className opcional para overrides
// ---------------------------------------------------------------------------

const SIZE_MAP = {
  xs: 'w-7 h-7',
  sm: 'w-10 h-10',
  md: 'w-14 h-14',
  lg: 'w-20 h-20',
  xl: 'w-28 h-28',
}

const RADIUS_MAP = {
  md: 'rounded-md',
  lg: 'rounded-lg',
  xl: 'rounded-xl',
  '2xl': 'rounded-2xl',
}

const ICON_SIZE = { xs: 11, sm: 14, md: 18, lg: 24, xl: 30 }

export default function ProductImage({
  src,
  alt = '',
  size = 'sm',
  rounded = 'lg',
  className = '',
  fallbackBg = '#0A192F',
}) {
  const [broken, setBroken] = useState(false)
  const dims = SIZE_MAP[size] || SIZE_MAP.sm
  const r    = RADIUS_MAP[rounded] || RADIUS_MAP.lg
  const hasImg = !!src && !broken

  return (
    <div
      className={`${dims} ${r} overflow-hidden flex items-center justify-center shrink-0 ${className}`}
      style={hasImg ? { background: '#fff', border: '1px solid #e5e7eb' } : { background: fallbackBg }}
      title={alt || undefined}
    >
      {hasImg ? (
        <img
          src={src}
          alt={alt}
          loading="lazy"
          className="w-full h-full object-contain"
          onError={() => setBroken(true)}
        />
      ) : (
        <ImageIcon size={ICON_SIZE[size] || 14} className="text-white opacity-80" />
      )}
    </div>
  )
}
