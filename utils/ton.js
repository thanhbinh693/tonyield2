/**
 * utils/ton.js — TON wallet helpers
 * ──────────────────────────────────
 * Initialises admin wallet once and exposes sendTon().
 * Uses @ton/ton WalletContractV4 + @ton/crypto for key derivation.
 */

import { TonClient, WalletContractV4, internal } from '@ton/ton'
import { mnemonicToWalletKey }                    from '@ton/crypto'
import { Address }                                from '@ton/core'

const {
  ADMIN_MNEMONIC,
  TON_NETWORK   = 'mainnet',
  TON_API_KEY   = '',
} = process.env

const CONFIRM_TIMEOUT_MS = 90_000

// Endpoint
const endpoint = TON_NETWORK === 'testnet'
  ? 'https://testnet.toncenter.com/api/v2/jsonRPC'
  : 'https://toncenter.com/api/v2/jsonRPC'

export const tonClient = new TonClient({
  endpoint,
  ...(TON_API_KEY ? { apiKey: TON_API_KEY } : {}),
})

let adminWallet   = null
let adminKeyPair  = null
let adminAddress  = null

/**
 * Must be called once at startup before any sendTon().
 */
export async function initAdminWallet() {
  if (!ADMIN_MNEMONIC) throw new Error('ADMIN_MNEMONIC is not set')

  const words  = ADMIN_MNEMONIC.trim().split(/\s+/)
  adminKeyPair = await mnemonicToWalletKey(words)

  const contract = WalletContractV4.create({
    publicKey: adminKeyPair.publicKey,
    workchain: 0,
  })

  adminWallet  = tonClient.open(contract)
  adminAddress = contract.address.toString({
    bounceable: false,
    testOnly:   TON_NETWORK === 'testnet',
  })

  const balance = await withRetry(() => adminWallet.getBalance(), 'getBalance')
  console.log(`[TON] Admin wallet: ${adminAddress}`)
  console.log(`[TON] Balance:      ${Number(balance) / 1e9} TON`)
  console.log(`[TON] Network:      ${TON_NETWORK}`)
}

/**
 * Parse any TON address format → non-bounceable friendly string.
 * Returns null if address is invalid.
 */
export function parseAddress(raw) {
  if (!raw || typeof raw !== 'string' || !raw.trim()) return null
  try {
    return Address.parse(raw.trim()).toString({
      bounceable: false,
      urlSafe:    true,
      testOnly:   TON_NETWORK === 'testnet',
    })
  } catch (e) {
    console.warn(`[TON] Cannot parse address "${raw}": ${e.message}`)
    return null
  }
}

/**
 * Send TON from admin wallet to toAddress.
 * Waits for on-chain confirmation (seqno increment) up to CONFIRM_TIMEOUT_MS.
 *
 * @param {string} toAddress  Friendly TON address
 * @param {number} amountTon  Amount in TON (float)
 * @param {string} txId       Used in transfer comment for traceability
 */
export async function sendTon(toAddress, amountTon, txId) {
  if (!adminWallet || !adminKeyPair) {
    throw new Error('Admin wallet not initialised — call initAdminWallet() first')
  }

  const nanotons = BigInt(Math.round(amountTon * 1e9))
  const seqno    = await withRetry(() => adminWallet.getSeqno(), 'getSeqno')

  await withRetry(() => adminWallet.sendTransfer({
    secretKey: adminKeyPair.secretKey,
    seqno,
    messages: [
      internal({
        to:     toAddress,
        value:  nanotons,
        body:   `TonYield withdrawal ${txId}`,
        bounce: false,
      }),
    ],
    sendMode: 3,
  }), 'sendTransfer')

  // Wait for seqno to increment (confirms on-chain)
  const maxChecks = Math.ceil(CONFIRM_TIMEOUT_MS / 5_000)
  for (let i = 0; i < maxChecks; i++) {
    await sleep(5_000)
    try {
      if (await adminWallet.getSeqno() > seqno) return true
    } catch (e) {
      console.warn(`[TON] seqno check ${i + 1}: ${e.message}`)
    }
  }
  throw new Error(`Transaction timeout after ${CONFIRM_TIMEOUT_MS / 1_000}s`)
}

// ─── helpers ──────────────────────────────────────────────────────────────────

function sleep(ms) { return new Promise(r => setTimeout(r, ms)) }

export async function withRetry(fn, label, maxAttempts = 3) {
  let delay = 1_000
  for (let i = 0; i < maxAttempts; i++) {
    try { return await fn() } catch (e) {
      if (i === maxAttempts - 1) throw e
      console.warn(`[TON] ${label} attempt ${i + 1} failed: ${e.message}. Retrying in ${delay}ms...`)
      await sleep(delay)
      delay *= 2
    }
  }
}
