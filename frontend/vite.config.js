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
      // ────────────────────────────────────────────────────────────────────
      // Google Drive — archivo CSV "original" del usuario.
      //   File ID: 1fs86vREGrlU3KNqYPWKw8-qnthNFWoQU
      //   El endpoint usercontent.google.com sirve binarios sin la
      //   confirmación de virus scan (para archivos chicos públicos).
      //   Si Drive responde con un 302 a otra URL, followRedirects lo
      //   resuelve sólo.
      // ────────────────────────────────────────────────────────────────────
      '/drive-csv': {
        target: 'https://drive.usercontent.google.com',
        changeOrigin: true,
        followRedirects: true,
        rewrite: () =>
          '/download?id=1fs86vREGrlU3KNqYPWKw8-qnthNFWoQU&export=download',
      },
    },
  },
})
