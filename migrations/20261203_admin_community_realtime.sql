BEGIN;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS closed_at timestamptz;
ALTER TABLE public.users ADD COLUMN IF NOT EXISTS suspension_reason text;
UPDATE public.users SET closed_at=COALESCE(closed_at,NOW())
 WHERE NOT is_active AND email LIKE 'deleted-%@deleted.invalid' AND closed_at IS NULL;
-- Preserve existing public posts; new submissions require admin approval.
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS moderation_status text NOT NULL DEFAULT 'published';
ALTER TABLE public.posts ALTER COLUMN moderation_status SET DEFAULT 'pending';
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS moderation_reason text;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS moderated_by integer;
ALTER TABLE public.posts ADD COLUMN IF NOT EXISTS moderated_at timestamptz;
DO $$ BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conname='posts_moderation_status_check') THEN
  ALTER TABLE public.posts ADD CONSTRAINT posts_moderation_status_check
   CHECK(moderation_status IN ('pending','published','hidden'));
 END IF;
END $$;
CREATE INDEX IF NOT EXISTS posts_moderation_recent ON public.posts(moderation_status,id DESC);
CREATE TABLE IF NOT EXISTS public.admin_moderation_audit (
 id bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
 admin_id integer NOT NULL, target_type text NOT NULL CHECK(target_type IN ('user','post')),
 target_id integer NOT NULL, before_status text NOT NULL, after_status text NOT NULL,
 reason text NOT NULL, created_at timestamptz NOT NULL DEFAULT NOW()
);
CREATE INDEX IF NOT EXISTS moderation_audit_target ON public.admin_moderation_audit(target_type,target_id,id DESC);
-- A committed notification produces one durable event, including SQL-triggered
-- mentoring notices. Retries never repeat business writes or create a new notice.
CREATE TABLE IF NOT EXISTS public.notification_events (
 notification_id integer PRIMARY KEY REFERENCES public.notifications(id) ON DELETE CASCADE
);
CREATE OR REPLACE FUNCTION public.enqueue_notification_event() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 INSERT INTO public.notification_events(notification_id) VALUES(NEW.id) ON CONFLICT DO NOTHING;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS notification_realtime_event ON public.notifications;
CREATE TRIGGER notification_realtime_event AFTER INSERT ON public.notifications
 FOR EACH ROW EXECUTE FUNCTION public.enqueue_notification_event();
COMMIT;
