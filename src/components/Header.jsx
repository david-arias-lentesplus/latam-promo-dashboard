import { Bell, RefreshCw, Wifi, WifiOff } from 'lucide-react'
import { getAlerts } from '../utils/filterUtils'

export default function Header({ data, source, lastUpdated, onRefresh }) {
  const alerts = getAlerts(data)
  const expiringAlert = alerts.find(a => a.type === 'warning')
  const errorAlert = alerts.find(a => a.type === 'error')

  return (
    <header
      className="bg-white border-b border-gray-100 px-6 flex items-center justify-end sticky top-0 z-10"
      style={{ minHeight: 48 }}
    >
      <div className="flex items-center gap-2.5">
        {/* Data source indicator */}
        <div className={`flex items-center gap-1.5 text-xs px-2.5 py-1 rounded-full ${
          source !== 'mock' ? 'bg-emerald-50 text-emerald-700' : 'bg-amber-50 text-amber-700'
        }`}>
          {source !== 'mock' ? <Wifi size={11} /> : <WifiOff size={11} />}
          <span>{source === 'live' ? 'Live Data' : source === 'local' ? 'Local CSV' : 'Demo Data'}</span>
        </div>

        {/* Refresh */}
        <button
          onClick={onRefresh}
          className="p-1.5 text-gray-400 hover:text-gray-600 hover:bg-gray-100 rounded-lg transition-colors"
          title="Actualizar datos"
        >
          <RefreshCw size={14} />
        </button>

        {/* Alerts */}
        {expiringAlert && (
          <div className="flex items-center gap-1.5 text-xs bg-amber-50 text-amber-700 border border-amber-200 px-3 py-1.5 rounded-full font-medium">
            <span>⚠️</span>
            <span>{expiringAlert.message}</span>
          </div>
        )}
        {errorAlert && (
          <div className="flex items-center gap-1.5 text-xs bg-red-50 text-red-700 border border-red-200 px-3 py-1.5 rounded-full font-medium">
            <span>❌</span>
            <span>{errorAlert.message}</span>
          </div>
        )}

        {/* Bell */}
        <button className="relative p-1.5 text-gray-500 hover:text-gray-700 hover:bg-gray-100 rounded-lg transition-colors">
          <Bell size={17} />
          {alerts.length > 0 && (
            <span className="absolute -top-0.5 -right-0.5 w-4 h-4 bg-red-500 text-white text-[9px] font-bold rounded-full flex items-center justify-center">
              {alerts.length}
            </span>
          )}
        </button>
      </div>
    </header>
  )
}
