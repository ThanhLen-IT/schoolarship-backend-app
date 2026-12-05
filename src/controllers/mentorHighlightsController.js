const db = require('../config/db');
const { rankMentors } = require('../utils/mentorRanking');
const { rankingQuery } = require('./mentorRankingController');
// Reuse exactly the scholarship ranking metrics for every approved service in one DB query.
const HIGHLIGHTS_SQL = `SELECT scope.scholarship_id,scope.title,to_jsonb(metrics) AS metrics
 FROM (SELECT s.id AS scholarship_id,s.title FROM scholarships s
 WHERE s.status='published' AND EXISTS(SELECT 1 FROM mentor_verifications mv
 WHERE mv.scholarship_id=s.id AND mv.user_id=$1 AND mv.status='approved')) scope
 CROSS JOIN LATERAL (${rankingQuery.replaceAll('$1','scope.scholarship_id')}) metrics`;
function selectHighlights(rows, mentorId) {
 const groups=new Map();
 for(const row of rows){if(!groups.has(row.scholarship_id))groups.set(row.scholarship_id,[]);groups.get(row.scholarship_id).push(row.metrics);}
 const highlights=[];
 for(const [id,metrics] of groups){
  const mentor=rankMentors(metrics).filter(r=>r.rank!==null).slice(0,8).find(r=>r.mentor_id===mentorId);
  if(mentor)highlights.push({scholarship_id:id,title:rows.find(r=>r.scholarship_id===id).title,rank:mentor.rank,ranking_score:mentor.ranking_score,ranking_status:mentor.ranking_status});
 }
 return highlights.sort((a,b)=>a.rank-b.rank||b.ranking_score-a.ranking_score||a.scholarship_id-b.scholarship_id).slice(0,3);
}
exports.get=async(req,res)=>{
 const id=Number(req.params.id);
 if(!Number.isSafeInteger(id)||id<1)return res.status(400).json({success:false,message:'ID không hợp lệ.'});
 const account=await db.query("SELECT id FROM users WHERE id=$1 AND is_active AND role='mentor' AND is_mentor",[id]);
 if(!account.rows.length)return res.status(404).json({success:false,message:'Không tìm thấy Mentor.'});
 const result=await db.query(HIGHLIGHTS_SQL,[id]);
 res.set('Cache-Control','no-store');res.json({success:true,data:selectHighlights(result.rows,id)});
};
exports.HIGHLIGHTS_SQL=HIGHLIGHTS_SQL;
exports.selectHighlights=selectHighlights;
