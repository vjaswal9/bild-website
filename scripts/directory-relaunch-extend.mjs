// Gives every directory listing back the paid time it lost while the Business
// Directory was offline. Run it on relaunch day, BEFORE setting
// DIRECTORY_PUBLISHED back to true (src/lib/launch.ts).
//
//   node scripts/directory-relaunch-extend.mjs            preview only, writes nothing
//   node scripts/directory-relaunch-extend.mjs --apply    writes the new dates
//
// Rule ("stop the clock"): a listing that still had paid time left on the day
// the directory went offline keeps that time. Its paid-until date (and its
// Featured paid-until date, if any) moves forward by the number of days the
// directory was offline. The renewal reminder markers are cleared so the
// normal 14 day / 1 day reminders work again for the new dates.
//
// Skipped: listings that are not approved, listings delisted for any reason
// (a paused listing gets its time back when it is resumed; an expired document
// is not affected by the directory being offline), and dates that had already
// run out before the directory went offline.
import fs from 'fs'

const OFFLINE_SINCE = '2026-10-18' // keep in step with DIRECTORY_OFFLINE_SINCE in src/lib/launch.ts

const env = Object.fromEntries(
  fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')
    .filter(l => l.includes('=') && !l.trim().startsWith('#'))
    .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]),
)
const url = env.NEXT_PUBLIC_SUPABASE_URL
const key = env.SUPABASE_SERVICE_KEY
if (!url || !key) { console.error('Missing Supabase settings in .env.local'); process.exit(1) }
const headers = { apikey: key, Authorization: `Bearer ${key}`, 'Content-Type': 'application/json' }

const apply = process.argv.includes('--apply')
const start = Date.parse(`${OFFLINE_SINCE}T00:00:00+04:00`) // midnight UAE
const now = Date.now()
const creditMs = Math.max(0, now - start)
const creditDays = Math.round(creditMs / 86400000)

const res = await fetch(`${url}/rest/v1/business_submissions?select=id,business_name,listing_paid_until,featured_paid_until,listing_fee_exempt,delisted_at&status=eq.approved`, { headers })
if (!res.ok) { console.error('Could not read listings:', res.status, await res.text()); process.exit(1) }
const rows = await res.json()

const shift = iso => {
  if (!iso) return null
  const t = Date.parse(iso)
  if (!Number.isFinite(t) || t <= start) return null // had already run out before going offline
  return new Date(t + creditMs).toISOString()
}

console.log(`Directory offline since ${OFFLINE_SINCE}: giving back ${creditDays} days. ${apply ? 'APPLYING' : 'PREVIEW ONLY (add --apply to write)'}\n`)
let changed = 0, skipped = 0
for (const r of rows) {
  if (r.delisted_at) { skipped++; console.log(`skip  ${r.business_name} (delisted)`); continue }
  const patch = {}
  const newListing = r.listing_fee_exempt ? null : shift(r.listing_paid_until)
  const newFeatured = shift(r.featured_paid_until)
  if (newListing) {
    patch.listing_paid_until = newListing
    patch.listing_renewal_reminder_sent_at = null
    patch.listing_final_reminder_sent_at = null
  }
  if (newFeatured) {
    patch.featured_paid_until = newFeatured
    patch.featured_renewal_reminder_sent_at = null
    patch.featured_final_reminder_sent_at = null
  }
  if (!Object.keys(patch).length) { skipped++; continue }
  changed++
  console.log(`${apply ? 'write' : 'would'} ${r.business_name}: listing ${r.listing_paid_until?.slice(0, 10) ?? '-'} -> ${newListing?.slice(0, 10) ?? 'unchanged'}, featured ${r.featured_paid_until?.slice(0, 10) ?? '-'} -> ${newFeatured?.slice(0, 10) ?? 'unchanged'}`)
  if (apply) {
    const w = await fetch(`${url}/rest/v1/business_submissions?id=eq.${r.id}`, { method: 'PATCH', headers, body: JSON.stringify(patch) })
    if (!w.ok) { console.error(`  FAILED: ${w.status} ${await w.text()}`); process.exit(1) }
  }
}
console.log(`\n${changed} listing(s) ${apply ? 'updated' : 'would be updated'}, ${skipped} skipped.`)
