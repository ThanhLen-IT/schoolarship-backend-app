// One statement makes notification and deduplication record atomic across workers.
const REMINDER_SQL = `WITH eligible AS (
 SELECT ss.user_id,s.id AS scholarship_id,s.deadline,s.title,
 s.deadline-COALESCE($1::date,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) AS days,
 CASE WHEN s.deadline-COALESCE($1::date,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)=1 THEN 1 ELSE 7 END AS milestone
 FROM saved_scholarships ss JOIN scholarships s ON s.id=ss.scholarship_id
 JOIN users u ON u.id=ss.user_id AND u.is_active
 JOIN notification_preferences p ON p.user_id=u.id AND p.deadline_reminders
 WHERE s.status='published' AND s.deadline-COALESCE($1::date,(CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date) BETWEEN 1 AND 7
), pending AS (
 SELECT e.* FROM eligible e WHERE NOT EXISTS(SELECT 1 FROM scholarship_reminder_deliveries d
 WHERE (d.user_id,d.scholarship_id,d.deadline,d.milestone)=(e.user_id,e.scholarship_id,e.deadline,e.milestone))
 ORDER BY e.deadline,e.user_id,e.scholarship_id LIMIT 500
), claimed AS (
 INSERT INTO scholarship_reminder_deliveries(user_id,scholarship_id,deadline,milestone)
 SELECT user_id,scholarship_id,deadline,milestone FROM pending ON CONFLICT DO NOTHING
 RETURNING *
)
INSERT INTO notifications(user_id,title,content,type,reference_id)
 SELECT e.user_id,'Học bổng sắp hết hạn',e.title || ' còn ' || e.days || ' ngày nhận hồ sơ. Hạn nộp: ' || to_char(e.deadline,'DD/MM/YYYY') || '.',
 'scholarship_deadline',e.scholarship_id FROM pending e JOIN claimed c USING(user_id,scholarship_id,deadline,milestone)
 RETURNING id`;
function createScholarshipReminder({db,onError=()=>{},intervalMs=60000}) {
 let timer,running=false;
 async function tick() {
  if(running)return;
  running=true;
  try { return await db.query(REMINDER_SQL,[null]); }
  catch(error){onError(error);}
  finally{running=false;}
 }
 return {tick,start(){if(!timer){void tick();timer=setInterval(tick,intervalMs);timer.unref();}},stop(){clearInterval(timer);timer=null;}};
}
module.exports={REMINDER_SQL,createScholarshipReminder};
