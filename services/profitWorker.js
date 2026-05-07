/**
 * services/profitWorker.js
 * ─────────────────────────
 * Background worker: ticks through active investments and credits profit.
 *
 * Logic (identical to original):
 *   - Rate = X% of principal per interval (NOT per day)
 *   - Active days: only credit on days listed in active_days
 *   - On completion: credit final profit + return principal to balance
 *   - Inserts profit/return transactions in Supabase
 */

import { db } from '../utils/db.js'

export async function processProfits() {
  try {
    const now = Date.now()

    // Fetch active, activated investments whose next_profit_time has passed
    const { data: invs, error } = await db
      .from('investments')
      .select('*')
      .eq('status', 'active')
      .eq('activated', true)
      .lte('next_profit_time', now)

    if (error) { console.error('[profitWorker] fetch error:', error.message); return }
    if (!invs || invs.length === 0) return

    console.log(`[profitWorker] processing ${invs.length} investment(s)...`)

    for (const inv of invs) {
      try {
        await processSingleInvestment(inv, now)
      } catch (e) {
        console.error(`[profitWorker] error on inv=${inv.id}:`, e.message)
      }
    }
  } catch (e) {
    console.error('[profitWorker] unhandled:', e)
  }
}

async function processSingleInvestment(inv, now) {
  const activeDays   = inv.active_days || [1, 2, 3, 4, 5]
  const today        = new Date().getDay()
  const isActiveDay  = activeDays.includes(today)
  const isCompleted  = now >= inv.end_time
  const intervalMs   = Number(inv.profit_interval_ms || 86_400_000)
  const profitPerInt = +(parseFloat(inv.amount) * (Number(inv.rate) / 100)).toFixed(8)

  // ── Investment completed ───────────────────────────────────────────────────
  if (isCompleted) {
    // Credit all accrued profit, the final tick, and return principal.
    const principal    = parseFloat(inv.amount)
    const accrued      = Number(inv.earned) || 0
    const finalProfit  = isActiveDay ? profitPerInt : 0
    const totalProfit  = +(accrued + finalProfit).toFixed(8)
    const totalPayout  = +(totalProfit + principal).toFixed(8)
    const newEarned    = 0   // reset after completion

    // Update investment status
    await db.from('investments').update({
      status: 'completed',
      earned: newEarned,
    }).eq('id', inv.id)

    // Credit user balance
    const { data: user } = await db
      .from('users').select('balance').eq('id', inv.user_id).maybeSingle()
    if (user) {
      await db.from('users').update({
        balance:    +(Number(user.balance) + totalPayout).toFixed(8),
        updated_at: new Date().toISOString(),
      }).eq('id', inv.user_id)
    }

    // Insert profit transaction + principal return transaction
    const txBase = { user_id: inv.user_id, status: 'completed', created_at: now, plan_id: inv.plan_id }
    const transactions = [
      {
        id:     `ret-${inv.id}-${now}`,
        type:   'deposit',
        label:  `Principal returned · ${inv.plan}`,
        amount: principal,
        ...txBase,
      },
    ]
    if (totalProfit > 0) {
      transactions.unshift({
        id:     `prf-${inv.id}-${now}`,
        type:   'profit',
        label:  `Profit · ${inv.plan}`,
        amount: totalProfit,
        ...txBase,
      })
    }
    await db.from('transactions').insert(transactions)

    console.log(`[profitWorker] ✓ completed inv=${inv.id} profit=${totalProfit} principal=${principal}`)
    return
  }

  // ── Profit tick ───────────────────────────────────────────────────────────
  // Advance nextProfitTime regardless of active day
  const nextProfitTime = inv.next_profit_time + intervalMs

  if (isActiveDay) {
    // Credit profit
    const newEarned = +((Number(inv.earned) || 0) + profitPerInt).toFixed(8)

    await db.from('investments').update({
      earned:           newEarned,
      next_profit_time: nextProfitTime,
    }).eq('id', inv.id)

    const { data: user } = await db
      .from('users')
      .select('today_profit')
      .eq('id', inv.user_id)
      .maybeSingle()

    if (user) {
      await db.from('users').update({
        today_profit: +(Number(user.today_profit || 0) + profitPerInt).toFixed(8),
        updated_at:  new Date().toISOString(),
      }).eq('id', inv.user_id)
    }

    await db.from('transactions').insert({
      id:         `prf-${inv.id}-${now}`,
      user_id:    inv.user_id,
      type:       'profit',
      label:      `Profit · ${inv.plan}`,
      amount:     profitPerInt,
      status:     'completed',
      created_at: now,
      plan_id:    inv.plan_id,
    })

    console.log(`[profitWorker] ✓ profit inv=${inv.id} +${profitPerInt} TON user=${inv.user_id}`)
  } else {
    // Skip profit on inactive day — just advance the timer
    await db.from('investments').update({
      next_profit_time: nextProfitTime,
    }).eq('id', inv.id)
    console.log(`[profitWorker] skipped inv=${inv.id} (inactive day ${today})`)
  }
}

// ─── Start polling loop ───────────────────────────────────────────────────────

export function startProfitWorker() {
  const interval = Number(process.env.PROFIT_INTERVAL_MS) || 60_000
  console.log(`[profitWorker] started — ticking every ${interval / 1000}s`)

  setInterval(() => {
    processProfits().catch(e => console.error('[profitWorker] tick error:', e))
  }, interval)

  // Immediate first run
  processProfits().catch(e => console.error('[profitWorker] startup error:', e))
}
