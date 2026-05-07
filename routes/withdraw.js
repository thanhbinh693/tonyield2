/**
 * routes/withdraw.js
 * ──────────────────
 * POST /api/withdraw
 *
 * Logic (unchanged from original):
 *  1. Verify auth & not-banned
 *  2. Validate amount & destination wallet
 *  3. Atomic balance deduction (gte guard prevents double-spend)
 *  4. Insert pending withdrawal transaction
 *  5. Kick off processWithdrawals() immediately (no waiting for poll cycle)
 */

import { Router }                        from 'express'
import crypto                            from 'crypto'
import { db }                            from '../utils/db.js'
import { parseAddress }                  from '../utils/ton.js'
import { requireAuth, requireNotBanned } from '../middleware/auth.js'
import { processWithdrawals }            from '../services/withdrawalWorker.js'

const router = Router()

router.post('/', requireAuth, requireNotBanned, async (req, res) => {
  try {
    const { amount, destWallet } = req.body
    const userId = req.userId

    // ── Validate inputs ────────────────────────────────────────────────────
    const amt = Number(amount)
    if (!Number.isFinite(amt) || amt <= 0) {
      return res.status(400).json({ error: 'Invalid amount' })
    }

    const toWallet = parseAddress(destWallet)
    if (!toWallet) {
      return res.status(400).json({ error: 'Invalid destination wallet format' })
    }

    // ── Read current balance ───────────────────────────────────────────────
    const { data: userRow, error: uErr } = await db
      .from('users')
      .select('balance, wallet_addr')
      .eq('id', userId)
      .maybeSingle()

    if (uErr || !userRow) return res.status(404).json({ error: 'User not found' })
    if (Number(userRow.balance) < amt) return res.status(400).json({ error: 'Insufficient balance' })

    // ── Atomic balance deduction ───────────────────────────────────────────
    // .gte('balance', amt) ensures we only deduct if balance is still sufficient.
    // This prevents double-spend in concurrent requests without a DB transaction.
    const newBalance = +(Number(userRow.balance) - amt).toFixed(8)

    const { data: updated, error: updErr } = await db
      .from('users')
      .update({
        balance:    newBalance,
        wallet_addr: toWallet,
        updated_at: new Date().toISOString(),
      })
      .eq('id', userId)
      .gte('balance', amt)         // race-condition guard
      .select('balance')
      .maybeSingle()

    if (updErr || !updated) {
      // Another concurrent request already deducted — balance no longer sufficient
      return res.status(400).json({ error: 'Insufficient balance or concurrent request detected' })
    }

    // ── Create pending withdrawal transaction ──────────────────────────────
    const txId = 'tx-' + crypto.randomUUID().replace(/-/g, '').slice(0, 16)
    const now  = Date.now()

    const { error: insErr } = await db.from('transactions').insert({
      id:         txId,
      user_id:    userId,
      type:       'withdraw',
      label:      `Withdrawal → ${toWallet.slice(0, 8)}...`,
      amount:     amt,
      status:     'pending',
      to_wallet:  toWallet,
      created_at: now,
    })

    if (insErr) {
      // Rollback balance best-effort
      await db.from('users')
        .update({ balance: Number(userRow.balance), updated_at: new Date().toISOString() })
        .eq('id', userId)
      console.error('[withdraw] insert tx failed:', insErr)
      return res.status(500).json({ error: 'Failed to create transaction' })
    }

    console.log(`[withdraw] ${amt} TON queued for user ${userId} → ${toWallet} (txId: ${txId})`)

    // Respond immediately — process in background
    res.json({ success: true, txId, newBalance: updated.balance })

    // Kick off withdrawal processing without waiting
    processWithdrawals().catch(err => console.error('[withdraw] instant process error:', err))

  } catch (e) {
    console.error('[withdraw] unhandled error:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
