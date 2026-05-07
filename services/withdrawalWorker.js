/**
 * services/withdrawalWorker.js
 * ─────────────────────────────
 * Processes pending withdrawal transactions by sending TON from the admin wallet.
 *
 * processWithdrawals() can be called:
 *   - On a timer (via startWithdrawalWorker)
 *   - Immediately when a withdrawal is submitted (from routes/withdraw.js)
 *
 * Each withdrawal goes through: pending → processing → completed|failed
 * Failed withdrawals are automatically refunded to user balance.
 */

import { db }          from '../utils/db.js'
import { sendTon, parseAddress } from '../utils/ton.js'

const MAX_BATCH_SIZE = 10

// ─── DB helpers ──────────────────────────────────────────────────────────────

async function fetchPending() {
  const { data, error } = await db
    .from('transactions')
    .select('*')
    .eq('type', 'withdraw')
    .eq('status', 'pending')
    .order('created_at', { ascending: true })
    .limit(MAX_BATCH_SIZE)

  if (error) {
    console.error('[withdrawalWorker] fetchPending error:', error.message)
    return []
  }
  return data || []
}

async function markProcessing(txId) {
  const { error } = await db
    .from('transactions')
    .update({ status: 'processing', updated_at: new Date().toISOString() })
    .eq('id', txId)
    .eq('status', 'pending')          // Only if still pending (idempotent guard)

  if (error) console.error(`[withdrawalWorker] markProcessing ${txId}:`, error.message)
  return !error
}

async function markCompleted(tx) {
  await db.from('transactions').update({
    status:     'completed',
    updated_at: new Date().toISOString(),
  }).eq('id', tx.id)

  // Update user's total_withdraw
  const { data: user } = await db
    .from('users').select('total_withdraw').eq('id', tx.user_id).maybeSingle()

  if (user) {
    await db.from('users').update({
      total_withdraw: +(Number(user.total_withdraw || 0) + Number(tx.amount)).toFixed(8),
      updated_at:     new Date().toISOString(),
    }).eq('id', tx.user_id)
  }

  console.log(`[withdrawalWorker] ✓ completed tx=${tx.id} user=${tx.user_id} amount=${tx.amount} TON`)
}

async function markFailed(txId, reason) {
  console.warn(`[withdrawalWorker] ✗ failed tx=${txId} reason=${reason}`)

  const { data: tx } = await db
    .from('transactions')
    .select('user_id, amount, status')
    .eq('id', txId)
    .maybeSingle()

  // Update tx status
  await db.from('transactions').update({
    status:     'failed',
    fail_reason: reason,
    updated_at: new Date().toISOString(),
  }).eq('id', txId)

  // Refund only if was pending or processing (prevent double refund)
  if (tx && ['pending', 'processing'].includes(tx.status)) {
    const { data: user } = await db
      .from('users').select('balance').eq('id', tx.user_id).maybeSingle()

    if (user) {
      const refunded = +(Number(user.balance) + Number(tx.amount)).toFixed(8)
      await db.from('users').update({
        balance:    refunded,
        updated_at: new Date().toISOString(),
      }).eq('id', tx.user_id)
      console.log(`[withdrawalWorker] refunded ${tx.amount} TON → user ${tx.user_id}`)
    }
  }
}

// ─── Main processing function ─────────────────────────────────────────────────

let processing = false   // Prevent concurrent runs

export async function processWithdrawals() {
  if (processing) return
  processing = true

  try {
    const pending = await fetchPending()
    if (pending.length === 0) return

    console.log(`[withdrawalWorker] processing ${pending.length} withdrawal(s)...`)

    for (const tx of pending) {
      // Mark as processing (idempotent — other processes won't pick it up)
      const claimed = await markProcessing(tx.id)
      if (!claimed) {
        console.log(`[withdrawalWorker] tx=${tx.id} already claimed by another process, skipping`)
        continue
      }

      const toWallet = parseAddress(tx.to_wallet)
      if (!toWallet) {
        await markFailed(tx.id, `Invalid destination address: ${tx.to_wallet}`)
        continue
      }

      try {
        await sendTon(toWallet, Number(tx.amount), tx.id)
        await markCompleted(tx)
      } catch (e) {
        console.error(`[withdrawalWorker] sendTon failed for tx=${tx.id}:`, e.message)
        await markFailed(tx.id, e.message || 'Unknown error')
      }
    }
  } finally {
    processing = false
  }
}

// ─── Start polling loop ───────────────────────────────────────────────────────

export function startWithdrawalWorker() {
  const interval = Number(process.env.POLL_INTERVAL_MS) || 15_000
  console.log(`[withdrawalWorker] started — polling every ${interval / 1000}s`)

  setInterval(() => {
    processWithdrawals().catch(e => console.error('[withdrawalWorker] poll error:', e))
  }, interval)

  // Also run immediately on start
  processWithdrawals().catch(e => console.error('[withdrawalWorker] startup error:', e))
}
