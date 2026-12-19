'use client'

import { useState } from 'react'
import { useRouter } from 'next/navigation'
import { AlertTriangle, Loader2, Send, CheckCircle } from 'lucide-react'

// One-off panel on the admin Directory page: sends the "no payment needed"
// notice to the businesses that got a renewal reminder on 18 Dec 2026 while
// the directory was offline. Disappears once everyone has been sent it.
export default function DirectoryOfflineNotice({ businesses }: { businesses: string[] }) {
  const router = useRouter()
  const [busy, setBusy] = useState(false)
  const [result, setResult] = useState<{ sent: string[]; failed: string[] } | null>(null)
  const [error, setError] = useState('')
  const [progress, setProgress] = useState(0)

  if (businesses.length === 0 && !result) return null

  async function send() {
    if (!confirm(`Send the "No payment needed" email to ${businesses.length} business${businesses.length === 1 ? '' : 'es'} now?`)) return
    setBusy(true); setError('')
    const sent: string[] = []
    const failed: { id: string; name: string }[] = []
    try {
      // The server sends a few at a time; keep asking until nothing is left.
      for (let round = 0; round < 50; round++) {
        const res = await fetch('/api/admin/directory/offline-notice', {
          method: 'POST',
          headers: { 'Content-Type': 'application/json' },
          body: JSON.stringify({ exclude: failed.map(f => f.id) }),
        })
        const data = await res.json().catch(() => ({}))
        if (!res.ok) throw new Error(data.error || 'The connection dropped. Press Send again: nobody already sent to will get it twice.')
        sent.push(...(data.sent || []))
        failed.push(...(data.failed || []))
        setProgress(sent.length)
        if (!data.remaining) break
      }
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e))
    } finally {
      setResult({ sent, failed: failed.map(f => f.name) })
      setBusy(false)
      router.refresh()
    }
  }

  return (
    <div className="bg-charcoal-800 border border-orange-500/40 rounded-xl p-5 mb-6">
      <div className="flex items-start gap-3">
        <AlertTriangle size={20} className="text-orange-400 shrink-0 mt-0.5" />
        <div className="flex-1 min-w-0">
          <p className="text-white font-semibold">Renewal reminder sent while the directory is offline</p>
          {result ? (
            <div className="mt-2 text-sm">
              <p className="text-green-400 flex items-center gap-2"><CheckCircle size={15} /> Sent to {result.sent.length} business{result.sent.length === 1 ? '' : 'es'}.</p>
              {result.failed.length > 0 && (
                <p className="text-red-400 mt-1">Could not send to: {result.failed.join(', ')}. You can press Send again to retry them.</p>
              )}
            </div>
          ) : (
            <>
              <p className="text-gray-400 text-sm mt-1">
                On 18 December {businesses.length} business{businesses.length === 1 ? ' was' : 'es were'} emailed a renewal reminder with a pay link. Send them the &ldquo;No payment needed&rdquo; email: it asks them to ignore the reminder, says the directory is offline and no payment is required, and to watch this space for the relaunch. Each business gets it once.
              </p>
              <p className="text-gray-500 text-xs mt-2">{businesses.join(', ')}</p>
            </>
          )}
          {error && <p className="text-red-400 text-sm mt-2">{error}</p>}
          {businesses.length > 0 && (
            <button
              onClick={send}
              disabled={busy}
              className="mt-4 inline-flex items-center gap-2 bg-gold-500 hover:bg-gold-600 disabled:opacity-60 text-white px-4 py-2 rounded-xl text-sm font-semibold"
            >
              {busy ? <Loader2 size={15} className="animate-spin" /> : <Send size={15} />}
              {busy ? `Sending, please wait... ${progress} sent so far` : `Send "No payment needed" email to ${businesses.length}`}
            </button>
          )}
        </div>
      </div>
    </div>
  )
}
