const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');const express=require('express'),jwt=require('jsonwebtoken');

test('Home banners are admin-curated and mentor highlights use evidence instead of XP',async t=>{
 const db=new PGlite();await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));await db.exec('SET search_path TO public');
 const pool={query:(sql,args)=>db.query(sql,args),connect:async()=>({query:(sql,args)=>db.query(sql,args),release(){}})};
 const key=require.resolve('../src/config/db');require.cache[key]={id:key,filename:key,loaded:true,exports:pool};
 const prior=process.env.JWT_SECRET;process.env.JWT_SECRET='home-fixture-only-secret';
 const app=express();app.use(express.json());
 app.use('/api/scholarships',require('../src/routes/scholarshipRoutes'));
 app.use('/api/admin/scholarships',require('../src/routes/adminScholarshipRoutes'));
 app.use('/api/mentors',require('../src/routes/mentorRoutes'));
 const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));const base='http://127.0.0.1:'+server.address().port;
 t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();if(prior===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=prior;});
 const user=async(name,role='user',extra={})=>(await db.query('INSERT INTO users(email,password_hash,full_name,role,is_mentor,xp_points,is_active) VALUES($1,$2,$3,$4,$5,$6,$7) RETURNING id',[name+'@example.test','fixture',name,role,role==='mentor',extra.xp||0,extra.active!==false])).rows[0].id;
 const admin=await user('admin','admin'),student=await user('student');
 const token=id=>jwt.sign({id,v:0},process.env.JWT_SECRET);
 async function api(url,{actor,body,method='GET',status=200}={}){const res=await fetch(base+url,{method,headers:{...(actor?{Authorization:'Bearer '+token(actor)}:{}),...(body?{'Content-Type':'application/json'}:{})},body:body?JSON.stringify(body):undefined});const data=await res.json();assert.equal(res.status,status,url+': '+JSON.stringify(data));return data;}
 async function schol(title,status='published',deadline='2099-01-01'){return(await db.query('INSERT INTO scholarships(title,status,deadline,official_url) VALUES($1,$2,$3,$4) RETURNING id',[title,status,deadline,'https://school.test/'+title])).rows[0].id;}
 const a=await schol('A'),b=await schol('B'),expired=await schol('Expired','published','2000-01-01'),unknown=await schol('Unknown','published',null),pending=await schol('Pending','pending'),archived=await schol('Archived','archived');
 await t.test('migration does not select banners automatically; only approved current scholarships can be pinned',async()=>{
  assert.deepEqual((await api('/api/scholarships/featured')).data,[]);
  await api('/api/admin/scholarships/'+a,{method:'PUT',body:{home_featured_order:1},status:401});
  await api('/api/admin/scholarships/'+a,{actor:student,method:'PUT',body:{home_featured_order:1},status:403});
  for(const [id,slot]of [[a,2],[b,1]])await api('/api/admin/scholarships/'+id,{actor:admin,method:'PUT',body:{home_featured_order:slot}});
  const feed=await api('/api/scholarships/featured');assert.deepEqual(feed.data.map(r=>r.id),[b,a]);assert.ok(feed.data.every(r=>!('original_content_html'in r)));
  for(const id of [expired,unknown,pending,archived])await api('/api/admin/scholarships/'+id,{actor:admin,method:'PUT',body:{home_featured_order:3},status:400});
  for(const slot of [0,6,true,[],{},'2.5'])await api('/api/admin/scholarships/'+a,{actor:admin,method:'PUT',body:{home_featured_order:slot},status:400});
  await api('/api/admin/scholarships',{actor:admin,method:'POST',body:{title:'Cannot pin new draft',home_featured_order:3},status:400});
 });
 await t.test('slot conflicts are explicit and atomic; filter, removal and migration rerun preserve choices',async()=>{
  const conflict=await api('/api/admin/scholarships/'+a,{actor:admin,method:'PUT',body:{title:'Must not change',home_featured_order:1},status:409});assert.equal(conflict.code,'HOME_BANNER_SLOT_OCCUPIED');
  assert.equal((await db.query('SELECT title FROM scholarships WHERE id=$1',[a])).rows[0].title,'A');
  const selected=await api('/api/admin/scholarships?home_featured=true',{actor:admin});assert.equal(selected.total,2);
  await db.exec(await fs.readFile(path.join(__dirname,'../migrations/20261205_home_featured_scholarships.sql'),'utf8'));
  assert.deepEqual((await api('/api/scholarships/featured')).data.map(r=>r.id),[b,a]);
  await api('/api/admin/scholarships/'+a,{actor:admin,method:'PUT',body:{home_featured_order:null}});
  assert.deepEqual((await api('/api/scholarships/featured')).data.map(r=>r.id),[b]);
  await api('/api/admin/scholarships/'+a,{actor:admin,method:'PUT',body:{home_featured_order:2}});
  // A later state/deadline change automatically removes that existing choice.
  await db.query("UPDATE scholarships SET status='archived' WHERE id=$1",[a]);
  assert.equal((await db.query('SELECT home_featured_order FROM scholarships WHERE id=$1',[a])).rows[0].home_featured_order,null);
  await db.query("UPDATE scholarships SET status='published' WHERE id=$1",[a]);
  await api('/api/admin/scholarships/'+a,{actor:admin,method:'PUT',body:{home_featured_order:2}});
  await api('/api/admin/scholarships/'+a,{actor:admin,method:'PUT',body:{deadline:'2000-01-01'}});
  assert.equal((await db.query('SELECT home_featured_order FROM scholarships WHERE id=$1',[a])).rows[0].home_featured_order,null);
  await db.query("UPDATE scholarships SET deadline='2099-01-01' WHERE id=$1",[a]);
 });
 await t.test('featured mentors require five valid reviews plus an active approved service; ties use count, not XP',async()=>{
  const many=await user('many','mentor'),few=await user('few','mentor',{xp:99999}),single=await user('single','mentor',{xp:999999}),old=await user('old','mentor'),locked=await user('locked','mentor',{active:false}),waiting=await user('waiting','mentor'),invalid=await user('invalid','mentor');
  const mentees=[];for(let i=0;i<6;i++)mentees.push(await user('mentee'+i));
  async function verify(id,scholarship,status='approved'){await db.query('INSERT INTO mentor_verifications(user_id,scholarship_id,status,evidence_file_url) VALUES($1,$2,$3,$4)',[id,scholarship,status,'fixture.pdf']);}
  for(const id of [many,few,single,locked,invalid])await verify(id,a);
  await verify(few,expired);await verify(old,expired);await verify(waiting,pending);
  async function reviews(id,count,rating,status='completed'){
   for(let i=0;i<count;i++){const application=(await db.query('INSERT INTO mentee_applications(mentee_id,mentor_id,scholarship_id,cv_file_url,status) VALUES($1,$2,$3,$4,$5) RETURNING id',[mentees[i],id,a,'fixture.pdf',status])).rows[0].id;await db.query('INSERT INTO mentor_reviews(mentor_id,mentee_id,application_id,rating) VALUES($1,$2,$3,$4)',[id,mentees[i],application,rating]);}
  }
  await reviews(many,6,4);await reviews(few,5,4);await reviews(single,1,5);await reviews(old,5,5);await reviews(locked,5,5);await reviews(waiting,5,5);await reviews(invalid,5,5,'pending');
  const feed=await api('/api/mentors?featured=true&page=1&limit=5');assert.deepEqual(feed.data.map(r=>r.id),[many,few]);assert.equal(feed.featured_criteria.minimum_reviews,5);
  assert.ok(feed.data.every(r=>r.scholarship_id===a)); // Expired newer verification is skipped inside LATERAL.
  assert.equal(feed.data[0].total_reviews,6);assert.equal(feed.data[1].total_reviews,5);
  const detail=await api('/api/mentors/'+few);assert.equal(detail.data.mentor.scholarship_id,a);assert.equal(detail.data.mentor.total_reviews,5);
  assert.equal(detail.data.mentor.avg_rating,feed.data[1].avg_rating);
  await api('/api/mentors?featured=invalid',{status:400});
  assert.ok((await api('/api/mentors?featured=true&scholarship_id='+a)).data.some(r=>r.id===few));
  await db.query('UPDATE users SET is_active=false WHERE id=$1',[many]);
  assert.deepEqual((await api('/api/mentors?featured=true')).data.map(r=>r.id),[few]);
 });
});
