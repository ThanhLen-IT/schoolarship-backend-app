BEGIN;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0;
CREATE OR REPLACE FUNCTION public.revoke_password_sessions() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.password_hash IS DISTINCT FROM OLD.password_hash THEN
    NEW.token_version := OLD.token_version + 1;
    NEW.reset_password_token := NULL;
    NEW.reset_password_expires := NULL;
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS users_password_sessions ON public.users;
CREATE TRIGGER users_password_sessions BEFORE UPDATE OF password_hash ON public.users
FOR EACH ROW EXECUTE FUNCTION public.revoke_password_sessions();
CREATE OR REPLACE FUNCTION public.invalidate_scholarship_ai() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF ROW(NEW.title, NEW.organization, NEW.country, NEW.continent, NEW.type, NEW.deadline, NEW.study_levels, NEW.majors, NEW.description, NEW.requirements, NEW.benefits, NEW.official_url, NEW.scholarship_cycle, NEW.source_url, NEW.source_name, NEW.original_content_html, NEW.content_html, NEW.status) IS DISTINCT FROM ROW(OLD.title, OLD.organization, OLD.country, OLD.continent, OLD.type, OLD.deadline, OLD.study_levels, OLD.majors, OLD.description, OLD.requirements, OLD.benefits, OLD.official_url, OLD.scholarship_cycle, OLD.source_url, OLD.source_name, OLD.original_content_html, OLD.content_html, OLD.status) THEN
    UPDATE public.scholarship_ai_reviews SET status = 'stale'
      WHERE scholarship_id = NEW.id AND status = 'completed';
  END IF;
  RETURN NEW;
END; $$;
DROP TRIGGER IF EXISTS scholarships_invalidate_ai ON public.scholarships;
CREATE TRIGGER scholarships_invalidate_ai AFTER UPDATE ON public.scholarships
FOR EACH ROW EXECUTE FUNCTION public.invalidate_scholarship_ai();
CREATE TABLE IF NOT EXISTS public.monitoring_hourly (
  instance_id uuid NOT NULL, hour timestamptz NOT NULL, data jsonb NOT NULL,
  PRIMARY KEY(instance_id, hour)
);
CREATE TABLE IF NOT EXISTS public.monitoring_errors (
  request_id text PRIMARY KEY, recorded_at timestamptz NOT NULL, data jsonb NOT NULL
);
CREATE TABLE IF NOT EXISTS public.monitoring_host_samples (
  recorded_at timestamptz PRIMARY KEY, data jsonb NOT NULL
);
CREATE INDEX IF NOT EXISTS monitoring_hourly_time ON public.monitoring_hourly(hour);
CREATE INDEX IF NOT EXISTS monitoring_errors_time ON public.monitoring_errors(recorded_at);
COMMIT;
