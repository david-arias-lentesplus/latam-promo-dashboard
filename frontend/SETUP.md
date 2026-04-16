# LATAM Promo Optimizer Dashboard — Setup

## 1. Instalar dependencias (en tu Mac)

```bash
cd latam-promo-dashboard
npm install
```

## 2. Correr en desarrollo

```bash
npm run dev
```

Abre http://localhost:5173 en tu navegador.

## 3. Build para producción

```bash
npm run build
```

## 4. Deploy en Netlify vía GitHub

```bash
# Inicializar git
git init
git add .
git commit -m "feat: LATAM Promo Optimizer Dashboard inicial"

# Crear repo en GitHub (requiere GitHub CLI)
gh repo create latam-promo-dashboard --public --push --source=.

# En Netlify:
# 1. New site from Git → conecta tu repo
# 2. Build command: npm run build
# 3. Publish directory: dist
# 4. Deploy!
```

## Estructura del proyecto

```
src/
├── components/
│   ├── Sidebar.jsx       — Navegación lateral
│   ├── Header.jsx        — Header con tabs y alertas
│   ├── Dashboard.jsx     — Vista Global (KPIs + Brand Ranking)
│   ├── TrackingTable.jsx — Tracking Status LATAM
│   ├── EmailBuilder.jsx  — Generador de Campañas (grid 2x3)
│   └── BannerBuilder.jsx — Banner/Slider Builder
├── data/
│   └── mockData.js       — Datos de prueba + URL del CSV
├── hooks/
│   └── useRebatesData.js — Hook para cargar CSV en tiempo real
└── utils/
    ├── dateUtils.js      — Manejo de fechas y estados
    └── filterUtils.js    — Filtros y rankings
```

## Datos en tiempo real

La app intenta cargar el CSV desde Google Sheets al iniciar.
Si falla (CORS u otro error), usa los datos de mockData.js.
El indicador "Live Data" / "Demo Data" en el header lo muestra.
