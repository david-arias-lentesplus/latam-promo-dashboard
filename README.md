# Rebates Intelligence — LATAM Promo Dashboard

Dashboard para monitorear, comparar y activar promociones de lentes de
contacto en los mercados LATAM (CL, MX, CO, AR, BR).

## Stack

- **Vite + React 18** — UI
- **Tailwind CSS** — estilos
- **date-fns** — parseo y formateo de fechas
- **PapaParse** — parseo del CSV fuente
- **Lucide React** — iconografía

## Primeros pasos

```bash
npm install
npm run dev       # http://localhost:5173
npm run build     # genera dist/
```

## Estructura

```
src/
├── App.jsx                 # Shell + filtros globales (País, Rango)
├── components/
│   ├── Sidebar.jsx         # Nav lateral
│   ├── Header.jsx          # Barra superior (estado + alertas)
│   ├── Dashboard.jsx       # Global view (KPIs + ranking)
│   ├── TrackingTable.jsx   # Analytics + Begin Scrap
│   ├── EmailBuilder.jsx    # Campaigns (bestseller / banner fabricante)
│   ├── BannerBuilder.jsx   # Home Slider Info (grupos por laboratorio)
│   └── RawData.jsx         # All Raw Data (tabla + filtros)
├── hooks/
│   └── useRebatesData.js   # Carga CSV local → fallback proxy → fallback mock
├── utils/
│   ├── dateUtils.js        # parseDate, getPromoStatus, formatDate
│   ├── filterUtils.js      # filtros + parseCSVRow
│   └── scraper.js          # Scaffold del sistema de scraping
├── data/
│   └── mockData.js         # Demo data + constantes (PAISES, FABRICANTES)
public/
└── rebates.csv             # CSV fuente (Google Sheets export)
```

## Filtros globales

- **País** — pills en la barra superior (CL, MX, CO, AR, BR).
- **Rango** — fechas de inicio y fin; filtra las promociones cuyo periodo
  activo se intersecta con el rango elegido. **Aplica a todas las secciones.**

## Secciones

| Sección | Descripción |
| --- | --- |
| Dashboard | KPIs agregados, ranking de fabricantes, alertas accionables |
| Analytics | Reconciliación detallada + `Begin Scrap` (verifica si la promo está activa en el sitio web) |
| Home Slider Info | Promociones agrupadas por laboratorio con mínimo 4 productos — incluye "Texto Sugerido" |
| Campaigns | Bestseller (top 6 con fabricantes variados, J&J priorizado) o Banner Fabricante (agrupado por laboratorio) |
| All Raw Data | Tabla completa con filtros de País, Fabricante y Estado |

## Sistema de Scraping

Ver [`SCRAPING.md`](./SCRAPING.md) para la arquitectura completa. El módulo
`src/utils/scraper.js` expone `runScrape(rows, { mode })` con dos modos:

- `mock` — corre 100% en cliente, ideal para desarrollo.
- `remote` — llama `POST /api/scrap` (pendiente de backend).

## Subir a GitHub

Desde tu terminal local, en la carpeta del proyecto:

```bash
# 1. Si quieres empezar limpio (el .git actual puede tener locks):
rm -rf .git

# 2. Inicializar y hacer el primer commit
git init -b main
git add .
git commit -m "feat: initial dashboard with scraper scaffold"

# 3. Crear el repo vacío en github.com (UI web) — sin README/gitignore/license
#    para que no haya conflicto con lo que ya tienes localmente.

# 4. Conectar y subir (sustituye USER/REPO por los tuyos)
git remote add origin git@github.com:USER/REPO.git
git push -u origin main
```

Si prefieres usar `gh` (GitHub CLI) en tu Mac:

```bash
gh repo create latam-promo-dashboard --private --source=. --remote=origin --push
```

## Datos

El CSV fuente tiene las columnas: `Date Start`, `Date End`, `Activo a hoy`,
`Business Unit`, `SKU`, `Product Name`, `Tipo Campaña`, `Nombre Campaña`,
`Fabricante`, `Proveedor`, `Promocion marca`, `Qty Max promo`,
`Descuento marca`, `Descuento propio`, `Total descuentos`.

Si el CSV local falla, el hook intenta Google Sheets vía proxy de Vite
(`/sheet-csv` → definido en `vite.config.js`). Como último recurso usa
`src/data/mockData.js`.
