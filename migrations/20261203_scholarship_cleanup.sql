BEGIN;
-- Old records lack reliable provenance. Keep them out of automatic bulk deletion.
ALTER TABLE public.scholarships ADD COLUMN IF NOT EXISTS ingestion_origin text NOT NULL DEFAULT 'legacy'
  CHECK (ingestion_origin IN ('legacy','manual','crawler'));
ALTER TABLE public.scholarships ALTER COLUMN ingestion_origin SET DEFAULT 'manual';
CREATE INDEX IF NOT EXISTS scholarship_pending_crawler_cleanup
  ON public.scholarships(source_name,id) WHERE status='pending' AND ingestion_origin='crawler';
CREATE TABLE IF NOT EXISTS public.scholarship_cleanup_previews (
  id uuid PRIMARY KEY,
  requested_by integer NOT NULL REFERENCES public.users(id),
  source_name text,
  candidate_ids integer[] NOT NULL,
  created_at timestamptz NOT NULL DEFAULT NOW(),
  expires_at timestamptz NOT NULL DEFAULT NOW() + INTERVAL '10 minutes',
  executed_at timestamptz,
  result jsonb
);
COMMIT;
