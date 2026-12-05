const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {REMINDER_SQL}=require('../src/services/scholarshipReminderService');
test('deadline reminders are opt-in, current, atomic and durable; decision notices are explicit',async t=>{
 const db=new PGlite();await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));await db.exec('SET search_path TO public');t.after(()=>db.close());
 const user=async(name)=>(await db.query(`INSERT INTO users(email,password_hash,full_name) VALUES($1,'fixture',$1) RETURNING id`,[name+'@example.test'])).rows[0].id;
 const mentee=await user('mentee'),mentor=await user('mentor');
 const schol=async(name,deadline,status='published')=>(await db.query('INSERT INTO scholarships(title,status,deadline,official_url) VALUES($1,$2,$3,$4) RETURNING id',[name,status,deadline,'https://school.example/'+name])).rows[0].id;
 const current=await schol('Current','2090-01-08'),old=await schol('Old','2089-01-01'),pending=await schol('Pending','2090-01-08','pending'),unknown=await schol('Unknown',null);
 for(const id of [current,old,pending,unknown])await db.query('INSERT INTO saved_scholarships(user_id,scholarship_id) VALUES($1,$2)',[mentee,id]);
 const run=day=>db.query(REMINDER_SQL,[day]);
 await t.test('only opted-in saved current scholarships produce one notification per deadline/milestone',async()=>{
  assert.equal((await run('2090-01-01')).rows.length,0);
  await db.query('INSERT INTO notification_preferences VALUES($1,true)',[mentee]);
  assert.equal((await run('2090-01-01')).rows.length,1);
  assert.equal((await run('2090-01-01')).rows.length,0);
  await db.exec(await fs.readFile(path.join(__dirname,'../migrations/20261205_notification_completion.sql'),'utf8'));
  assert.equal((await run('2090-01-06')).rows.length,0);
  await db.query('DELETE FROM saved_scholarships WHERE user_id=$1 AND scholarship_id=$2',[mentee,current]);
  assert.equal((await run('2090-01-07')).rows.length,0);
  await db.query('INSERT INTO saved_scholarships(user_id,scholarship_id) VALUES($1,$2)',[mentee,current]);
  assert.equal((await run('2090-01-07')).rows.length,1);
  assert.equal((await run('2090-01-08')).rows.length,0);
  const notices=await db.query("SELECT * FROM notifications WHERE type='scholarship_deadline'");
  assert.equal(notices.rows.length,2);assert.match(notices.rows[1].content,/còn 1 ngày/);assert.equal(notices.rows[0].reference_id,current);
 });
 await t.test('restart catch-up uses remaining days, skips locked users and honors disabled preference',async()=>{
  await db.query('UPDATE scholarships SET deadline=$2 WHERE id=$1',[current,'2090-02-08']);
  await db.query('UPDATE notification_preferences SET deadline_reminders=false');assert.equal((await run('2090-02-05')).rows.length,0);
  await db.query('UPDATE notification_preferences SET deadline_reminders=true');await db.query('UPDATE users SET is_active=false WHERE id=$1',[mentee]);assert.equal((await run('2090-02-05')).rows.length,0);
  await db.query('UPDATE users SET is_active=true WHERE id=$1',[mentee]);assert.equal((await run('2090-02-05')).rows.length,1);
  assert.match((await db.query('SELECT content FROM notifications ORDER BY id DESC LIMIT 1')).rows[0].content,/còn 3 ngày/);
 });
 await t.test('mentee application and verification decisions notify the correct participant without duplicate no-op writes',async()=>{
  const id=(await db.query(`INSERT INTO mentee_applications(mentee_id,mentor_id,scholarship_id,cv_file_url) VALUES($1,$2,$3,'fixture.pdf') RETURNING id`,[mentee,mentor,current])).rows[0].id;
  let notice=(await db.query('SELECT * FROM notifications ORDER BY id DESC LIMIT 1')).rows[0];assert.equal(notice.user_id,mentor);assert.match(notice.title,/mentee đăng ký/);
  await db.query("UPDATE mentee_applications SET status='accepted' WHERE id=$1",[id]);notice=(await db.query('SELECT * FROM notifications ORDER BY id DESC LIMIT 1')).rows[0];assert.equal(notice.user_id,mentee);assert.match(notice.title,/chấp nhận/);
  const before=(await db.query('SELECT COUNT(*)::int n FROM notifications')).rows[0].n;
  await db.query("UPDATE mentee_applications SET status='accepted' WHERE id=$1",[id]);assert.equal((await db.query('SELECT COUNT(*)::int n FROM notifications')).rows[0].n,before);
  const v=(await db.query(`INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url) VALUES($1,$2,'fixture.pdf') RETURNING id`,[mentor,current])).rows[0].id;
  for(const [status,label]of [['approved',/được duyệt/],['rejected',/bị từ chối/]]) {await db.query("UPDATE mentor_verifications SET status=$2,admin_note='Thiếu minh chứng hợp lệ' WHERE id=$1",[v,status]);notice=(await db.query('SELECT * FROM notifications ORDER BY id DESC LIMIT 1')).rows[0];assert.equal(notice.user_id,mentor);assert.match(notice.title,label);if(status==='rejected')assert.match(notice.content,/Thiếu minh chứng hợp lệ/);}
 });
 await t.test('preferences API is authenticated, validates booleans, and isolates owners',async()=>{
  const key=require.resolve('../src/config/db');require.cache[key]={id:key,filename:key,loaded:true,exports:{query:(sql,args)=>db.query(sql,args)}};
  const express=require('express'),jwt=require('jsonwebtoken');const oldSecret=process.env.JWT_SECRET;process.env.JWT_SECRET='notifications-fixture-secret';
  const app=express();app.use(express.json());app.use('/api',require('../src/routes/mobileRoutes'));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const url='http://127.0.0.1:'+server.address().port+'/api/notifications/preferences';
  try {
   assert.equal((await fetch(url)).status,401);
   const headers={Authorization:'Bearer '+jwt.sign({id:mentor,v:0},process.env.JWT_SECRET),'Content-Type':'application/json'};
   assert.deepEqual((await(await fetch(url,{headers})).json()).data,{deadline_reminders:false});
   assert.equal((await fetch(url,{method:'PUT',headers,body:JSON.stringify({deadline_reminders:'true'})})).status,400);
   const result=await fetch(url,{method:'PUT',headers,body:JSON.stringify({deadline_reminders:true,user_id:mentee})});assert.equal(result.status,200);
   assert.equal((await db.query('SELECT deadline_reminders FROM notification_preferences WHERE user_id=$1',[mentor])).rows[0].deadline_reminders,true);
  }finally{server.closeAllConnections();await new Promise(r=>server.close(r));if(oldSecret===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=oldSecret;}
 });

});
