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

  const { data: rows, error } = await supabaseAdmin
    .from('business_submissions')
    .select('id, email, business_name, listing_renewal_reminder_sent_at')
    .eq('status', 'approved')
    .gte('listing_renewal_reminder_sent_at', OFFLINE_NOTICE_FROM)
    .lt('listing_renewal_reminder_sent_at', OFFLINE_NOTICE_TO)
  if (error) return NextResponse.json({ error: error.message }, { status: 500 })

  const sent: string[] = []
  const failed: string[] = []
  for (const r of rows || []) {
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
      failed.push(r.business_name)
      await supabaseAdmin.from('business_submissions')
        .update({ listing_renewal_reminder_sent_at: r.listing_renewal_reminder_sent_at })
        .eq('id', r.id)
    }
    await new Promise(res => setTimeout(res, 550)) // stay inside Resend's 2 per second limit
  }

  return NextResponse.json({ ok: true, sent, failed })
}
