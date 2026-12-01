const pool=require('../config/db');
exports.getStatistics=async(req,res)=>{
  try {
    const [status,sources,levels,ai,crawls]=await Promise.all([
      pool.query('SELECT status,COUNT(*)::int AS count FROM scholarships GROUP BY status ORDER BY status'),
      pool.query("SELECT COALESCE(NULLIF(BTRIM(source_name),''),'Chưa có nguồn') AS label,COUNT(*)::int AS count FROM scholarships GROUP BY label ORDER BY count DESC,label"),
      pool.query("SELECT level AS label,COUNT(*)::int AS count FROM scholarships CROSS JOIN LATERAL unnest(COALESCE(study_levels,ARRAY['unknown']::text[])) level GROUP BY level ORDER BY count DESC,label"),
      pool.query("SELECT status,COUNT(*)::int AS count FROM (SELECT DISTINCT ON(scholarship_id) status FROM scholarship_ai_reviews ORDER BY scholarship_id,id DESC) latest GROUP BY status ORDER BY status"),
      pool.query(`SELECT source_name,COUNT(*)::int AS runs,SUM(found_count)::int AS found,SUM(saved_count)::int AS saved,
        SUM(failed_count)::int AS failed,SUM(skipped_count)::int AS skipped FROM scholarship_crawl_logs WHERE started_at>=NOW()-INTERVAL '7 days' GROUP BY source_name ORDER BY source_name`),
    ]);
    res.set('Cache-Control','no-store');
    res.json({success:true,data:{statuses:status.rows,sources:sources.rows,study_levels:levels.rows,ai:ai.rows,crawls:crawls.rows,collected_at:new Date().toISOString()}});
  }catch(error){req.logError?.(error);res.status(500).json({success:false,message:'Không thể tải thống kê học bổng.'});}
};
