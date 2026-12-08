// Server-only. Never import in client components.
// Fetches Google Reviews for a business listing via the Places API (New).
//
// Google caps BILD's project at 100 look-ups a day, and the reviews field is
// one of the paid tiers (about 1,000 free a month). Before Dec 2026 every page
// that shows the badge asked Google itself, and once the day's allowance ran
// out every badge, logo and Google review vanished until the reset, because a
// failed answer was never kept and nothing older was kept either.
//
// Now each listing's last good answer is saved in `google_reviews_cache`
// (supabase/google-reviews-cache.sql) and Google is asked at most once a day
// per listing. When Google refuses or is down, the saved copy is shown, so
// the badges stay up. After a failure Google is left alone for an hour.
// Returns null only when there has never been a good answer for the listing.
import { unstable_cache } from 'next/cache'
import { supabaseRead } from './supabase-admin'

export type GoogleReview = {
  author: string
  profilePhotoUrl?: string
  rating: number
  text: string
  relativeTime: string
}

export type GoogleReviewsData = {
  rating: number
  totalReviews: number
  reviews: GoogleReview[]
  reviewUrl: string
  mapsUrl: string
}

type CacheRow = {
  data: GoogleReviewsData | null
  fetched_at: string | null
  attempted_at: string | null
}

const REFRESH_AFTER_MS = 24 * 60 * 60 * 1000
const RETRY_AFTER_FAILURE_MS = 60 * 60 * 1000

// Only the live site writes the saved copy. Local builds and test runs read it
// (so they spend none of the day's allowance when a copy exists) but never
// change it.
const canWrite = () => process.env.VERCEL === '1'

const age = (iso: string | null) => (iso ? Date.now() - new Date(iso).getTime() : Infinity)

// The table may not exist yet (SQL not run): treated as "nothing saved", so
// the site behaves exactly as it did before.
async function readSaved(id: string): Promise<CacheRow | null> {
  try {
    const { data, error } = await supabaseRead
      .from('google_reviews_cache')
      .select('data, fetched_at, attempted_at')
      .eq('place_id', id)
      .maybeSingle()
    if (error) return null
    return (data as CacheRow) || null
  } catch {
    return null
  }
}

async function writeSaved(id: string, patch: Record<string, unknown>) {
  if (!canWrite()) return
  try {
    await supabaseRead.from('google_reviews_cache').upsert({ place_id: id, ...patch }, { onConflict: 'place_id' })
  } catch {
    // Saving is a convenience; the page still renders with what it has.
  }
}

async function fetchFromGoogle(id: string, apiKey: string): Promise<GoogleReviewsData | 'failed'> {
  try {
    // No cache option on purpose: inside unstable_cache every fetch bypasses
    // the data cache, and an explicit 'no-store' would end static rendering.
    const base = process.env.GOOGLE_PLACES_BASE_URL || 'https://places.googleapis.com'
    const res = await fetch(
      `${base}/v1/places/${encodeURIComponent(id)}?fields=rating,userRatingCount,reviews,googleMapsUri`,
      { headers: { 'X-Goog-Api-Key': apiKey } }
    )
    if (!res.ok) {
      console.warn(`google-reviews: Places API answered ${res.status} for ${id}`)
      return 'failed'
    }

    const data = await res.json()
    // A listing with no rating yet is a real answer, not a failure.
    if (!data.rating) return { rating: 0, totalReviews: 0, reviews: [], reviewUrl: '', mapsUrl: '' }

    const reviews: GoogleReview[] = (data.reviews || []).map((r: Record<string, unknown>) => ({
      author: (r.authorAttribution as Record<string, unknown>)?.displayName as string || 'Anonymous',
      profilePhotoUrl: (r.authorAttribution as Record<string, unknown>)?.photoUri as string | undefined,
      rating: Number(r.rating) || 5,
      text: ((r.text as Record<string, unknown>)?.text as string) || '',
      relativeTime: (r.relativePublishTimeDescription as string) || '',
    })).filter((r: GoogleReview) => r.text.trim().length > 0)

    // A place can have a real rating with no written reviews (or only
    // untranslated ones) - still worth showing the rating/badge even when
    // `reviews` ends up empty; callers skip the carousel in that case.
    return {
      rating: Number(data.rating),
      totalReviews: Number(data.userRatingCount) || reviews.length,
      reviews,
      reviewUrl: `https://search.google.com/local/writereview?placeid=${id}`,
      mapsUrl: (data.googleMapsUri as string) || `https://www.google.com/maps/place/?q=place_id:${id}`,
    }
  } catch {
    return 'failed'
  }
}

async function loadReviews(id: string): Promise<GoogleReviewsData | null> {
  const apiKey = process.env.GOOGLE_PLACES_API_KEY
  if (!apiKey) return null
  const saved = await readSaved(id)
  const savedData = saved?.data ?? null

  const fresh = savedData && age(saved!.fetched_at) < REFRESH_AFTER_MS
  const backingOff = saved && age(saved.attempted_at) < RETRY_AFTER_FAILURE_MS
  if (fresh || backingOff || (savedData && !canWrite())) return usable(savedData)

  const answer = await fetchFromGoogle(id, apiKey)
  const now = new Date().toISOString()
  if (answer === 'failed') {
    await writeSaved(id, { attempted_at: now })
    return usable(savedData)
  }
  await writeSaved(id, { data: answer, fetched_at: now, attempted_at: now })
  return usable(answer)
}

// A listing with no rating yet is saved (so Google is not asked again all day)
// but shown as nothing, as before.
const usable = (d: GoogleReviewsData | null) => (d && d.rating > 0 ? d : null)

// Many pages render in one go and each asks for the same listing; this keeps
// it to one database read per listing per hour across all of them. Only the
// listing id goes in: the arguments become the cache key, which Next prints in
// its logs, so the API key must never be one of them.
const cachedLoad = unstable_cache(loadReviews, ['google-reviews-v2'], { revalidate: 3600 })

export async function getGoogleReviews(placeId?: string): Promise<GoogleReviewsData | null> {
  const id = placeId || process.env.GOOGLE_PLACE_ID
  if (!process.env.GOOGLE_PLACES_API_KEY || !id) return null
  try {
    return await cachedLoad(id)
  } catch {
    return null
  }
}

function extractPlaceId(u: URL): string | null {
  const direct = u.searchParams.get('placeid') || u.searchParams.get('place_id')
  if (direct) return direct

  // Signed-out requests get redirected to a Google sign-in interstitial with
  // the real destination (and its placeid) URL-encoded inside `continue=`.
  const cont = u.searchParams.get('continue')
  if (cont) {
    try {
      return extractPlaceId(new URL(cont))
    } catch {
      return null
    }
  }
  return null
}

// Resolves a Google Place ID from a business's own review/Maps link. Regular
// Maps URLs and name-based Places API search proved unreliable (this is the
// same "share link → follow redirect → extract placeid" technique that
// resolved BILD's own Place ID) - the reliable input is specifically a
// Google Business Profile "Get more reviews" share link (g.page/r/.../review),
// which redirects to a URL containing `placeid=` (sometimes nested inside a
// sign-in interstitial's `continue=` param).
export async function resolvePlaceIdFromGoogleUrl(url: string): Promise<string | null> {
  try {
    const direct = extractPlaceId(new URL(url))
    if (direct) return direct

    const res = await fetch(url, { redirect: 'follow' })
    return extractPlaceId(new URL(res.url))
  } catch {
    return null
  }
}
