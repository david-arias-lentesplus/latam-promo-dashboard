import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      // Backend Express + Playwright (ver carpeta backend/).
      // Arrancar con: cd backend && npm run dev
      '/api': {
        target: 'http://localhost:4000',
        changeOrigin: true,
        // Si el backend está apagado, dejamos que el frontend reciba el
        // error y caiga al modo mock — sin reventar todo el dev server.
      },
      '/sheet-csv': {
        target: 'https://docs.google.com',
        changeOrigin: true,
        rewrite: () =>
          '/spreadsheets/d/e/2PACX-1vRpIGN1axSu5gjQy4cRJhYZlSMvtU1Me6sSZ1eDrvAZkgN7mDoOQDq13F6RFWZp_rH09JeLS7uVXBtL/pub?gid=0&single=true&output=csv',
      },
    },
  },
})
