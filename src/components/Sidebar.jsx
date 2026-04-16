import { LayoutDashboard, BarChart2, LayoutGrid, Megaphone, Settings, Zap, Table2 } from 'lucide-react'

const navItems = [
  { id: 'dashboard',      icon: LayoutDashboard, label: 'Dashboard' },
  { id: 'analytics',      icon: BarChart2,       label: 'Analytics' },
  { id: 'home-slider',    icon: LayoutGrid,      label: 'Home Slider Info' },
  { id: 'campaigns',      icon: Megaphone,       label: 'Campaigns' },
  { id: 'raw-data',       icon: Table2,          label: 'All Raw Data' },
  { id: 'settings',       icon: Settings,        label: 'Settings' },
]

// Mapeo sidebar → activeView en App.jsx
const viewMap = {
  'dashboard':    'dashboard',
  'analytics':    'tracking',
  'home-slider':  'banner-builder',
  'campaigns':    'email-builder',
  'raw-data':     'raw-data',
  'settings':     'settings',
}

export default function Sidebar({ activeView, setActiveView }) {
  return (
    <aside className="w-56 min-h-screen flex flex-col" style={{ background: 'linear-gradient(180deg, #0A192F 0%, #0d2137 100%)' }}>
      {/* Brand */}
      <div className="px-5 pt-7 pb-6 border-b border-white/10">
        <div className="flex items-center gap-2.5 mb-1">
          <div className="w-7 h-7 rounded-lg bg-red-600 flex items-center justify-center">
            <Zap size={14} className="text-white" fill="white" />
          </div>
          <span className="text-white font-headline font-bold text-sm leading-tight">Rebates<br />Intelligence</span>
        </div>
        <p className="text-slate-500 text-xs mt-2 pl-9">LATAM Promo Optimizer</p>
      </div>

      {/* Nav */}
      <nav className="flex-1 px-3 py-5 space-y-1">
        {navItems.map(({ id, icon: Icon, label }) => (
          <button
            key={id}
            onClick={() => setActiveView(viewMap[id] || id)}
            className={`nav-item w-full text-left ${
              activeView === viewMap[id] ? 'active' : ''
            }`}
          >
            <Icon size={17} />
            <span>{label}</span>
          </button>
        ))}
      </nav>
    </aside>
  )
}
