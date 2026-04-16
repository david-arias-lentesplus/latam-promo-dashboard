import 'dotenv/config'

export const config = {
  port:            parseInt(process.env.PORT || '4000', 10),
  mockMode:        String(process.env.MOCK_MODE || 'false').toLowerCase() === 'true',
  scrapeBaseUrl:   process.env.SCRAPE_BASE_URL || 'https://www.lentesplus.com',
  concurrency:     parseInt(process.env.SCRAPE_CONCURRENCY || '3', 10),
  navTimeout:      parseInt(process.env.SCRAPE_NAV_TIMEOUT || '30000', 10),
  corsOrigin:      process.env.CORS_ORIGIN || 'http://localhost:5173',
}

export default config
