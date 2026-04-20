import { useState, useEffect } from 'react'
import Papa from 'papaparse'
import { mockData } from '../data/mockData'
import { parseCSVRow } from '../utils/filterUtils'

// ---------------------------------------------------------------------------
// useRebatesData
//
// Estrategia de carga (en orden de prioridad):
//
//   1. /drive-csv      — Archivo CSV "original" del usuario en Google Drive
//                        (file id 1fs86vREGrlU3KNqYPWKw8-qnthNFWoQU).
//                        Es la fuente de verdad; cambia seguido. Se busca
//                        primero tanto en el primer load como en cada
//                        refetch para que Home Slider / Dashboard siempre
//                        muestren lo más actual.
//   2. /api/rebates-csv — Proxy del backend (para prod, donde no hay Vite
//                        dev-proxy). Apunta al mismo Drive file.
//   3. /rebates.csv    — Copia local publicada en /public. Sirve cuando
//                        no hay red / Drive está caído.
//   4. /sheet-csv      — Proxy legacy hacia una hoja de Google Sheets.
//   5. mockData        — Datos demo como último recurso.
//
// Cada intento agrega `?t=<timestamp>` para bypasear caches agresivos del
// navegador + `cache: 'no-store'` por si el Service Worker estuviera en
// medio.
// ---------------------------------------------------------------------------

const DRIVE_CSV    = '/drive-csv'
const BACKEND_CSV  = '/api/rebates-csv'
const LOCAL_CSV    = '/rebates.csv'
const SHEET_CSV    = '/sheet-csv'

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
  const bust = (url.includes('?') ? '&' : '?') + 't=' + Date.now()
  const res = await fetch(url + bust, { cache: 'no-store' })
  if (!res.ok) throw new Error(`HTTP ${res.status} — ${url}`)
  const text = await res.text()
  // Drive a veces responde una página HTML de "confirm download" si el
  // archivo no es público; detectamos ese caso y lo tratamos como error.
  if (/^\s*<!doctype html/i.test(text) || /^\s*<html/i.test(text)) {
    throw new Error(`La respuesta de ${url} parece HTML, no CSV`)
  }
  return text
}

export const useRebatesData = () => {
  const [data, setData]                   = useState([])
  const [loading, setLoading]             = useState(true)
  const [loadingProgress, setLoadingProgress] = useState(0)
  const [loadingStatus, setLoadingStatus] = useState('Iniciando...')
  const [error, setError]                 = useState(null)
  const [lastUpdated, setLastUpdated]     = useState(null)
  const [source, setSource]               = useState('mock')

  const applyParsed = (parsed, srcLabel) => {
    setLoadingProgress(100)
    setLoadingStatus(`${parsed.length.toLocaleString()} registros cargados`)
    setData(parsed)
    setSource(srcLabel)
    setLastUpdated(new Date())
    setTimeout(() => setLoading(false), 350)
  }

  const fetchCSV = async () => {
    setLoading(true)
    setError(null)

    // Orden de intentos con etiquetas legibles para los logs y el progreso.
    const attempts = [
      { url: DRIVE_CSV,   label: 'Drive original', source: 'drive',   progress: 20 },
      { url: BACKEND_CSV, label: 'Backend proxy',  source: 'backend', progress: 35 },
      { url: LOCAL_CSV,   label: 'Archivo local',  source: 'local',   progress: 55 },
      { url: SHEET_CSV,   label: 'Google Sheets',  source: 'live',    progress: 70 },
    ]

    for (const a of attempts) {
      try {
        setLoadingProgress(a.progress)
        setLoadingStatus(`Cargando ${a.label}...`)
        const text = await tryFetch(a.url)

        setLoadingProgress(Math.min(90, a.progress + 25))
        setLoadingStatus('Procesando registros...')
        const parsed = await parseText(text)

        if (parsed.length > 0) {
          applyParsed(parsed, a.source)
          return
        }
      } catch (e) {
        console.warn(`[rebates] ${a.label} falló:`, e.message)
        setError((prev) => prev || e.message)
      }
    }

    // Último recurso: datos de demo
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
