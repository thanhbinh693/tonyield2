/**
 * routes/admin.js
 * ───────────────
 * GET  /api/admin-config
 * POST /api/admin-config
 * POST /api/admin-plans
 * POST /api/admin-update-user
 *
 * All write operations require admin authentication.
 */

import { Router }                        from 'express'
import { db }                            from '../utils/db.js'
import { requireAuth, requireAdmin }     from '../middleware/auth.js'

const router = Router()

// ─── GET /api/admin-config ────────────────────────────────────────────────────
// Public read — frontend (anon key) fetches this to get current settings.

router.get('/config', async (req, res) => {
  try {
    const { data, error } = await db
      .from('admin_config').select('*').eq('id', 1).maybeSingle()

    if (error) return res.status(500).json({ error: error.message })
    if (!data)  return res.json(null)

    res.json({
      minWithdraw:     data.min_withdraw,
      referralRate:    data.referral_rate,
      maintenanceMode: data.maintenance_mode,
      adminWallet:     data.admin_wallet,
      adminIds:        data.admin_ids || [],
      botUsername:     data.bot_username || '',
      tonNetwork:      data.ton_network || 'testnet',
    })
  } catch (e) {
    console.error('[admin-config GET] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/admin-config ───────────────────────────────────────────────────

router.post('/config', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { config } = req.body
    if (!config) return res.status(400).json({ error: 'Missing config payload' })

    const { error } = await db.from('admin_config').upsert({
      id:               1,
      min_withdraw:     config.minWithdraw,
      referral_rate:    config.referralRate,
      maintenance_mode: config.maintenanceMode,
      admin_wallet:     config.adminWallet,
      admin_ids:        config.adminIds || [],
      bot_username:     config.botUsername || '',
      ton_network:      config.tonNetwork || 'testnet',
      updated_at:       new Date().toISOString(),
    }, { onConflict: 'id' })

    if (error) {
      console.error('[admin-config POST] db error:', error)
      return res.status(500).json({ error: error.message })
    }

    console.log(`[admin-config] saved by user ${req.userId}`)
    res.json({ success: true })
  } catch (e) {
    console.error('[admin-config POST] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/admin-plans ────────────────────────────────────────────────────

router.post('/plans', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { plans } = req.body
    if (!Array.isArray(plans)) return res.status(400).json({ error: 'Missing plans array' })

    const rows = plans.map(p => {
      const profitIntervalMinutes = p.profitIntervalMinutes
        || (p.profitIntervalMs      ? p.profitIntervalMs    / 60_000 : null)
        || (p.profitIntervalHours   ? p.profitIntervalHours * 60     : 1440)
      const profitIntervalMs = p.profitIntervalMs || profitIntervalMinutes * 60_000
      const durationUnit     = p.durationUnit || 'days'
      const durationMs       = p.durationMs
        || (durationUnit === 'hours' ? p.duration * 3_600_000 : p.duration * 86_400_000)

      return {
        id:                      p.id,
        name:                    p.name,
        tier:                    p.tier || 'Starter',
        min_amount:              p.min,
        max_amount:              p.max,
        rate:                    p.rate,
        duration:                p.duration,
        duration_unit:           durationUnit,
        duration_ms:             durationMs,
        profit_interval_minutes: profitIntervalMinutes,
        profit_interval_ms:      profitIntervalMs,
        profit_interval_hours:   p.profitIntervalHours || (profitIntervalMinutes / 60),
        active_days:             p.activeDays || [1, 2, 3, 4, 5],
        color:                   p.color,
        hot:                     p.hot || false,
        updated_at:              new Date().toISOString(),
      }
    })

    const { error } = await db.from('plans').upsert(rows, { onConflict: 'id' })
    if (error) {
      console.error('[admin-plans] db error:', error)
      return res.status(500).json({ error: error.message })
    }

    console.log(`[admin-plans] ${rows.length} plans saved by user ${req.userId}`)
    res.json({ success: true })
  } catch (e) {
    console.error('[admin-plans] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/admin-update-user ─────────────────────────────────────────────

router.post('/update-user', requireAuth, requireAdmin, async (req, res) => {
  try {
    const { targetUserId, updates } = req.body
    if (!targetUserId || !updates) {
      return res.status(400).json({ error: 'Missing targetUserId or updates' })
    }

    // Map camelCase updates → snake_case DB columns (whitelist only safe fields)
    const dbUpdates = {}
    if (updates.status    !== undefined) dbUpdates.status        = updates.status
    if (updates.balance   !== undefined) dbUpdates.balance       = Number(updates.balance)
    if (updates.total_deposit !== undefined) dbUpdates.total_deposit = Number(updates.total_deposit)
    dbUpdates.updated_at = new Date().toISOString()

    const { error } = await db
      .from('users').update(dbUpdates).eq('id', targetUserId)

    if (error) {
      console.error('[admin-update-user] db error:', error)
      return res.status(500).json({ error: error.message })
    }

    console.log(`[admin-update-user] user ${targetUserId} updated by admin ${req.userId}:`, dbUpdates)
    res.json({ success: true })
  } catch (e) {
    console.error('[admin-update-user] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
