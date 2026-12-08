-- Saved copy of each Google listing's rating and reviews (BILD's own listing
-- and any directory business that connected its Google reviews).
--
-- Google limits BILD to 100 look-ups a day. The site now asks Google at most
-- once a day per listing and keeps the last good answer here, so the Google
-- badges and reviews stay on the site even when Google refuses or is down.
--
-- Run once in the Supabase SQL editor. Safe to re-run.
-- Service-role only: RLS is on with no policies, so the public anon key
-- cannot read or change it.

create table if not exists google_reviews_cache (
  place_id     text primary key,
  data         jsonb,
  fetched_at   timestamptz,
  attempted_at timestamptz
);

alter table google_reviews_cache enable row level security;
