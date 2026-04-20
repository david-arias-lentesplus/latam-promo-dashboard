import { useCallback, useEffect, useState } from 'react'

// ---------------------------------------------------------------------------
// useScrapeStore
//
// Estado global del scraping, persistido en localStorage para que:
//   - Si el usuario cambia de pestaña (Analytics → Dashboard → Home Slider),
//     los veredictos siguen disponibles.
//   - Si refresca la página, el último scrape se recupera.
//
// No hay Context: todos los componentes suscriptos se rehidratan vía
// window event `scrape-store-update`. Sencillo y suficiente.
// ---------------------------------------------------------------------------

const STORAGE_KEY = 'scrape-store-v1'
const LOG_KEY     = 'scrape-log-v1'
const EVT         = 'scrape-store-update'

const loadJSON = (key, fallback) => {
  try {
    const raw = localStorage.getItem(key)
    if (!raw) return fallback
    return JSON.parse(raw)
  } catch { return fallback }
}

const saveJSON = (key, value) => {
  try {
    localStorage.setItem(key, JSON.stringify(value))
  } catch { /* storage full / disabled */ }
}

const emit = () => {
  try { window.dispatchEvent(new Event(EVT)) } catch { /* ssr */ }
}

// ---- API imperativa (usada por el runner del scrape y por hooks) ---------

export const getScrapeState = () => loadJSON(STORAGE_KEY, { verdicts: [], ranAt: null, summary: null })
export const getScrapeLog   = () => loadJSON(LOG_KEY, [])

export const setScrapeState = (next) => {
  saveJSON(STORAGE_KEY, next)
  emit()
}

export const clearScrapeState = () => {
  saveJSON(STORAGE_KEY, { verdicts: [], ranAt: null, summary: null })
  saveJSON(LOG_KEY, [])
  emit()
}

// Agrega una entrada al log (máx 500 líneas para no reventar storage).
export const appendScrapeLog = (entry) => {
  const cur = loadJSON(LOG_KEY, [])
  const next = [...cur, { ts: Date.now(), ...entry }].slice(-500)
  saveJSON(LOG_KEY, next)
  emit()
}

// Reemplaza el log completo (cuando llega de golpe del backend).
export const setScrapeLog = (log) => {
  saveJSON(LOG_KEY, Array.isArray(log) ? log.slice(-500) : [])
  emit()
}

// Merge de un veredicto individual (cuando se re-corre una sola fila).
export const upsertVerdict = (verdict) => {
  if (!verdict) return
  const cur = getScrapeState()
  const next = [...(cur.verdicts || [])]
  const idx = next.findIndex((v) => v.id === verdict.id || v.sku === verdict.sku)
  if (idx >= 0) next[idx] = verdict
  else next.push(verdict)
  setScrapeState({ ...cur, verdicts: next, ranAt: Date.now() })
}

// ---- Hook reactivo --------------------------------------------------------

export const useScrapeStore = () => {
  const [state, setState] = useState(() => getScrapeState())
  const [log,   setLog]   = useState(() => getScrapeLog())

  useEffect(() => {
    const onChange = () => {
      setState(getScrapeState())
      setLog(getScrapeLog())
    }
    window.addEventListener(EVT, onChange)
    window.addEventListener('storage', onChange) // cambios en otra pestaña
    return () => {
      window.removeEventListener(EVT, onChange)
      window.removeEventListener('storage', onChange)
    }
  }, [])

  return {
    verdicts: state.verdicts || [],
    ranAt:    state.ranAt || null,
    summary:  state.summary || null,
    log,
    setState: useCallback(setScrapeState, []),
    upsert:   useCallback(upsertVerdict, []),
    clear:    useCallback(clearScrapeState, []),
    appendLog: useCallback(appendScrapeLog, []),
    setLog:   useCallback(setScrapeLog, []),
  }
}

export default useScrapeStore
