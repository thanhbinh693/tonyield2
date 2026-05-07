/**
 * utils/db.js — Supabase client (service role)
 * ─────────────────────────────────────────────
 * Single shared client using SERVICE_ROLE_KEY so all backend
 * operations bypass RLS (frontend uses anon key, read-only).
 */

import { createClient } from '@supabase/supabase-js'

const {
  SUPABASE_URL,
  SUPABASE_SERVICE_KEY,
} = process.env

if (!SUPABASE_URL || !SUPABASE_SERVICE_KEY) {
  console.error('[FATAL] SUPABASE_URL and SUPABASE_SERVICE_KEY are required')
  process.exit(1)
}

export const db = createClient(SUPABASE_URL, SUPABASE_SERVICE_KEY)

/**
 * Throw if Supabase query returned an error.
 * @returns {any} data
 */
export function check({ data, error }, label = '') {
  if (error) {
    const err = new Error(`[DB] ${label}: ${error.message}`)
    err.code = error.code
    throw err
  }
  return data
}
