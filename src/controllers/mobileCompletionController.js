const pool = require('../config/db');
const { extractMentions, saveMentions } = require('../services/postMentionService');

function bad(message, status = 400) { return Object.assign(new Error(message), {status}); }
function id(value) {
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value) || !Number.isSafeInteger(Number(value))) throw bad('ID không hợp lệ.');
  return Number(value);
}
function body(req, allowed) {
  const value = req.body;
  if (!value || Array.isArray(value) || typeof value !== 'object' ||
      !Object.keys(value).length || Object.keys(value).some(key=>!allowed.includes(key))) throw bad('Trường cập nhật không hợp lệ.');
  return value;
}
function text(value, max) {
  if (typeof value !== 'string' || !value.trim() || value.trim().length > max) throw bad(`Nội dung cần 1–${max} ký tự.`);
  return value.trim();
}
function paging(req) {
  const page = req.query.page === undefined ? 1 : Number(req.query.page);
  const limit = req.query.limit === undefined ? 20 : Number(req.query.limit);
  if (!Number.isSafeInteger(page) || page < 1 || page > 100000 || !Number.isSafeInteger(limit) || limit < 1 || limit > 100) throw bad('Phân trang không hợp lệ.');
  return {page,limit,offset:(page-1)*limit};
}
function list(res, p, rows, total) { return res.json({success:true,page:p.page,limit:p.limit,total,totalPages:Math.ceil(total/p.limit),data:rows}); }
const route = fn => async(req,res) => {
  try { await fn(req,res); }
  catch(error) {
    req.logError?.(error);
    res.status(error.status || error.statusCode || 500).json({success:false,message:(error.status || error.statusCode)?error.message:'Lỗi máy chủ.'});
  }
};
async function transaction(fn) {
  const client = await pool.connect();
  try { await client.query('BEGIN'); const result=await fn(client); await client.query('COMMIT'); return result; }
  catch(error) { await client.query('ROLLBACK').catch(()=>{}); throw error; }
  finally { client.release(); }
}
const visiblePost = ` FROM posts p JOIN users u ON u.id=p.author_id
 LEFT JOIN scholarships s ON s.id=p.scholarship_id WHERE p.moderation_status='published'
 AND u.is_active AND (p.scholarship_id IS NULL OR s.status='published')`;
async function lockPost(client, postId) {
  const r=await client.query('SELECT p.id'+visiblePost+' AND p.id=$1 FOR UPDATE OF p',[postId]);
  if(!r.rows.length) throw bad('Không tìm thấy bài viết.',404);
}

exports.editPost=route(async(req,res)=>{
  const postId=id(req.params.id), input=body(req,['title','content']);
  // Both text fields are supplied by the existing composer; image ownership is unchanged.
  const title=text(input.title,255), content=text(input.content,20000);
  const mentions=extractMentions(title,content);
  const post=await transaction(async client=>{
    const r=await client.query(`UPDATE posts SET title=$1,content=$2,updated_at=NOW(),
     moderation_status='pending',moderation_reason=NULL,moderated_by=NULL,moderated_at=NULL
     WHERE id=$3 AND author_id=$4 RETURNING *`,[title,content,postId,req.user.id]);
    if(!r.rows.length) throw bad('Không tìm thấy bài viết của bạn.',404);
    await client.query('DELETE FROM post_mentions WHERE post_id=$1',[postId]);
    r.rows[0].mentions=await saveMentions(client,r.rows[0],mentions,req.user.id,false);
    return r.rows[0];
  });
  res.json({success:true,message:'Đã cập nhật, bài viết chờ duyệt lại.',data:post});
});
exports.deletePost=route(async(req,res)=>{
  const r=await pool.query('DELETE FROM posts WHERE id=$1 AND author_id=$2 RETURNING id',[id(req.params.id),req.user.id]);
  if(!r.rows.length) throw bad('Không tìm thấy bài viết của bạn.',404);
  res.json({success:true});
});

exports.editComment=route(async(req,res)=>{
  const postId=id(req.params.id), commentId=id(req.params.commentId);
  const content=text(body(req,['content']).content,3000);
  const comment=await transaction(async client=>{
    await lockPost(client,postId);
    const r=await client.query(`UPDATE comments SET content=$1,updated_at=NOW()
     WHERE id=$2 AND post_id=$3 AND user_id=$4 AND deleted_at IS NULL RETURNING *`,[content,commentId,postId,req.user.id]);
    if(!r.rows.length) throw bad('Không tìm thấy bình luận của bạn.',404);
    return r.rows[0];
  });
  res.json({success:true,data:comment});
});
exports.deleteComment=route(async(req,res)=>{
  const postId=id(req.params.id), commentId=id(req.params.commentId);
  const commentCount=await transaction(async client=>{
    await lockPost(client,postId);
    const r=await client.query(`UPDATE comments SET content='',deleted_at=NOW(),updated_at=NOW()
     WHERE id=$1 AND post_id=$2 AND user_id=$3 AND deleted_at IS NULL RETURNING id`,[commentId,postId,req.user.id]);
    if(!r.rows.length) throw bad('Không tìm thấy bình luận của bạn.',404);
    // Keep the parent placeholder; never cascade-delete other users' replies.
    const updated=await client.query(`UPDATE posts SET comment_count=(SELECT COUNT(*)::int FROM comments
     WHERE post_id=$1 AND deleted_at IS NULL) WHERE id=$1 RETURNING comment_count`,[postId]);
    return updated.rows[0].comment_count;
  });
  res.json({success:true,comment_count:commentCount});
});

exports.bookmark=route(async(req,res)=>{
  const postId=id(req.params.id);
  if(req.method==='DELETE') {
    await pool.query('DELETE FROM saved_posts WHERE user_id=$1 AND post_id=$2',[req.user.id,postId]);
    return res.json({success:true,data:{is_saved:false}});
  }
  await transaction(async client=>{
    await lockPost(client,postId);
    await client.query('INSERT INTO saved_posts(user_id,post_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[req.user.id,postId]);
  });
  res.json({success:true,data:{is_saved:true}});
});
exports.bookmarks=route(async(req,res)=>{
  const p=paging(req), filter=visiblePost+' AND EXISTS(SELECT 1 FROM saved_posts sp WHERE sp.post_id=p.id AND sp.user_id=$1)';
  const count=await pool.query('SELECT COUNT(*)::int AS total'+filter,[req.user.id]);
  const rows=await pool.query(`SELECT p.*,u.full_name AS author_name,u.username AS author_username,
   u.avatar_url AS author_avatar,u.role AS author_role,TRUE AS is_saved,
   EXISTS(SELECT 1 FROM post_likes pl WHERE pl.post_id=p.id AND pl.user_id=$1) AS is_liked`+filter+
   ' ORDER BY (SELECT saved_at FROM saved_posts sp WHERE sp.post_id=p.id AND sp.user_id=$1) DESC,p.id DESC LIMIT $2 OFFSET $3',[req.user.id,p.limit,p.offset]);
  res.set('Cache-Control','private, no-store');
  list(res,p,rows.rows,count.rows[0].total);
});

exports.follow=route(async(req,res)=>{
  const target=id(req.params.id), actor=Number(req.user.id);
  if(target===actor) throw bad('Không thể theo dõi chính mình.');
  await transaction(async client=>{
    const users=await client.query('SELECT id FROM users WHERE id=ANY($1::integer[]) AND is_active ORDER BY id FOR SHARE',[[target,actor]]);
    if(users.rows.length!==2) throw bad('Không tìm thấy tài khoản.',404);
    if(req.method==='DELETE') await client.query('DELETE FROM user_follows WHERE follower_id=$1 AND followed_id=$2',[actor,target]);
    else await client.query('INSERT INTO user_follows(follower_id,followed_id) VALUES($1,$2) ON CONFLICT DO NOTHING',[actor,target]);
  });
  res.json({success:true,data:{is_following:req.method!=='DELETE'}});
});
exports.followList=route(async(req,res)=>{
  const target=id(req.params.id), p=paging(req), followers=req.params.direction==='followers';
  if(!['followers','following'].includes(req.params.direction)) throw bad('Danh sách không hợp lệ.');
  if(!(await pool.query('SELECT id FROM users WHERE id=$1 AND is_active',[target])).rows.length) throw bad('Không tìm thấy tài khoản.',404);
  const join=followers?'u.id=f.follower_id':'u.id=f.followed_id', filter=followers?'f.followed_id=$1':'f.follower_id=$1';
  const from=' FROM user_follows f JOIN users u ON '+join+' WHERE '+filter+' AND u.is_active';
  const count=await pool.query('SELECT COUNT(*)::int AS total'+from,[target]);
  const rows=await pool.query('SELECT u.id,u.username,u.full_name,u.avatar_url,u.role,u.is_mentor'+from+
   ' ORDER BY f.created_at DESC,u.id DESC LIMIT $2 OFFSET $3',[target,p.limit,p.offset]);
  list(res,p,rows.rows,count.rows[0].total);
});

exports.services=route(async(req,res)=>{
  const r=await pool.query(`SELECT id,scholarship_id,hourly_rate,calendly_link,qr_payment_url
   FROM mentor_verifications WHERE user_id=$1 AND status='approved' ORDER BY id DESC`,[req.user.id]);
  res.set('Cache-Control','private, no-store'); res.json({success:true,data:r.rows});
});
exports.editService=route(async(req,res)=>{
  const serviceId=id(req.params.id), input=body(req,['hourly_rate','calendly_link','qr_payment_url']);
  if(req.user.role!=='mentor'||req.user.is_mentor!==true) throw bad('Chỉ mentor đã duyệt được sửa dịch vụ.',403);
  const changes={};
  for(const [key,value] of Object.entries(input)) {
    if(key==='hourly_rate') {
      if(!['string','number'].includes(typeof value)||!/^\d{1,10}(\.\d{1,2})?$/.test(String(value))||Number(value)>9999999999.99) throw bad('Mức phí không hợp lệ.');
      changes[key]=Number(value);
    } else {
      if(value===null || value==='') { changes[key]=null; continue; }
      if(typeof value!=='string'||value.length>2048) throw bad('Liên kết không hợp lệ.');
      let url; try { url=new URL(value); } catch { throw bad('Liên kết không hợp lệ.'); }
      if(!['http:','https:'].includes(url.protocol)||url.username||url.password) throw bad('Liên kết phải là HTTP/HTTPS.');
      changes[key]=url.href;
    }
  }
  const keys=Object.keys(changes), values=Object.values(changes);
  const r=await pool.query('UPDATE mentor_verifications SET '+keys.map((key,i)=>key+'=$'+(i+1)).join(',')+
   ` WHERE id=$${keys.length+1} AND user_id=$${keys.length+2} AND status='approved'
   RETURNING id,scholarship_id,hourly_rate,calendly_link,qr_payment_url`,[...values,serviceId,req.user.id]);
  if(!r.rows.length) throw bad('Không tìm thấy dịch vụ đã duyệt của bạn.',404);
  res.json({success:true,data:r.rows[0]});
});

async function scholarship(client, scholarshipId) {
  if(!(await client.query("SELECT id FROM scholarships WHERE id=$1 AND status='published' FOR SHARE",[scholarshipId])).rows.length) throw bad('Không tìm thấy học bổng công khai.',404);
}
exports.scholarshipComments=route(async(req,res)=>{
  const scholarshipId=id(req.params.id), p=paging(req);
  await scholarship(pool,scholarshipId);
  const from=' FROM scholarship_comments c JOIN users u ON u.id=c.user_id WHERE c.scholarship_id=$1 AND u.is_active';
  const count=await pool.query('SELECT COUNT(*)::int AS total'+from,[scholarshipId]);
  const rows=await pool.query('SELECT c.*,u.full_name AS user_name,u.username AS user_username,u.avatar_url AS user_avatar,u.role AS user_role'+from+
   ' ORDER BY c.id ASC LIMIT $2 OFFSET $3',[scholarshipId,p.limit,p.offset]);
  list(res,p,rows.rows,count.rows[0].total);
});
exports.writeScholarshipComment=route(async(req,res)=>{
  const scholarshipId=id(req.params.id), commentId=req.params.commentId?id(req.params.commentId):null;
  const content=req.method==='DELETE'?null:text(body(req,['content']).content,3000);
  const comment=await transaction(async client=>{
    await scholarship(client,scholarshipId);
    let r;
    if(req.method==='POST') r=await client.query('INSERT INTO scholarship_comments(scholarship_id,user_id,content) VALUES($1,$2,$3) RETURNING *',[scholarshipId,req.user.id,content]);
    else if(req.method==='PATCH') r=await client.query('UPDATE scholarship_comments SET content=$1,updated_at=NOW() WHERE id=$2 AND scholarship_id=$3 AND user_id=$4 RETURNING *',[content,commentId,scholarshipId,req.user.id]);
    else r=await client.query('DELETE FROM scholarship_comments WHERE id=$1 AND scholarship_id=$2 AND user_id=$3 RETURNING id',[commentId,scholarshipId,req.user.id]);
    if(!r.rows.length) throw bad('Không tìm thấy bình luận của bạn.',404);
    return r.rows[0];
  });
  res.status(req.method==='POST'?201:200).json({success:true,data:comment});
});
