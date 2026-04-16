# Backend — Scraper API (Playwright + Express)

API que verifica si las promociones del CSV están activas en lentesplus.com.
Usa Playwright porque el sitio es una SPA React con prerender — un fetch
plano devolvería el skeleton vacío.

## Setup

```bash
cd backend
npm install              # también instala Chromium (postinstall)
cp .env.example .env     # ajusta los valores si hace falta
npm run dev              # http://localhost:4000
```

Si el `postinstall` no descargó Chromium (por ejemplo en CI con caché),
puedes forzarlo con:

```bash
npx playwright install chromium
```

En Linux puede que necesites también las libs del sistema:

```bash
npx playwright install-deps chromium
```

## Variables de entorno (`.env`)

| Variable | Default | Descripción |
| --- | --- | --- |
| `PORT` | `4000` | Puerto HTTP del API |
| `MOCK_MODE` | `false` | Si `true`, devuelve resultados sintéticos sin abrir el navegador |
| `SCRAPE_BASE_URL` | `https://www.lentesplus.com` | Base del sitio a scrapear |
| `SCRAPE_CONCURRENCY` | `3` | Páginas en paralelo (Chromium pesa) |
| `SCRAPE_NAV_TIMEOUT` | `30000` | Timeout por página (ms) |
| `CORS_ORIGIN` | `http://localhost:5173` | Origen permitido (frontend Vite) |

## Endpoints

```
GET    /api/health                 → ping y estado del modo
POST   /api/scrap/run              → batch desde el CSV
POST   /api/scrap/single           → una sola fila
GET    /api/urls                   → lista todos los mapeos SKU → URL
GET    /api/urls/:sku              → mapeo individual
PUT    /api/urls/:sku              → upsert (body: {url, slug?, producto?, fabricante?})
POST   /api/urls/bulk              → upsert masivo
DELETE /api/urls/:sku              → borrar mapeo
```

### Ejemplo: correr un batch

```bash
curl -X POST http://localhost:4000/api/scrap/run \
  -H 'content-type: application/json' \
  -d '{
    "rows": [
      { "sku":"ACU-OAS-1D-30","nombre_producto":"Acuvue Oasys 1-Day","fabricante":"Johnson & Johnson","promocion_marca":"20% off","total_descuentos":"20%" }
    ]
  }'
```

Respuesta (recortada):

```json
{
  "mode": "live",
  "summary": { "total": 1, "ok": 1, "warn": 0, "error": 0, "counts": { "active": 1, ... } },
  "results": [
    {
      "row": { ... },
      "urlInfo": { "url": "https://www.lentesplus.com/...", "source": "manual" },
      "scrape": { "ok": true, "data": { "priceNow": 79900, "priceWas": 99900, ... } },
      "verdict": { "verdict": "active", "severity": "ok", "reasons": [...] }
    }
  ]
}
```

## Mapeo de URLs (SKU → URL SEO)

El sitio no usa SKUs en sus URLs — usa slugs como
`acuvue-oasys-1-day` por temas de SEO. Por eso necesitamos un mapeo
manual en `data/product-urls.json`. Formato:

```json
{
  "ACU-OAS-1D-30": {
    "url": "https://www.lentesplus.com/lentes-de-contacto/acuvue-oasys-1-day",
    "slug": "acuvue-oasys-1-day",
    "producto": "Acuvue Oasys 1-Day",
    "fabricante": "Johnson & Johnson",
    "actualizado": "2026-04-16T00:00:00Z"
  }
}
```

Puedes editarlo a mano o usar la API (`PUT /api/urls/:sku`) o el panel
del frontend (`Analytics → Mapeo de URLs`). Si una fila del CSV no
tiene mapeo, el resolver intenta un slug "guess" basado en el nombre y
lo marca como `source: "guess"` para que la UI lo señale como
pendiente de validación humana.

## Modo mock

Para desarrollar la UI sin esperar a Chromium, exporta:

```bash
MOCK_MODE=true npm run dev
```

El servidor entonces devuelve veredictos con una distribución realista
(70% active, 10% mismatch, 10% missing, 5% out-of-stock, 5% error) sin
abrir el navegador.

## Cómo funciona el scrape de la SPA

1. Lanza Chromium headless (singleton, reutilizado entre requests).
2. Abre una pestaña, bloquea analytics/ads para acelerar.
3. `goto(url, { waitUntil: 'domcontentloaded' })`.
4. Espera el primer selector de hidratación (`h1`, precio, badge, etc.).
5. Settle delay de 800ms para que React termine los re-renders.
6. Espera `networkidle` (con timeout corto) para xhrs colgados.
7. Extrae el snapshot con `page.evaluate(extractPagePromo)`.
8. Cierra la pestaña, devuelve los datos.

El `classifier.js` luego compara el snapshot con la fila del CSV para
producir uno de los veredictos: `active`, `discount-mismatch`,
`missing`, `out-of-stock`, `no-url`, `guess-url`, `page-error`.
