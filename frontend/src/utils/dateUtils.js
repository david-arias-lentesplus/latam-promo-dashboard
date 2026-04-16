import { parseISO, isAfter, isBefore, addDays, format, isValid } from 'date-fns'
import { es } from 'date-fns/locale'

export const today = () => new Date()

export const parseDate = (dateStr) => {
  if (!dateStr) return null
  // Handle JS Date toString format: "Mon Jun 01 2026 00:00:00 GMT-0500 (Colombia Standard Time)"
  if (dateStr.includes('GMT')) {
    const d = new Date(dateStr)
    return isValid(d) ? d : null
  }
  // Handle ISO format: "2026-04-01"
  const d = parseISO(dateStr)
  return isValid(d) ? d : null
}

export const getPromoStatus = (fechaInicio, fechaFin) => {
  const now = today()
  const inicio = parseDate(fechaInicio)
  const fin = parseDate(fechaFin)

  if (!inicio || !fin) return 'sin-fecha'

  const tomorrow = addDays(now, 1)
  const in3Days = addDays(now, 3)

  if (isAfter(now, fin)) return 'expirado'
  if (isBefore(now, inicio)) return 'pendiente'

  // Active - check if expiring soon
  if (isBefore(fin, in3Days)) return 'expira-pronto'
  return 'activo'
}

export const formatDate = (dateStr) => {
  const d = parseDate(dateStr)
  if (!d) return '—'
  return format(d, 'dd MMM yyyy', { locale: es })
}

export const isExpiringTomorrow = (fechaFin) => {
  const fin = parseDate(fechaFin)
  if (!fin) return false
  const tomorrow = addDays(today(), 1)
  const dayAfter = addDays(today(), 2)
  return isAfter(fin, today()) && isBefore(fin, dayAfter)
}

export const getStatusConfig = (status) => {
  const configs = {
    'activo': {
      label: 'Activo',
      className: 'badge-active',
      dot: 'bg-emerald-500',
    },
    'expira-pronto': {
      label: 'Expira Pronto',
      className: 'badge-expiring',
      dot: 'bg-amber-500',
    },
    'expirado': {
      label: 'Expirado',
      className: 'badge-inactive',
      dot: 'bg-gray-400',
    },
    'pendiente': {
      label: 'Pendiente',
      className: 'badge-inactive',
      dot: 'bg-blue-400',
    },
    'sin-fecha': {
      label: 'Sin fecha',
      className: 'badge-inactive',
      dot: 'bg-gray-300',
    },
  }
  return configs[status] || configs['sin-fecha']
}
