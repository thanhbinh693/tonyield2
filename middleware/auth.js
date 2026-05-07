/**
 * middleware/auth.js
 * ──────────────────
 * - verifyInitData(initData) → verified userId or null
 * - resolveUser(initData, bodyUserId) → { userId, authorized }
 * - requireAuth middleware: adds req.userId or 401
 * - requireAdmin middleware: checks admin_config.admin_ids or 403
 */

import crypto from 'crypto'
import { db }  from '../utils/db.js'

const BOT_TOKEN = process.env.BOT_TOKEN || ''
const INIT_DATA_MAX_AGE_SECONDS = Number(process.env.INIT_DATA_MAX_AGE_SECONDS) || 86_400

if (!BOT_TOKEN) {
  console.warn('[AUTH] BOT_TOKEN not set — initData verification bypassed (dev mode)')
}

// ─── Telegram initData HMAC verification ─────────────────────────────────────

/**
 * Verify Telegram WebApp initData using HMAC-SHA256.
 * Returns the verified Telegram userId (number) or null.
 */
export function verifyInitData(initData) {
  if (!BOT_TOKEN || !initData) return null
  try {
    const params    = new URLSearchParams(initData)
    const hash      = params.get('hash')
    if (!hash) return null

    params.delete('hash')
    const dataCheckString = Array.from(params.entries())
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([k, v]) => `${k}=${v}`)
      .join('\n')

    const secretKey     = crypto.createHmac('sha256', 'WebAppData').update(BOT_TOKEN).digest()
    const computedHash  = crypto.createHmac('sha256', secretKey).update(dataCheckString).digest('hex')

    const expected = Buffer.from(computedHash, 'hex')
    const actual = Buffer.from(hash, 'hex')
    if (expected.length !== actual.length || !crypto.timingSafeEqual(expected, actual)) {
      return null
    }

    const authDate = Number(params.get('auth_date') || 0)
    const ageSeconds = Math.floor(Date.now() / 1000) - authDate
    if (!authDate || ageSeconds < 0 || ageSeconds > INIT_DATA_MAX_AGE_SECONDS) {
      return null
    }

    const user = JSON.parse(params.get('user') || '{}')
    return user.id ? Number(user.id) : null
  } catch (e) {
    console.warn('[AUTH] verifyInitData error:', e.message)
    return null
  }
}

/**
 * Resolve userId from initData (verified) or bodyUserId (dev fallback).
 * Also tries to extract userId from raw initData even without BOT_TOKEN.
 */
export function resolveUser(initData, bodyUserId) {
  if (BOT_TOKEN && initData) {
    const verifiedId = verifyInitData(initData)
    if (!verifiedId) return { userId: null, authorized: false }
    return { userId: verifiedId, authorized: true }
  }

  // Dev fallback: trust bodyUserId or parse from raw initData
  let uid = bodyUserId ? Number(bodyUserId) : null
  if (initData) {
    try {
      const params = new URLSearchParams(initData)
      const user   = JSON.parse(params.get('user') || '{}')
      if (user?.id) uid = Number(user.id)
    } catch (_) {}
  }
  return { userId: uid, authorized: !!uid }
}

// ─── Express middleware ───────────────────────────────────────────────────────

/**
 * Attaches req.userId or responds 401.
 */
export function requireAuth(req, res, next) {
  const { initData, userId: bodyUserId } = req.body ?? {}
  const { userId, authorized } = resolveUser(initData, bodyUserId)
  if (!authorized || !userId) {
    return res.status(401).json({ error: 'Unauthorized' })
  }
  req.userId = userId
  next()
}

/**
 * Must come after requireAuth.
 * Checks admin_ids in admin_config; responds 403 if not admin.
 */
export async function requireAdmin(req, res, next) {
  try {
    const { data } = await db
      .from('admin_config')
      .select('admin_ids')
      .eq('id', 1)
      .maybeSingle()

    const adminIds = (data?.admin_ids || []).map(Number)
    if (!adminIds.includes(Number(req.userId))) {
      return res.status(403).json({ error: 'Forbidden: Admin only' })
    }
    next()
  } catch (e) {
    console.error('[requireAdmin]', e.message)
    res.status(500).json({ error: 'Internal server error' })
  }
}

/**
 * Checks if a given userId is banned; responds 403 if so.
 */
export async function requireNotBanned(req, res, next) {
  try {
    const { data } = await db
      .from('users')
      .select('status')
      .eq('id', req.userId)
      .maybeSingle()

    if (data?.status === 'banned') {
      return res.status(403).json({ error: 'User is banned' })
    }
    next()
  } catch (e) {
    console.error('[requireNotBanned]', e.message)
    res.status(500).json({ error: 'Internal server error' })
  }
}
