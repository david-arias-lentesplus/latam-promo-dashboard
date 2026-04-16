# Rebates Intelligence — LATAM Promo Dashboard

Monorepo para monitorear, comparar y verificar promociones de lentes de
contacto en mercados LATAM (CL, MX, CO, AR, BR), comparando el CSV maestro
contra lo que realmente está publicado en `lentesplus.com`.

## Estructura del repo

```
.
├── frontend/         Vite + React 18 + Tailwind (UI del dashboard)
└── backend/          Node + Express + Playwright (scraper API)
```

Cada carpeta tiene su propio `package.json`, `node_modules` y `README.md`.
Se desarrollan y arrancan de forma independiente.

## Quickstart (dos terminales)

```bash
# Terminal 1 — backend (Playwright + Express en :4000)
cd backend
npm install              # incluye Chromium (postinstall)
cp .env.example .env
npm run dev

# Terminal 2 — frontend (Vite en :5173)
cd frontend
npm install
npm run dev
```

Vite proxea `/api` → `http://localhost:4000`, así que el frontend habla con
el backend sin tocar CORS desde el navegador.

> Si el backend está apagado, el frontend cae a un modo `mock` y la pill
> de estado en Analytics dice **Backend offline**. La UI sigue siendo
> usable, simplemente los veredictos son simulados.

## Frontend

Stack:
- Vite + React 18, Tailwind CSS, date-fns, PapaParse, Lucide React.

Secciones:

| Sección | Descripción |
| --- | --- |
| Dashboard | KPIs agregados, ranking de fabricantes, alertas accionables |
| Analytics | Reconciliación detallada + `Begin Scrap` (verifica las promos contra lentesplus.com) y `Mapeo de URLs` |
| Home Slider Info | Promos agrupadas por laboratorio (mín. 4 productos) |
| Campaigns | Bestseller (top 6 con fabricantes variados, J&J priorizado) o Banner Fabricante |
| All Raw Data | Tabla completa con filtros País, Fabricante y Estado |

Filtros globales en el header: **País** (pills) y **Rango** (fechas), que
se aplican a todas las secciones.

Más detalles en [`frontend/README.md`](./frontend/README.md) (si existe) o
inspecciona `frontend/src/`.

## Backend

API Express que orquesta scrapes con Playwright headless contra
`lentesplus.com`. El sitio es una SPA React con prerender, así que un
fetch plano no sirve — el scraper espera la hidratación antes de
extraer precios, badges y banners.

Rutas principales:

```
GET    /api/health                 ping + modo (mock/live)
POST   /api/scrap/run              corre un batch (rows del CSV)
POST   /api/scrap/single           verifica una sola fila
GET    /api/urls                   lista mapeos SKU → URL
PUT    /api/urls/:sku              upsert
DELETE /api/urls/:sku              borrar
POST   /api/urls/bulk              upsert masivo
```

Veredictos generados por `classifier.js`:

| Veredicto | Severidad | Significado |
| --- | --- | --- |
| `active` | ok | Promo encontrada y coincide con el CSV |
| `discount-mismatch` | warn | Hay descuento pero el % no coincide |
| `missing` | error | El sitio no muestra ningún indicador de promo |
| `out-of-stock` | warn | Producto agotado |
| `no-url` | warn | No hay URL mapeada para ese SKU |
| `guess-url` | warn | URL adivinada por slug — falta validación humana |
| `page-error` | error | 404 / timeout / fallo de carga |

Más detalle en [`backend/README.md`](./backend/README.md).

## Mapeo SKU → URL

`lentesplus.com` no usa SKUs en sus URLs (utiliza slugs SEO como
`acuvue-oasys-1-day`). El backend mantiene un mapeo persistente en
`backend/data/product-urls.json`:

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

Se administra desde el panel **Analytics → Mapeo de URLs**, que muestra
todos los SKUs del CSV indicando cuáles ya están mapeados (verde) y
cuáles están pendientes (ámbar). También se puede editar a mano el JSON
o usar la API.

## Datos

El CSV fuente vive en `frontend/public/rebates.csv` y tiene las columnas:
`Date Start`, `Date End`, `Activo a hoy`, `Business Unit`, `SKU`,
`Product Name`, `Tipo Campaña`, `Nombre Campaña`, `Fabricante`,
`Proveedor`, `Promocion marca`, `Qty Max promo`, `Descuento marca`,
`Descuento propio`, `Total descuentos`.

Si el CSV local falla, el hook intenta Google Sheets vía proxy de Vite
(`/sheet-csv` → definido en `frontend/vite.config.js`). Como último
recurso usa `frontend/src/data/mockData.js`.

## Subir a GitHub

Desde tu Mac, dentro de la carpeta del proyecto:

```bash
# 1. Empezar limpio (el .git de la sesión Cowork puede tener locks)
rm -rf .git

# 2. Inicializar y hacer el primer commit
git init -b main
git add .
git commit -m "feat: initial monorepo (frontend + backend Playwright scraper)"

# 3. Crear el repo en github.com (UI web), sin README/license/gitignore
#    para que no haya conflicto con lo que ya tienes.

# 4. Conectar y subir (sustituye USER/REPO)
git remote add origin git@github.com:USER/REPO.git
git push -u origin main
```

Con GitHub CLI:

```bash
gh repo create latam-promo-dashboard --private --source=. --remote=origin --push
```

## Scripts útiles

```bash
# Frontend
cd frontend
npm run dev              # http://localhost:5173
npm run build            # genera dist/

# Backend
cd backend
npm run dev              # http://localhost:4000 (--watch)
npm start                # producción

# Backend en modo mock (sin Chromium)
MOCK_MODE=true npm run dev
```
