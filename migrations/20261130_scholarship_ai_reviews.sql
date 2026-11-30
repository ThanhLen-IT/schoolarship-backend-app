BEGIN;
CREATE TABLE IF NOT EXISTS public.scholarship_ai_reviews (
  id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  scholarship_id integer NOT NULL REFERENCES public.scholarships(id) ON DELETE CASCADE,
  requested_by integer REFERENCES public.users(id) ON DELETE SET NULL,
  status text NOT NULL DEFAULT 'queued'
    CHECK (status IN ('queued', 'running', 'completed', 'failed', 'applied', 'stale')),
  source_hash text NOT NULL,
  source_snapshot jsonb NOT NULL,
  result jsonb,
  provider text NOT NULL DEFAULT 'gemini',
  model text NOT NULL,
  error_code text,
  lease_until timestamptz,
  applied_by integer REFERENCES public.users(id) ON DELETE SET NULL,
  applied_fields jsonb,
  created_at timestamptz NOT NULL DEFAULT CURRENT_TIMESTAMP,
  finished_at timestamptz
);
CREATE UNIQUE INDEX IF NOT EXISTS scholarship_ai_reviews_one_active
  ON public.scholarship_ai_reviews(scholarship_id) WHERE status IN ('queued', 'running');
CREATE INDEX IF NOT EXISTS scholarship_ai_reviews_latest
  ON public.scholarship_ai_reviews(scholarship_id, id DESC);
CREATE INDEX IF NOT EXISTS scholarship_ai_reviews_queue
  ON public.scholarship_ai_reviews(id) WHERE status = 'queued';
CREATE TABLE IF NOT EXISTS public.scholarship_ai_batches (
  id uuid PRIMARY KEY,
  requested_by integer REFERENCES public.users(id) ON DELETE SET NULL,
  filters jsonb NOT NULL DEFAULT '{}',
  item_limit integer NOT NULL CHECK (item_limit BETWEEN 1 AND 500),
  matched integer NOT NULL,
  skipped jsonb NOT NULL DEFAULT '[]',
  created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE TABLE IF NOT EXISTS public.scholarship_ai_batch_items (
  batch_id uuid REFERENCES public.scholarship_ai_batches(id) ON DELETE CASCADE,
  review_id bigint REFERENCES public.scholarship_ai_reviews(id) ON DELETE CASCADE,
  PRIMARY KEY (batch_id, review_id)
);
COMMIT;
