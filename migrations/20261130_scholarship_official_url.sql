-- This schema change is for the requested fresh database. Never silently turn
-- old application-form URLs into official scholarship information URLs.
BEGIN;
DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM information_schema.columns
             WHERE table_schema='public' AND table_name='scholarships' AND column_name='application_link') THEN
    IF EXISTS (SELECT 1 FROM public.scholarships LIMIT 1) THEN
      RAISE EXCEPTION 'Legacy scholarships contain application_link data. Initialize a new empty database with init:fresh before switching this release.';
    END IF;
    ALTER TABLE public.scholarships DROP COLUMN application_link;
  END IF;
END $$;
ALTER TABLE public.scholarships ADD COLUMN IF NOT EXISTS official_url text;
COMMENT ON COLUMN public.scholarships.official_url IS
  'Official scholarship/program information page, not an application form. Nullable until confirmed by admin.';
COMMENT ON COLUMN public.scholarships.source_url IS
  'Original crawl source URL; independent of official_url and unchanged by AI.';
COMMIT;
