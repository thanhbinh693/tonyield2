/**
 * server.js — TonYield Backend v2
 * ─────────────────────────────────────────────────────────────────────────────
 * Clean Express server with modular routes and background workers.
 *
 * Architecture:
 *   server.js               ← entry point (this file)
 *   routes/
 *     withdraw.js           ← POST /api/withdraw
 *     deposit.js            ← POST /api/deposit-wallet|reinvest|activate|collect
 *     user.js               ← POST /api/sync|register|referral-commission
 *     admin.js              ← GET|POST /api/admin-config|plans|update-user
 *   services/
 *     withdrawalWorker.js   ← processes pending withdrawals via TON wallet
 *     profitWorker.js       ← credits investment profits on schedule
 *   middleware/
 *     auth.js               ← requireAuth, requireAdmin, requireNotBanned
 *   utils/
 *     db.js                 ← Supabase service-role client
 *     ton.js                ← TON wallet send helpers
 *
 * Environment variables: see .env.example
 */

import 'dotenv/config'
import express              from 'express'
import cors                 from 'cors'

import { initAdminWallet }         from './utils/ton.js'
import { startWithdrawalWorker }   from './services/withdrawalWorker.js'
import { startProfitWorker }       from './services/profitWorker.js'

import withdrawRoute  from './routes/withdraw.js'
import depositRoute   from './routes/deposit.js'
import userRoute      from './routes/user.js'
import adminRoute     from './routes/admin.js'

// ─── Config ───────────────────────────────────────────────────────────────────

const PORT            = process.env.PORT || 3001
const ALLOWED_ORIGINS = (process.env.ALLOWED_ORIGINS || '')
  .split(',')
  .map(s => s.trim().replace(/\/+$/, ''))
  .filter(Boolean)

// ─── Express setup ────────────────────────────────────────────────────────────

const app = express()

app.use(cors({
  origin: (origin, cb) => {
    const normalizedOrigin = origin?.replace(/\/+$/, '')
    if (!origin || ALLOWED_ORIGINS.length === 0 || ALLOWED_ORIGINS.includes(normalizedOrigin)) {
      cb(null, true)
    } else {
      cb(new Error(`CORS blocked: ${origin}`))
    }
  },
  methods:      ['GET', 'POST'],
  allowedHeaders: ['Content-Type'],
}))

app.use(express.json({ limit: '1mb' }))

// ─── Health check ────────────────────────────────────────────────────────────

app.get('/api/health', (_req, res) => {
  res.json({ status: 'ok', ts: Date.now() })
})

// ─── Routes ───────────────────────────────────────────────────────────────────

app.use('/api/withdraw', withdrawRoute)

app.use('/api/deposit-wallet',      (req, res, next) => { req.url = '/wallet';   depositRoute(req, res, next) })
app.use('/api/deposit-reinvest',    (req, res, next) => { req.url = '/reinvest'; depositRoute(req, res, next) })
app.use('/api/activate-investment', (req, res, next) => { req.url = '/activate'; depositRoute(req, res, next) })
app.use('/api/collect-profit',      (req, res, next) => { req.url = '/collect';  depositRoute(req, res, next) })

app.use('/api/sync',                (req, res, next) => { req.url = '/sync';               userRoute(req, res, next) })
app.use('/api/register',            (req, res, next) => { req.url = '/register';            userRoute(req, res, next) })
app.use('/api/referral-commission', (req, res, next) => { req.url = '/referral-commission'; userRoute(req, res, next) })

app.use('/api/admin-config',      (req, res, next) => { req.url = '/config';      adminRoute(req, res, next) })
app.use('/api/admin-plans',       (req, res, next) => { req.url = '/plans';       adminRoute(req, res, next) })
app.use('/api/admin-update-user', (req, res, next) => { req.url = '/update-user'; adminRoute(req, res, next) })

// ─── 404 fallback ─────────────────────────────────────────────────────────────

app.use((req, res) => {
  res.status(404).json({ error: `Route not found: ${req.method} ${req.path}` })
})

// ─── Global error handler ─────────────────────────────────────────────────────

app.use((err, _req, res, _next) => {
  console.error('[server] unhandled error:', err)
  res.status(500).json({ error: 'Internal server error' })
})

// ─── Startup ──────────────────────────────────────────────────────────────────

async function start() {
  console.log('═══════════════════════════════════════')
  console.log('  TonYield Backend v2')
  console.log('═══════════════════════════════════════')

  // 1. Initialise TON admin wallet
  await initAdminWallet()

  // 2. Start background workers
  startWithdrawalWorker()
  startProfitWorker()

  // 3. Start HTTP server
  app.listen(PORT, () => {
    console.log(`[server] listening on port ${PORT}`)
    if (ALLOWED_ORIGINS.length > 0) {
      console.log(`[server] CORS allowed origins: ${ALLOWED_ORIGINS.join(', ')}`)
    } else {
      console.warn('[server] CORS: all origins allowed (set ALLOWED_ORIGINS in .env for production)')
    }
  })
}

start().catch(err => {
  console.error('[FATAL] startup failed:', err)
  process.exit(1)
})
