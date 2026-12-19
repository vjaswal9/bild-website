// One-off, December 2026. A renewal reminder went to 24 businesses on 18 Dec
// while the Business Directory was offline. This sends each of them a short
// "please ignore, no payment needed" notice.
//
//   npx tsx scripts/send-directory-offline-notice.mts            preview: lists recipients, writes the email to documents/, sends nothing
//   npx tsx scripts/send-directory-offline-notice.mts --send     sends, once per business, and records who was sent to
//
// Recipients: approved listings whose renewal reminder was sent on 18 Dec 2026.
// A log in scripts/.directory-offline-notice-sent.json stops anyone getting it twice.
import fs from 'fs'
const env = Object.fromEntries(fs.readFileSync(new URL('../.env.local', import.meta.url), 'utf8').split('\n')
  .filter(l => l.includes('=') && !l.trim().startsWith('#'))
  .map(l => [l.slice(0, l.indexOf('=')).trim(), l.slice(l.indexOf('=') + 1).trim().replace(/^["']|["']$/g, '')]))
for (const [k, v] of Object.entries(env)) process.env[k] ||= v as string

const send = process.argv.includes('--send')
if (!send) process.env.RESEND_API_KEY = '' // preview can never send

const { directoryOfflineNoticeHtml, sendDirectoryOfflineNotice, DIRECTORY_OFFLINE_NOTICE_SUBJECT } = await import('../src/lib/email')

const url = process.env.NEXT_PUBLIC_SUPABASE_URL!
const key = process.env.SUPABASE_SERVICE_KEY!
const res = await fetch(
  `${url}/rest/v1/business_submissions?select=id,business_name,email&status=eq.approved` +
  `&listing_renewal_reminder_sent_at=gte.2026-12-18T00:00:00Z&listing_renewal_reminder_sent_at=lt.2026-12-19T00:00:00Z&order=business_name`,
  { headers: { apikey: key, Authorization: `Bearer ${key}` } },
)
if (!res.ok) { console.error('Could not read listings:', res.status, await res.text()); process.exit(1) }
const rows: { id: string; business_name: string; email: string }[] = await res.json()

const logPath = new URL('./.directory-offline-notice-sent.json', import.meta.url)
const sent: Record<string, string> = fs.existsSync(logPath) ? JSON.parse(fs.readFileSync(logPath, 'utf8')) : {}

console.log(`Subject: ${DIRECTORY_OFFLINE_NOTICE_SUBJECT}`)
console.log(`${rows.length} business(es):`)
for (const r of rows) console.log(`  ${r.business_name}${sent[r.id] ? '  (already sent ' + sent[r.id] + ')' : ''}`)

if (!send) {
  const out = new URL('../../documents/directory-offline-notice-preview.html', import.meta.url)
  fs.writeFileSync(out, directoryOfflineNoticeHtml(rows[0]?.business_name || 'Your Business'))
  console.log(`\nPreview written to ${out.pathname}. Nothing was sent. Add --send to send.`)
  process.exit(0)
}

let n = 0
for (const r of rows) {
  if (sent[r.id] || !r.email) continue
  await sendDirectoryOfflineNotice({ to: r.email, businessName: r.business_name })
  sent[r.id] = new Date().toISOString()
  fs.writeFileSync(logPath, JSON.stringify(sent, null, 2))
  n++
  await new Promise(r => setTimeout(r, 600)) // stay well inside Resend's rate limit
}
console.log(`\nSent ${n}. Log: ${logPath.pathname}`)
