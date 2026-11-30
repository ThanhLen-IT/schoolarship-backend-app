BEGIN;
CREATE OR REPLACE FUNCTION public.scholarship_url_key(value text) RETURNS text
LANGUAGE plpgsql IMMUTABLE PARALLEL SAFE AS $$
DECLARE parts text[]; host text; path text; query text; fragment text;
BEGIN
  IF value IS NULL OR btrim(value) = '' THEN RETURN NULL; END IF;
  parts := regexp_match(btrim(value), '^(https?)://([^/?#]+)([^?#]*)(?:[?]([^#]*))?(#.*)?$', 'i');
  IF parts IS NULL OR parts[2] LIKE '%@%' THEN
    RAISE EXCEPTION 'official_url must be an absolute HTTP(S) URL' USING ERRCODE='23514', CONSTRAINT='scholarship_official_url_valid';
  END IF;
  host := lower(parts[2]);
  IF lower(parts[1])='https' THEN host := regexp_replace(host, ':443$', '');
  ELSE host := regexp_replace(host, ':80$', ''); END IF;
  path := regexp_replace(coalesce(parts[3], ''), '/+$', '');
  SELECT string_agg(pair, '&' ORDER BY split_part(pair, '=', 1) COLLATE "C", ordinal)
    INTO query FROM unnest(string_to_array(coalesce(parts[4], ''), '&')) WITH ORDINALITY AS q(pair, ordinal)
    WHERE pair <> '' AND split_part(pair, '=', 1) !~* '^(utm_.*|fbclid|gclid|dclid|msclkid|_ga|_gl)$';
  -- Section anchors do not identify a new scholarship; SPA hash routes do.
  fragment := CASE WHEN parts[5] ~ '^#!?/' THEN parts[5] ELSE '' END;
  RETURN lower(parts[1]) || '://' || host || path ||
    CASE WHEN query IS NULL THEN '' ELSE '?' || query END || fragment;
END $$;

ALTER TABLE public.scholarships ADD COLUMN IF NOT EXISTS scholarship_cycle varchar(80);
ALTER TABLE public.scholarships ADD COLUMN IF NOT EXISTS official_url_key text
  GENERATED ALWAYS AS (public.scholarship_url_key(official_url)) STORED;
DO $$ BEGIN
  IF NOT EXISTS (SELECT 1 FROM pg_constraint WHERE conname='scholarship_cycle_format' AND conrelid='public.scholarships'::regclass) THEN
    ALTER TABLE public.scholarships ADD CONSTRAINT scholarship_cycle_format
      CHECK (scholarship_cycle IS NULL OR scholarship_cycle ~ '^[12][0-9]{3}(-[a-z0-9]+)*$');
  END IF;
END $$;

-- No data is deleted/merged. If existing confirmed editions collide, creation
-- fails atomically so an admin can inspect them instead of losing records.
CREATE UNIQUE INDEX IF NOT EXISTS uq_scholarships_official_cycle
  ON public.scholarships(official_url_key, scholarship_cycle)
  WHERE official_url_key IS NOT NULL AND scholarship_cycle IS NOT NULL;
CREATE INDEX IF NOT EXISTS idx_scholarships_official_key ON public.scholarships(official_url_key);

CREATE OR REPLACE FUNCTION public.guard_scholarship_duplicates() RETURNS trigger
LANGUAGE plpgsql AS $$
DECLARE key text; conflicting_id integer;
BEGIN
  NEW.scholarship_cycle := nullif(lower(regexp_replace(btrim(NEW.scholarship_cycle), '[[:space:]_]+', '-', 'g')), '');
  key := public.scholarship_url_key(NEW.official_url);
  IF key IS NULL THEN RETURN NEW; END IF;
  -- Serialize writes for the same official URL. The unique index is the final
  -- arbiter for confirmed editions, including simultaneous inserts/AI applies.
  PERFORM pg_advisory_xact_lock(hashtextextended(key, 0));
  IF NEW.status='published' THEN
    SELECT s.id INTO conflicting_id FROM public.scholarships s
      WHERE s.official_url_key=key AND s.id IS DISTINCT FROM NEW.id
        AND s.status IN ('pending', 'published')
        AND (NEW.scholarship_cycle IS NULL OR s.scholarship_cycle IS NULL)
      ORDER BY s.id LIMIT 1;
    IF conflicting_id IS NOT NULL THEN
      RAISE EXCEPTION 'Same official URL with an unknown edition; review scholarship % before publishing', conflicting_id
        USING ERRCODE='23514', CONSTRAINT='scholarship_duplicate_review_required';
    END IF;
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS scholarship_duplicate_guard ON public.scholarships;
CREATE TRIGGER scholarship_duplicate_guard
  BEFORE INSERT OR UPDATE OF official_url, scholarship_cycle, status ON public.scholarships
  FOR EACH ROW EXECUTE FUNCTION public.guard_scholarship_duplicates();
COMMENT ON COLUMN public.scholarships.scholarship_cycle IS
  'Confirmed edition/intake, e.g. 2027, 2026-2027 or 2027-dot-1. Never infer from deadline.';
COMMIT;
