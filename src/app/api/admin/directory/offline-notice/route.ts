import { NextRequest, NextResponse } from 'next/server'
import { supabaseAdmin } from '@/lib/supabase-admin'
import { ADMIN_COOKIE, verifyAdminToken } from '@/lib/admin-auth'
import { sendDirectoryOfflineNotice } from '@/lib/email'
import { DIRECTORY_PUBLISHED } from '@/lib/launch'
import { OFFLINE_NOTICE_FROM, OFFLINE_NOTICE_TO } from '@/lib/directory-offline-notice'

export const dynamic = 'force-dynamic'
export const maxDuration = 60

// Admin only. Sends the "no payment needed" notice to every business still
// holding the 18 Dec renewal reminder (see lib/directory-offline-notice.ts).
//
// Each business is claimed before its email goes out: the reminder marker is
// cleared only where it is still set, so two clicks at once cannot both send
// to the same business. If the email fails the marker is put back, so a later
// click tries that business again.
export async function POST(req: NextRequest) {
  if (!(await verifyAdminToken(req.cookies.get(ADMIN_COOKIE)?.value))) {
    return NextResponse.json({ error: 'Unauthorised' }, { status: 401 })
  }
  if (DIRECTORY_PUBLISHED) {
    return NextResponse.json({ error: 'The directory is back online, so this notice no longer applies.' }, { status: 409 })
  }

  // Small batches: the live site gives each request 60 seconds, and one send
  // (claim, email, pause) takes a few seconds. The admin page keeps asking
  // until nothing is left. Businesses that failed earlier in this run are
  // passed back in `exclude` so a batch never retries them in a loop.
  const body = await req.json().catch(() => ({}))
  const exclude = new Set<string>(Array.isArray(body?.exclude) ? body.exclude.map(String) : [])
  const BATCH = 4
  const started = Date.now()

  const { data: rows, error } = await supabaseAdmin
    .from('business_submissions')
    .select('id, email, business_name, listing_renewal_reminder_sent_at')
    .eq('status', 'approved')
    .gte('listing_renewal_reminder_sent_at', OFFLINE_NOTICE_FROM)
    .lt('listing_renewal_reminder_sent_at', OFFLINE_NOTICE_TO)
    .order('business_name')
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const todo = (rows || []).filter(r => !exclude.has(r.id))
  const sent: string[] = []
  const failed: { id: string; name: string }[] = []
  let done = 0
  for (const r of todo) {
    if (done >= BATCH || Date.now() - started > 35_000) break
    done++
    const { data: claimed } = await supabaseAdmin
      .from('business_submissions')
      .update({ listing_renewal_reminder_sent_at: null })
      .eq('id', r.id)
      .eq('listing_renewal_reminder_sent_at', r.listing_renewal_reminder_sent_at)
      .select('id')
    if (!claimed || claimed.length === 0) continue // another click got there first

    const ok = r.email ? await sendDirectoryOfflineNotice({ to: r.email, businessName: r.business_name }) : false
    if (ok) {
      sent.push(r.business_name)
    } else {
      failed.push({ id: r.id, name: r.business_name })
      await supabaseAdmin.from('business_submissions')
        .update({ listing_renewal_reminder_sent_at: r.listing_renewal_reminder_sent_at })
        .eq('id', r.id)
    }
    await new Promise(res => setTimeout(res, 550)) // stay inside Resend's 2 per second limit
  }

  return NextResponse.json({ ok: true, sent, failed, remaining: Math.max(0, todo.length - done) })
}
