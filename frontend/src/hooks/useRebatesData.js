import { useState, useEffect } from 'react'
import Papa from 'papaparse'
import { mockData } from '../data/mockData'
import { parseCSVRow } from '../utils/filterUtils'

// Estrategia de carga (en orden de prioridad):
// 1. /rebates.csv — archivo local en /public, siempre disponible, sin CORS
// 2. /sheet-csv   — proxy de Vite hacia Google Sheets (dev), sin CORS
// 3. mockData     — 10 registros de demo como último recurso

const LOCAL_CSV  = '/rebates.csv'
const PROXY_CSV  = '/sheet-csv'

const parseText = (text) => {
  return new Promise((resolve, reject) => {
    Papa.parse(text, {
      header: true,
      skipEmptyLines: true,
      complete: (results) => {
        const parsed = results.data
          .map((row, i) => parseCSVRow(row, i))
          .filter(row => row.pais && row.nombre_producto)
        resolve(parsed)
      },
      error: reject,
    })
  })
}

const tryFetch = async (url) => {
  const res = await fetch(url)
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`)
  return res.text()
}

export const useRebatesData = () => {
  const [data, setData]                   = useState([])
  const [loading, setLoading]             = useState(true)
  const [loadingProgress, setLoadingProgress] = useState(0)
  const [loadingStatus, setLoadingStatus] = useState('Iniciando...')
  const [error, setError]                 = useState(null)
  const [lastUpdated, setLastUpdated]     = useState(null)
  const [source, setSource]               = useState('mock')

  const fetchCSV = async () => {
    setLoading(true)
    setError(null)

    // ── Intento 1: archivo local /public/rebates.csv ──────────────────────
    try {
      setLoadingProgress(10)
      setLoadingStatus('Cargando archivo local...')
      const text = await tryFetch(LOCAL_CSV)

      setLoadingProgress(55)
      setLoadingStatus('Procesando registros...')
      const parsed = await parseText(text)

      if (parsed.length > 0) {
        setLoadingProgress(100)
        setLoadingStatus(`${parsed.length.toLocaleString()} registros cargados`)
        setData(parsed)
        setSource('local')
        setLastUpdated(new Date())
        setTimeout(() => setLoading(false), 350)
        return
      }
    } catch (e) {
      console.warn('[rebates] Local CSV failed:', e.message)
    }

    // ── Intento 2: proxy Vite → Google Sheets ────────────────────────────
    try {
      setLoadingProgress(30)
      setLoadingStatus('Conectando con Google Sheets...')
      const text = await tryFetch(PROXY_CSV)

      setLoadingProgress(70)
      setLoadingStatus('Procesando registros...')
      const parsed = await parseText(text)

      if (parsed.length > 0) {
        setLoadingProgress(100)
        setLoadingStatus(`${parsed.length.toLocaleString()} registros cargados`)
        setData(parsed)
        setSource('live')
        setLastUpdated(new Date())
        setTimeout(() => setLoading(false), 350)
        return
      }
    } catch (e) {
      console.warn('[rebates] Proxy CSV failed:', e.message)
      setError(e.message)
    }

    // ── Intento 3: datos de demo ──────────────────────────────────────────
    setLoadingProgress(100)
    setLoadingStatus('Usando datos de demostración')
    setData(mockData)
    setSource('mock')
    setLastUpdated(new Date())
    setTimeout(() => setLoading(false), 350)
  }

  useEffect(() => { fetchCSV() }, [])

  return { data, loading, loadingProgress, loadingStatus, error, lastUpdated, source, refetch: fetchCSV }
}
