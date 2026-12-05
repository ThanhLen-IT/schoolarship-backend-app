BEGIN;
ALTER TABLE public.scholarships ADD COLUMN IF NOT EXISTS home_featured_order smallint;
DO $constraints$
BEGIN
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.scholarships'::regclass AND conname='scholarships_home_featured_order_range') THEN
  ALTER TABLE public.scholarships ADD CONSTRAINT scholarships_home_featured_order_range CHECK(home_featured_order BETWEEN 1 AND 5);
 END IF;
 IF NOT EXISTS(SELECT 1 FROM pg_constraint WHERE conrelid='public.scholarships'::regclass AND conname='scholarships_home_featured_slot_unique') THEN
  ALTER TABLE public.scholarships ADD CONSTRAINT scholarships_home_featured_slot_unique UNIQUE(home_featured_order);
 END IF;
END
$constraints$;
CREATE OR REPLACE FUNCTION public.guard_home_featured_scholarship() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
 IF NEW.home_featured_order IS NOT NULL AND
    (NEW.status<>'published' OR NEW.deadline IS NULL OR NEW.deadline<(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) THEN
  IF TG_OP='UPDATE' THEN
   IF NEW.home_featured_order IS NOT DISTINCT FROM OLD.home_featured_order THEN
    NEW.home_featured_order:=NULL;
    RETURN NEW;
   END IF;
  END IF;
  RAISE EXCEPTION 'Banner Home chỉ nhận bài đã duyệt, có hạn nộp và còn hạn.'
   USING ERRCODE='23514',CONSTRAINT='scholarships_home_featured_eligibility';
 END IF;
 RETURN NEW;
END $$;
DROP TRIGGER IF EXISTS scholarships_home_featured_guard ON public.scholarships;
CREATE TRIGGER scholarships_home_featured_guard BEFORE INSERT OR UPDATE ON public.scholarships
 FOR EACH ROW EXECUTE FUNCTION public.guard_home_featured_scholarship();
COMMENT ON COLUMN public.scholarships.home_featured_order IS 'Admin-selected Home banner slot 1..5; NULL means not selected. Expired records are excluded at read time.';
COMMIT;
