/**
 * routes/user.js
 * ──────────────
 * POST /api/sync               — save user profile (non-financial fields only)
 * POST /api/register           — create user on first open (with referral)
 * POST /api/referral-commission — credit commission to referrer
 */

import { Router }   from 'express'
import { db }       from '../utils/db.js'
import { requireAuth, requireNotBanned } from '../middleware/auth.js'

const router = Router()

// ─── POST /api/sync ──────────────────────────────────────────────────────────
// Only persists safe non-financial fields.
// Financial fields (balance, total_deposit, etc.) come ONLY from backend APIs.

router.post('/sync', requireAuth, async (req, res) => {
  try {
    const { bundle } = req.body
    const userId = req.userId

    if (!bundle?.user) return res.status(400).json({ error: 'Missing bundle.user' })
    if (Number(bundle.user.id) !== Number(userId)) {
      return res.status(403).json({ error: 'Unauthorized user ID' })
    }

    const id = Number(userId)
    const { user, referral = {} } = bundle

    // Read current DB state (financial fields are authoritative from DB)
    const { data: dbUser } = await db
      .from('users').select('*').eq('id', id).maybeSingle()

    const userRow = {
      id,
      username:            user?.username   || dbUser?.username    || '',
      first_name:          user?.firstName  || dbUser?.first_name  || '',
      wallet_addr:         user?.walletAddr || dbUser?.wallet_addr || '',
      join_date:           user?.joinDate   || dbUser?.join_date   || new Date().toISOString().split('T')[0],
      // Financial: always keep DB value — never trust frontend
      balance:             dbUser?.balance             ?? 0,
      total_deposit:       dbUser?.total_deposit       ?? 0,
      total_withdraw:      dbUser?.total_withdraw      ?? 0,
      today_profit:        dbUser?.today_profit        ?? 0,
      referrals:           dbUser?.referrals           ?? 0,
      status:              dbUser?.status              ?? 'active',
      referral_code:       dbUser?.referral_code       || referral?.code || `TON-${String(id).slice(-6)}`,
      referral_friends:    dbUser?.referral_friends    ?? 0,
      referral_commission: dbUser?.referral_commission ?? 0,
      updated_at:          new Date().toISOString(),
    }

    const { error } = await db.from('users').upsert(userRow, { onConflict: 'id' })
    if (error) {
      console.error('[sync] upsert error:', error)
      return res.status(500).json({ error: error.message })
    }

    res.json({ success: true })
  } catch (e) {
    console.error('[sync] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/register ──────────────────────────────────────────────────────

router.post('/register', requireAuth, async (req, res) => {
  try {
    const { telegramId, referredByCode } = req.body
    const userId = req.userId

    const id = Number(telegramId || userId)
    if (!id) return res.status(400).json({ error: 'Invalid telegramId' })
    if (id !== Number(userId)) {
      return res.status(403).json({ error: 'Unauthorized user ID' })
    }

    const row = {
      id,
      referral_code: `TON-${String(id).slice(-6)}`,
      join_date:     new Date().toISOString().split('T')[0],
    }
    if (referredByCode) row.referred_by = referredByCode

    // ignoreDuplicates = true → safe to call on every app open
    const { error } = await db
      .from('users')
      .upsert(row, { onConflict: 'id', ignoreDuplicates: true })

    if (error) {
      console.error('[register] upsert error:', error)
      return res.status(500).json({ error: error.message })
    }

    res.json({ success: true })
  } catch (e) {
    console.error('[register] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

// ─── POST /api/referral-commission ───────────────────────────────────────────

router.post('/referral-commission', requireAuth, requireNotBanned, async (req, res) => {
  try {
    const { referrerId, commission, inviteeUsername, inviteeId, now: timestamp } = req.body

    const rid = Number(referrerId)
    if (!rid || !commission) {
      return res.status(400).json({ error: 'Invalid referrerId or commission' })
    }

    const { data: ref, error: e1 } = await db
      .from('users')
      .select('balance, referral_friends, referral_commission')
      .eq('id', rid)
      .maybeSingle()

    if (e1 || !ref) return res.status(404).json({ error: 'Referrer not found' })

    const { error: e2 } = await db.from('users').update({
      balance:             +((Number(ref.balance) || 0) + Number(commission)).toFixed(2),
      referral_friends:    (ref.referral_friends || 0) + 1,
      referral_commission: +((Number(ref.referral_commission) || 0) + Number(commission)).toFixed(2),
      updated_at:          new Date().toISOString(),
    }).eq('id', rid)

    if (e2) {
      console.error('[referral-commission] update error:', e2)
      return res.status(500).json({ error: e2.message })
    }

    const ts = timestamp || Date.now()
    await db.from('transactions').insert({
      id:         `ref-${rid}-${ts}`,
      user_id:    rid,
      type:       'referral',
      label:      `Referral · @${inviteeUsername || inviteeId}`,
      amount:     Number(commission),
      status:     'completed',
      created_at: ts,
    })

    console.log(`[referral-commission] +${commission} TON → user ${rid}`)
    res.json({ success: true })
  } catch (e) {
    console.error('[referral-commission] unhandled:', e)
    res.status(500).json({ error: 'Internal server error' })
  }
})

export default router
