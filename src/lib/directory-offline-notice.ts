// One-off, December 2026. On 18 Dec the renewal reminder job emailed businesses
// a pay link while the Business Directory was offline. These are the
// businesses that still need the "no payment needed" notice: their reminder
// marker is still set from that day. Sending the notice clears the marker (the
// reminder is withdrawn), which is also what stops anyone getting it twice.
export const OFFLINE_NOTICE_FROM = '2026-12-18T00:00:00Z'
export const OFFLINE_NOTICE_TO = '2026-12-19T00:00:00Z'

export function needsOfflineNotice(s: { status?: string | null; listing_renewal_reminder_sent_at?: string | null }): boolean {
  const t = s.listing_renewal_reminder_sent_at
  return s.status === 'approved' && !!t && t >= OFFLINE_NOTICE_FROM && t < OFFLINE_NOTICE_TO
}
