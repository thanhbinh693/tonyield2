/**
 * routes/deposit.js
 * ─────────────────
 * POST /api/deposit-wallet   — register on-chain deposit (TON wallet)
 * POST /api/deposit-reinvest — reinvest from in-app balance
 * POST /api/activate-investment
 * POST /api/collect-profit
 *
 * UI/UX & calculation logic are identical to the original.
 */

import { Router }                        from 'express'
import crypto                            from 'crypto'
import { db }                            from '../utils/db.js'
import { requireAuth, requireNotBanned } from '../middleware/auth.js'

const router = Router()

// ─── Helper: build investment row from plan ───────────────────────────────────

function buildInvRow(invId, userId, plan, amt, invoiceId, now) {
  const profitIntervalMs = plan.profit_interval_ms
    || (plan.profit_interval_minutes ? plan.profit_interval_minutes * 60_000 : 0)
    || 86_400_000
  const durationMs = plan.duration_ms
    || (plan.duration_unit === 'hours' ? plan.duration * 3_600_000 : plan.duration * 86_400_000)

  return {
    id:                      invId,
    user_id:                 userId,
    plan:                    plan.name,
    plan_color:              plan.color || 'gold',
    amount:                  amt,
    rate:                    Number(plan.rate),
    earned:                  0,
    days_total:              plan.duration,
    profit_interval_minutes: Math.round(profitIntervalMs / 60_000),
    profit_interval_ms:      profitIntervalMs,
    profit_interval_hours:   Math.round(profitIntervalMs / 3_600_000),
    active_days:             plan.active_days || [1, 2, 3, 4, 5],
    start_time:              now,
    end_time:                now + durationMs,
    next_profit_time:        now + profitIntervalMs,
    status:                  'active',
    activated:               true,
    invoice_id:              invoiceId || '',
    plan_id:                 Number(plan.id),
  }
}

// ─── Helper: auto referral commission on first deposit ───────────────────────

async function handleReferral(userId, depositAmt, now) {
  try {
    const { data: user } = await db
      .from('users').select('referred_by').eq('id', userId).maybeSingle()
    if (!user?.referred_by) return

    const { data: referrer } = await db
      .from('users').select('id').eq('referral_code', user.referred_by).maybeSingle()
    if (!referrer || Number(referrer.id) === Number(userId)) return

    // Only on the FIRST deposit
    const { count } = await db
      .from('transactions')
      .select('*', { count: 'exact', head: true })
      .eq('user_id', userId)
      .eq('type', 'deposit')

    if (count !== 1) return

    const { data: cfg } = await db
      .from('admin_config').select('referral_rate').eq('id', 1).maybeSingle()
    const rate       = Number(cfg?.referral_rate) || 5
    const commission = +(depositAmt * (rate / 100)).toFixed(2)
    if (commission <= 0) return

    const { data: refUser } = await db
      .from('users')
      .select('balance, referral_friends, referral_commission')
      .eq('id', referrer.id)
      .maybeSingle()
    if (!refUser) return

    await db.from('users').update({
      balance:             +((Number(refUser.balance) || 0) + commission).toFixed(2),
      referral_friends:    (refUser.referral_friends || 0) + 1,
      referral_commission: +((Number(refUser.referral_commission) || 0) + commission).toFixed(2),
      updated_at:          new Date().toISOString(),
    }).eq('id', referrer.id)

    await db.from('transactions').insert({
      id:         `ref-${referrer.id}-${now}`,
      user_id:    referrer.id,
      type:       'referral',
      label:      `Referral · @${userId}`,
      amount:     commission,
      status:     'completed',
      created_at: now,
    })

    console.log(`[deposit] referral +${commission} TON → user ${referrer.id}`)
  } catch (e) {
    console.warn('[deposit] handleReferral error:', e.message)
  }
}

// ─── POST /api/deposit-wallet ────────────────────────────────────────────────

router.post('/wallet', requireAuth, requireNotBanned, async (req, res) => {
  try {
    const { planId, amount, invoiceId } = req.body
    const userId = req.userId

    const amt = Number(amount)
    if (!amt || amt <= 0) return res.status(400).json({ error: 'Invalid amount' })

    const { data: plan, error: pErr } = await db
      .from('plans').select('*').eq('id', planId).maybeSingle()
    if (pErr || !plan) return res.status(404).json({ error: 'Plan not found' })

    const now = Date.now()

    // Update total_deposit
    const { data: user } = await db
      .from('users').select('total_deposit').eq('id', userId).maybeSingle()
    await db.from('users').update({
      total_deposit: Number(user?.total_deposit || 0) + amt,
      updated_at:    new Date().toISOString(),
    }).eq('id', userId)

    // Create deposit transaction
    const txId = `tx-${now}-${userId}`
    const { error: txErr } = await db.from('transactions').insert({
      id:         txId,
      user_id:    userId,
      type:       'deposit',
      label:      `Deposit · ${plan.name}`,
      amount:     amt,
      status:     'completed',
      invoice_id: invoiceId || `inv-${now}`,
      plan_id:    Number(planId),
      created_at: now,
    })
    if (txErr) { console.error('[deposit-wallet] tx:', txErr); throw txErr }

    // Create investment
    const invId  = `inv-${now}-${userId}`
    const invRow = buildInvRow(invId, userId, plan, amt, invoiceId, now)
    const { error: invErr } = await db.from('investments').insert(invRow)
    if (invErr) { console.error('[deposit-wallet] inv:', invErr); throw invErr }

    console.log(`[deposit-wallet] user ${userId}, plan ${planId}, amount ${amt} TON`)

    // Handle referral commission asynchronously
    handleReferral(userId, amt, now)

    res.json({ success: true })
  } catch (e) {
    console.error('[deposit-wallet] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/deposit-reinvest ──────────────────────────────────────────────

router.post('/reinvest', requireAuth, requireNotBanned, async (req, res) => {
  try {
    const { planId, amount } = req.body
    const userId = req.userId

    const amt = Number(amount)
    if (!amt || amt <= 0) return res.status(400).json({ error: 'Invalid amount' })

    // Fetch user
    const { data: user, error: uErr } = await db
      .from('users').select('balance, total_deposit').eq('id', userId).maybeSingle()
    if (uErr || !user) return res.status(404).json({ error: 'User not found' })
    if (Number(user.balance) < amt) return res.status(400).json({ error: 'Insufficient balance' })

    // Fetch plan
    const { data: plan, error: pErr } = await db
      .from('plans').select('*').eq('id', planId).maybeSingle()
    if (pErr || !plan) return res.status(404).json({ error: 'Plan not found' })

    const now      = Date.now()
    const newBal   = +(Number(user.balance) - amt).toFixed(8)
    const iid      = `inv-${userId}-${planId}-${now}`

    // Deduct balance & update total_deposit
    const { error: updErr } = await db.from('users').update({
      balance:       newBal,
      total_deposit: Number(user.total_deposit || 0) + amt,
      updated_at:    new Date().toISOString(),
    }).eq('id', userId)
    if (updErr) throw updErr

    // Create deposit transaction
    const txId = 'tx-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    const { error: txErr } = await db.from('transactions').insert({
      id:         txId,
      user_id:    userId,
      type:       'deposit',
      label:      `Reinvest · ${plan.name}`,
      amount:     amt,
      status:     'completed',
      invoice_id: iid,
      plan_id:    Number(planId),
      created_at: now,
    })
    if (txErr) throw txErr

    // Create investment
    const invId  = 'inv-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    const invRow = buildInvRow(invId, userId, plan, amt, iid, now)
    const { error: invErr } = await db.from('investments').insert(invRow)
    if (invErr) throw invErr

    console.log(`[deposit-reinvest] user ${userId}, plan ${planId}, amount ${amt} TON`)

    res.json({ success: true, newBalance: newBal })
  } catch (e) {
    console.error('[deposit-reinvest] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/activate-investment ───────────────────────────────────────────

router.post('/activate', requireAuth, requireNotBanned, async (req, res) => {
  try {
    const { invId } = req.body
    const userId    = req.userId

    if (!invId) return res.status(400).json({ error: 'Missing invId' })

    const { data: inv, error: iErr } = await db
      .from('investments')
      .select('*')
      .eq('id', invId)
      .eq('user_id', userId)
      .maybeSingle()

    if (iErr || !inv) return res.status(404).json({ error: 'Investment not found' })
    if (inv.activated)  return res.json({ success: true, alreadyActive: true })

    const now        = Date.now()
    const intervalMs = Number(inv.profit_interval_ms || 86_400_000)

    const { error: updErr } = await db.from('investments').update({
      activated:        true,
      next_profit_time: now + intervalMs,
    }).eq('id', invId)

    if (updErr) throw updErr

    console.log(`[activate] investment ${invId} activated by user ${userId}`)
    res.json({ success: true, nextProfitTime: now + intervalMs })
  } catch (e) {
    console.error('[activate-investment] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/collect-profit ─────────────────────────────────────────────────

router.post('/collect', requireAuth, requireNotBanned, async (req, res) => {
  try {
    const { invId } = req.body
    const userId    = req.userId

    const { data: inv, error: iErr } = await db
      .from('investments')
      .select('*')
      .eq('id', invId)
      .eq('user_id', userId)
      .maybeSingle()

    if (iErr || !inv) return res.status(404).json({ error: 'Investment not found' })

    const uncollected = Number(inv.earned) || 0
    if (uncollected <= 0) return res.status(400).json({ error: 'No profit to collect' })

    const now = Date.now()

    const { data: user } = await db
      .from('users').select('balance').eq('id', userId).maybeSingle()
    const newBalance = +(Number(user?.balance || 0) + uncollected).toFixed(8)

    await db.from('users').update({
      balance:    newBalance,
      updated_at: new Date().toISOString(),
    }).eq('id', userId)

    await db.from('transactions').insert({
      id:         `collect-${now}-${userId}`,
      user_id:    userId,
      type:       'profit',
      label:      `Profit collected · ${inv.plan || 'Plan'}`,
      amount:     uncollected,
      status:     'completed',
      created_at: now,
    })

    await db.from('investments').update({ earned: 0 }).eq('id', invId)

    console.log(`[collect-profit] user ${userId}, inv ${invId}, +${uncollected} TON`)
    res.json({ success: true, newBalance })
  } catch (e) {
    console.error('[collect-profit] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
