BEGIN;
-- Preserve historical rows without guessing links or deleting data. Enforce the
-- requirement on all new publication/link writes, including direct SQL writes.
CREATE OR REPLACE FUNCTION public.require_published_official_url() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.status='published' AND public.scholarship_url_key(NEW.official_url) IS NULL THEN
    RAISE EXCEPTION 'Published scholarships require an official information URL'
      USING ERRCODE='23514', CONSTRAINT='scholarship_official_url_required';
  END IF;
  RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS scholarship_publication_url_required ON public.scholarships;
CREATE TRIGGER scholarship_publication_url_required
  BEFORE INSERT OR UPDATE OF status,official_url ON public.scholarships
  FOR EACH ROW EXECUTE FUNCTION public.require_published_official_url();
COMMIT;
