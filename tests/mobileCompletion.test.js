const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const path=require('node:path');
const express=require('express');
const jwt=require('jsonwebtoken');
const {PGlite}=require('@electric-sql/pglite');

test('mobile completion APIs enforce ownership, publication, transitions and privacy', {timeout:60000}, async t=>{
  const db=new PGlite(); t.after(()=>db.close());
  await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));
  await db.exec(await fs.readFile(path.join(__dirname,'../migrations/20261204_mobile_api_completion.sql'),'utf8'));
  await db.exec('SET search_path TO public');
  // One connection per transaction, also serializing standalone queries.
  let tail=Promise.resolve();
  async function connect(){const prior=tail;let release;tail=new Promise(r=>release=r);await prior;return {query:(sql,args)=>db.query(sql,args),release};}
  const pool={connect,query:async(sql,args)=>{const c=await connect();try{return await c.query(sql,args);}finally{c.release();}}};
  const key=require.resolve('../src/config/db'); require.cache[key]={id:key,filename:key,loaded:true,exports:pool};
  process.env.JWT_SECRET='mobile-completion-test-secret';
  await db.exec(`INSERT INTO users(id,email,password_hash,full_name,username,role,is_mentor) OVERRIDING SYSTEM VALUE VALUES
   (9001,'a@test.local','hash','A','person_a','user',false),
   (9002,'b@test.local','hash','B','person_b','mentor',true),
   (9003,'c@test.local','hash','C','person_c','user',false);
   INSERT INTO scholarships(id,title,status,official_url,deadline) OVERRIDING SYSTEM VALUE VALUES
    (9001,'Public','published','https://example.org/award','2099-01-01'),(9002,'Private','pending',NULL,NULL);
   INSERT INTO mentor_verifications(id,user_id,scholarship_id,evidence_file_url,status) OVERRIDING SYSTEM VALUE VALUES
    (9001,9002,9001,'/uploads/private.pdf','approved');
   INSERT INTO mentee_applications(id,mentee_id,mentor_id,scholarship_id,cv_file_url) OVERRIDING SYSTEM VALUE VALUES
    (9001,9001,9002,9001,'/uploads/cv.pdf');`);
  const app=express();app.use(express.json());
  for(const [route,file] of [['auth','authRoutes'],['users','userRoutes'],['posts','postRoutes'],['mentors','mentorRoutes'],['scholarships','scholarshipRoutes'],['mentoring','mentoringRoutes']]) app.use('/api/'+route,require('../src/routes/'+file));
  app.use((error,req,res,next)=>res.status(500).json({error:error.message}));
  const server=app.listen(0,'127.0.0.1'); await new Promise(resolve=>server.once('listening',resolve)); t.after(()=>new Promise(r=>server.close(r)));
  const base='http://127.0.0.1:'+server.address().port;
  async function request(method,url,actor=9001,body){
    const headers={};if(actor)headers.Authorization='Bearer '+jwt.sign({id:actor},process.env.JWT_SECRET);
    if(body!==undefined)headers['Content-Type']='application/json';
    const r=await fetch(base+'/api'+url,{method,headers,...(body!==undefined?{body:JSON.stringify(body)}:{})});
    const value=await r.json();return {status:r.status,...value};
  }
  let post,comment,reply;
  await t.test('registration atomically persists optional contact fields; /me can read them',async()=>{
    let r=await request('POST','/auth/register',null,{email:'new@test.local',password:'ValidPassword123',full_name:'New',username:'new_person',phone:'+84912345678',birth_date:'2005-01-02'});
    assert.equal(r.status,201);assert.equal(r.data.user.phone,'+84912345678');
    const userId=r.data.user.id;
    r=await request('GET','/auth/me',userId);assert.equal(r.status,200);assert.equal(r.data.phone,'+84912345678');
    await db.exec(await fs.readFile(path.join(__dirname,'../migrations/20261204_mobile_api_completion.sql'),'utf8'));
    assert.equal((await db.query('SELECT phone FROM users WHERE id=$1',[userId])).rows[0].phone,'+84912345678');
  });
  await t.test('profile accepts valid private fields; public profiles never expose phone or birth date',async()=>{
    let r=await request('PUT','/users/profile',9001,{phone:'+84 912345678',birth_date:'2005-01-02',experience_role:'Intern',experience_organization:'UIT'});
    assert.equal(r.status,200); assert.equal(r.data.phone,'+84 912345678');
    r=await request('GET','/users/9001/public',9002);assert.equal(r.status,200);
    assert.equal(r.data.experience_role,'Intern');assert.equal(r.data.phone,undefined);assert.equal(r.data.birth_date,undefined);
    for(const body of [{birth_date:'2026-02-30'},{birth_date:'2999-01-01'},{phone:'bad'},{role:'admin'}])assert.equal((await request('PUT','/users/profile',9001,body)).status,400);
  });
  await t.test('follows are idempotent, exclude self and hide disabled accounts from counts/lists',async()=>{
    assert.equal((await request('PUT','/users/9002/follow',null)).status,401);
    assert.equal((await request('PUT','/users/9001/follow')).status,400);
    for(let i=0;i<2;i++)assert.equal((await request('PUT','/users/9002/follow')).status,200);
    let r=await request('GET','/users/9002/public');assert.equal(r.data.follower_count,1);assert.equal(r.data.is_following,true);
    r=await request('GET','/users/9002/connections/followers');assert.equal(r.total,1);assert.equal(r.data[0].email,undefined);
    await db.query('UPDATE users SET is_active=false WHERE id=9001');
    r=await request('GET','/users/9002/public',9003);assert.equal(r.data.follower_count,0);
    await db.query('UPDATE users SET is_active=true WHERE id=9001');
    assert.equal((await request('DELETE','/users/9002/follow')).status,200);
  });
  await t.test('mentor service edits are scoped to an approved service owned by the current mentor',async()=>{
    assert.equal((await request('PATCH','/mentors/services/9001',9001,{hourly_rate:5})).status,403);
    let r=await request('PATCH','/mentors/services/9001',9002,{hourly_rate:'100.50',calendly_link:'https://example.org/book'});
    assert.equal(r.status,200);assert.equal(Number(r.data.hourly_rate),100.5);
    for(const data of [{hourly_rate:-1},{hourly_rate:true},{qr_payment_url:'javascript:alert(1)'},{status:'approved'}])assert.equal((await request('PATCH','/mentors/services/9001',9002,data)).status,400);
    assert.equal((await request('GET','/mentors/services/mine',9002)).data.length,1);
  });
  await t.test('only mentee can cancel a pending application; cancellation does not complete mentoring',async()=>{
    assert.equal((await request('PATCH','/mentoring/applications/9001/progress',9002,{action:'cancel'})).status,409);
    const r=await request('PATCH','/mentoring/applications/9001/progress',9001,{action:'cancel'});
    assert.equal(r.status,200);assert.equal(r.data.status,'cancelled');assert.equal(r.data.mentoring_completed_at,null);
    assert.equal((await request('PATCH','/mentoring/applications/9001/progress',9001,{action:'cancel'})).status,409);
  });
  await t.test('post bookmarks only expose public posts; edits return to pending and rebuild mentions',async()=>{
    const created=await request('POST','/posts',9001,{title:'Original',content:'Hello @person_b'});assert.equal(created.status,201);post=created.data.id;
    assert.equal((await request('PUT',`/posts/${post}/bookmark`,9002)).status,404);
    await db.query("UPDATE posts SET moderation_status='published' WHERE id=$1",[post]);
    assert.equal((await request('PUT',`/posts/${post}/bookmark`,9002)).status,200);
    assert.equal((await request('PUT',`/posts/${post}/bookmark`,9002)).status,200);
    let r=await request('GET','/posts/bookmarks',9002);assert.equal(r.total,1);assert.equal(r.data[0].is_saved,true);
    r=await request('GET',`/posts/${post}`,9002);assert.equal(r.data.is_saved,true);
    assert.equal((await request('PATCH',`/posts/${post}`,9002,{title:'x',content:'x'})).status,404);
    r=await request('PATCH',`/posts/${post}`,9001,{title:'Updated',content:'Hello @person_c'});assert.equal(r.status,200);assert.equal(r.data.moderation_status,'pending');
    assert.equal((await request('GET','/posts/bookmarks',9002)).total,0);
    assert.equal((await db.query('SELECT username FROM post_mentions WHERE post_id=$1',[post])).rows[0].username,'person_c');
    await db.query("UPDATE posts SET moderation_status='published' WHERE id=$1",[post]);
  });
  await t.test('deleting own comment keeps another user reply and fixes the counter; edits reject outsiders',async()=>{
    comment=(await request('POST',`/posts/${post}/comments`,9001,{content:'parent'})).data.id;
    reply=(await request('POST',`/posts/${post}/comments`,9002,{content:'reply',parent_id:comment})).data.id;
    assert.equal((await request('PATCH',`/posts/${post}/comments/${comment}`,9002,{content:'steal'})).status,404);
    assert.equal((await request('PATCH',`/posts/${post}/comments/${comment}`,9001,{content:'edited'})).status,200);
    let r=await request('DELETE',`/posts/${post}/comments/${comment}`);assert.equal(r.status,200);assert.equal(r.comment_count,1);
    r=await request('GET',`/posts/${post}/comments`);assert.equal(r.data.length,2);
    assert.equal(r.data[0].content,'[Bình luận đã xóa]');assert.equal(r.data[1].id,reply);
    assert.equal((await request('PATCH',`/posts/${post}/comments/${comment}`,9001,{content:'restore'})).status,404);
  });
  await t.test('scholarship comments check publication and ownership; no cross-scholarship mutation',async()=>{
    assert.equal((await request('POST','/scholarships/9002/comments',9001,{content:'x'})).status,404);
    assert.equal((await request('POST','/scholarships/9001/comments',null,{content:'x'})).status,401);
    let r=await request('POST','/scholarships/9001/comments',9001,{content:'Question'});assert.equal(r.status,201);const cid=r.data.id;
    assert.equal((await request('PATCH',`/scholarships/9001/comments/${cid}`,9002,{content:'x'})).status,404);
    assert.equal((await request('PATCH',`/scholarships/9001/comments/${cid}`,9001,{content:'Changed'})).status,200);
    r=await request('GET','/scholarships/9001/comments',null);assert.equal(r.total,1);assert.equal(r.data[0].content,'Changed');
    assert.equal((await request('DELETE',`/scholarships/9001/comments/${cid}`)).status,200);
  });
  await t.test('post deletion checks owner and cascades dependent bookmarks and comments',async()=>{
    assert.equal((await request('DELETE',`/posts/${post}`,9002)).status,404);
    assert.equal((await request('DELETE',`/posts/${post}`)).status,200);
    assert.equal((await db.query('SELECT id FROM comments WHERE id=$1',[reply])).rows.length,0);
    assert.equal((await request('GET','/posts/bookmarks',9002)).total,0);
    for(const url of ['/posts/bookmarks?limit=0','/users/9002/connections/followers?page=-1','/scholarships/9001/comments?limit=101'])assert.equal((await request('GET',url)).status,400);
  });
});
