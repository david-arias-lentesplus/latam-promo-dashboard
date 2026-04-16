# Sistema de Scraping · Arquitectura

Este documento describe cómo el dashboard verificará que las promociones del
CSV estén efectivamente prendidas (o apagadas, o aún pendientes) en los
sitios de cada país.

El módulo front-end está en `src/utils/scraper.js` y hoy corre en modo `mock`.
Todo el código de UI (`TrackingTable.jsx`) ya consume ese módulo mediante
`runScrape(rows, { mode })`, por lo que el cambio a modo real será
transparente una vez el backend esté listo.

---

## 1 · Entradas: CSV → fila

Cada fila del CSV ya parseada tiene, como mínimo:

| Campo          | Uso                                        |
| -------------- | ------------------------------------------ |
| `pais`         | Decide el dominio (tienda por país).       |
| `fabricante`   | Elige el template específico si aplica.    |
| `sku`          | Placeholder `{sku}` en la URL destino.     |
| `fecha_inicio` | Determina si la promo debería estar ON.    |
| `fecha_fin`    | Determina si la promo debería haber caído. |
| `promocion_marca` | Tokens esperados (%, 2x1, gratis...).   |
| `total_descuento_colP` | Descuento esperado en %.           |

De estos derivamos dos cosas:

- **URL destino** vía `buildTargetURL(row)` usando el mapa `URL_TEMPLATES`.
- **Estado esperado** vía `getExpectedState(row)` → `should-be-on` /
  `should-be-off` / `not-yet`.

---

## 2 · Salida: Veredicto

```
{
  id, url, fetchedAt, httpStatus,
  expected: 'should-be-on' | 'should-be-off' | 'not-yet',
  found: { promoBadge, discountPct, copyMatch, priceCents },
  verdict: 'match-on' | 'match-off' | 'discrepancy-off'
         | 'discrepancy-on' | 'not-yet' | 'unknown',
  notes
}
```

`discrepancy-off` es el caso más crítico: CSV dice que la promo debería
estar activa hoy, pero el sitio no la muestra. Genera la alerta roja en
`TrackingTable` y se empuja a `Actionable Intelligence` en el dashboard.

---

## 3 · Pipeline

```
        ┌─────────────────┐
  CSV ──▶ buildTargetURL  │  →  /cl/producto/51ALAO103
        └────────┬────────┘
                 ▼
        ┌────────────────────┐
        │ POST /api/scrap    │  ← backend (Puppeteer / Cheerio)
        └────────┬───────────┘
                 ▼ HTML
        ┌────────────────────┐
        │ parseHTMLForPromo  │  busca badge / descuento / copy match
        └────────┬───────────┘
                 ▼
        ┌────────────────────┐
        │     classify       │  expected vs found → veredicto
        └────────┬───────────┘
                 ▼
           Verdict[] → UI
```

---

## 4 · Por qué el scrape vive en backend

Los sitios destino bloquean peticiones cross-origin del navegador (CORS).
Las tres opciones viables:

1. **Serverless + Cheerio** (ligero, suficiente para páginas SSR).
   Ej.: Cloudflare Workers, Vercel Edge Functions.
2. **Cloud Run + Puppeteer** (cuando la tienda renderiza con JS y hay
   que esperar al DOM hidratado).
3. **Cron + queue**: correr el scrape completo cada hora, persistir
   resultados en Redis/KV, y la UI sólo lee el caché. Evita picos.

El front hoy usa `mode: 'mock'`. Cuando el endpoint exista basta con
cambiar la llamada en `TrackingTable.jsx` → `runScrape(rows, { mode: 'remote' })`.

---

## 5 · Anti-bot y ética

- Respetar `robots.txt`. Si la tienda lo prohíbe, usar feeds oficiales
  (ej. Google Merchant, APIs de productos) antes que scrape.
- Incluir `User-Agent` honesto: `Rebates-Intelligence-Bot/1.0
  (contact@empresa.com)`.
- Throttling: no más de 1 req / 3 s por dominio.
- Cache: TTL 1 h; no re-scrapear la misma URL más seguido.
- Logs con `fetchedAt`, `httpStatus` y `duration_ms` para monitorear.

---

## 6 · Extensiones siguientes

- [ ] Endpoint `POST /api/scrap` real con Playwright.
- [ ] Persistir cada `Verdict` en una tabla `scrap_runs` para trending.
- [ ] Alerta por Slack/Email cuando `discrepancy-off > 0` en una
      corrida programada.
- [ ] Screenshots automáticos de cada discrepancia para auditoría.
- [ ] Mapear `URL_TEMPLATES` contra la lista real de retailers LATAM.
