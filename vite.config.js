import { defineConfig } from 'vite'
import react from '@vitejs/plugin-react'

export default defineConfig({
  plugins: [react()],
  server: {
    proxy: {
      '/sheet-csv': {
        target: 'https://docs.google.com',
        changeOrigin: true,
        rewrite: () =>
          '/spreadsheets/d/e/2PACX-1vRpIGN1axSu5gjQy4cRJhYZlSMvtU1Me6sSZ1eDrvAZkgN7mDoOQDq13F6RFWZp_rH09JeLS7uVXBtL/pub?gid=0&single=true&output=csv',
      },
    },
  },
})
