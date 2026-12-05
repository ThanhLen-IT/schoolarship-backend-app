BEGIN;
CREATE TABLE IF NOT EXISTS public.notification_preferences (
 user_id integer PRIMARY KEY REFERENCES public.users(id) ON DELETE CASCADE,
 deadline_reminders boolean NOT NULL DEFAULT false
);
CREATE TABLE IF NOT EXISTS public.scholarship_reminder_deliveries (
 user_id integer NOT NULL REFERENCES public.users(id) ON DELETE CASCADE,
 scholarship_id integer NOT NULL REFERENCES public.scholarships(id) ON DELETE CASCADE,
 deadline date NOT NULL,
 milestone integer NOT NULL CHECK(milestone IN (7,1)),
 created_at timestamptz NOT NULL DEFAULT NOW(),
 PRIMARY KEY(user_id,scholarship_id,deadline,milestone)
);
CREATE OR REPLACE FUNCTION public.notify_mobile_mentoring() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE recipient integer; notification_title text; details text;
BEGIN
 IF TG_TABLE_NAME='mentee_applications' THEN
  IF TG_OP='INSERT' THEN
   recipient:=NEW.mentor_id; notification_title:='Có mentee đăng ký mentoring';
   details:='Bạn có hồ sơ đăng ký mới. Mở để xem thông tin và phản hồi.';
  ELSIF OLD.status IS DISTINCT FROM NEW.status THEN
   recipient:=CASE WHEN NEW.status IN ('completed','cancelled') THEN NEW.mentor_id ELSE NEW.mentee_id END;
   notification_title:=CASE NEW.status WHEN 'accepted' THEN 'Yêu cầu mentoring đã được chấp nhận'
    WHEN 'rejected' THEN 'Yêu cầu mentoring bị từ chối' WHEN 'in_progress' THEN 'Hồ sơ mentoring đang được hỗ trợ'
    WHEN 'completed' THEN 'Mentee đã hoàn thành mentoring' WHEN 'cancelled' THEN 'Yêu cầu mentoring đã hủy'
    ELSE 'Hồ sơ mentoring đã cập nhật' END;
   details:='Mở hồ sơ để xem thông tin mới nhất.';
  ELSE RETURN NEW;
  END IF;
  INSERT INTO public.notifications(user_id,title,content,type,reference_id)
   SELECT recipient,notification_title,details,'mentoring',NEW.id
   WHERE EXISTS(SELECT 1 FROM public.users WHERE id=recipient AND is_active);
 ELSIF TG_TABLE_NAME='mentor_verifications' AND OLD.status IS DISTINCT FROM NEW.status AND NEW.status IN ('approved','rejected') THEN
  INSERT INTO public.notifications(user_id,title,content,type,reference_id)
   SELECT NEW.user_id,CASE NEW.status WHEN 'approved' THEN 'Hồ sơ Mentor đã được duyệt' ELSE 'Hồ sơ Mentor bị từ chối' END,
    CASE WHEN NEW.status='rejected' AND NULLIF(trim(NEW.admin_note),'') IS NOT NULL THEN 'Lý do: ' || NEW.admin_note ELSE 'Mở kết quả xét duyệt để xem chi tiết.' END,'verification',NEW.scholarship_id
   WHERE EXISTS(SELECT 1 FROM public.users WHERE id=NEW.user_id AND is_active);
 END IF;
 RETURN NEW;
END $$;
COMMIT;
