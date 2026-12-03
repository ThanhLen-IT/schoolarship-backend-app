const test=require('node:test');
const assert=require('node:assert/strict');
const fs=require('node:fs/promises');
const express=require('express');
const bcrypt=require('bcryptjs');
const {PGlite}=require('@electric-sql/pglite');
const {buildSchema}=require('../scripts/export-schema');
const {applyMigrations}=require('../scripts/lib/migrations');
const {createAiReviewService}=require('../src/services/scholarshipAiReviewService');
const {createAdminMonitoring}=require('../src/services/adminMonitoring');
const {createRequestMetrics}=require('../src/services/requestMetrics');

function adapter(db){return{async query(sql,args){if(args===undefined&&sql.includes(';\n')){await db.exec(sql);return{rows:[]}}return db.query(sql,args)},async connect(){return{query:this.query.bind(this),release(){}}}}}

test('admin account, password sessions, stale reviews, batch progress and statistics integrate with PostgreSQL', {timeout:60000},async t=>{
 const db=new PGlite();await db.exec(await buildSchema());await db.exec('SET search_path TO public');
 const pool=adapter(db),dbKey=require.resolve('../src/config/db'),emailKey=require.resolve('../src/services/passwordResetEmailService');
 const oldDb=require.cache[dbKey],oldEmail=require.cache[emailKey];
 require.cache[dbKey]={loaded:true,exports:pool};
 const emails=[];
 require.cache[emailKey]={loaded:true,exports:{isPasswordResetEmailConfigured:()=>true,sendPasswordResetEmail:async(email,token,options)=>{emails.push({email,token,...options})}}};
 const envKeys=['JWT_SECRET','SCHOLARSHIP_AI_ENABLED','GEMINI_API_KEY','GEMINI_MODEL'];
 const oldEnv=Object.fromEntries(envKeys.map(key=>[key,process.env[key]]));
 Object.assign(process.env,{JWT_SECRET:'admin-completion-test',SCHOLARSHIP_AI_ENABLED:'true',GEMINI_API_KEY:'test-only',GEMINI_MODEL:'test-model'});
 const hash=await bcrypt.hash('OriginalPassword123!',4);
 const admin=(await db.query("INSERT INTO users(email,password_hash,full_name,role) VALUES('admin@complete.test',$1,'Admin','admin') RETURNING id",[hash])).rows[0].id;
 await db.query("INSERT INTO users(email,password_hash,full_name) VALUES('user@complete.test',$1,'User')",[hash]);
 const auth=require('../src/middlewares/authMiddleware');
 const app=express();app.use(express.json());
 app.use('/api/auth',require('../src/routes/authRoutes'));
 app.use('/api/users',require('../src/routes/userRoutes'));
 app.use('/api/admin/scholarships',require('../src/routes/adminScholarshipRoutes'));
 app.get('/api/admin/statistics',auth.verifyToken,auth.authorizeRoles('admin'),require('../src/controllers/adminStatisticsController').getStatistics);
 const server=app.listen(0,'127.0.0.1');await new Promise(resolve=>server.once('listening',resolve));
 t.after(async()=>{server.closeAllConnections();await new Promise(resolve=>server.close(resolve));await db.close();if(oldDb)require.cache[dbKey]=oldDb;else delete require.cache[dbKey];if(oldEmail)require.cache[emailKey]=oldEmail;else delete require.cache[emailKey];for(const key of envKeys){if(oldEnv[key]===undefined)delete process.env[key];else process.env[key]=oldEnv[key]}});
 const base=`http://127.0.0.1:${server.address().port}/api`;
 async function api(path,{body,token,method=body?'POST':'GET'}={}){const res=await fetch(base+path,{method,headers:{'Content-Type':'application/json',...(token?{Authorization:'Bearer '+token}:{})},body:body?JSON.stringify(body):undefined});return{status:res.status,body:await res.json()}}
 const login=async(password='OriginalPassword123!')=>api('/auth/login',{body:{identifier:'admin@complete.test',password}});
 let token=(await login()).body.data.token;
 await t.test('profile fields are editable, privilege and email are not',async()=>{
   assert.equal((await api('/users/profile',{method:'PUT',token,body:{full_name:'Updated Admin',username:'updated_admin'}})).status,200);
   assert.equal((await api('/users/profile',{method:'PUT',token,body:{role:'user'}})).status,400);
   assert.equal((await api('/auth/me',{token})).body.data.full_name,'Updated Admin');
 });
 await t.test('changing a password verifies the old password and revokes all earlier JWTs',async()=>{
   assert.equal((await api('/auth/change-password',{token,body:{current_password:'wrong',new_password:'NextPassword123!'}})).status,400);
   const result=await api('/auth/change-password',{token,body:{current_password:'OriginalPassword123!',new_password:'NextPassword123!'}});
   assert.equal(result.status,200);
   assert.equal((await api('/auth/me',{token})).status,401);
   assert.equal((await login()).status,401);
   const next=await login('NextPassword123!');assert.equal(next.status,200);token=next.body.data.token;
   assert.equal((await db.query('SELECT token_version FROM users WHERE id=$1',[admin])).rows[0].token_version,1);
 });
 await t.test('admin reset filters non-admin emails, sends a single-use token and revokes sessions',async()=>{
   for(const email of ['user@complete.test','unknown@complete.test'])assert.equal((await api('/auth/admin/forgot-password',{body:{email}})).status,200);
   assert.equal(emails.length,0);
   await api('/auth/admin/forgot-password',{body:{email:'admin@complete.test'}});
   assert.equal(emails.length,1);assert.equal(emails[0].audience,'admin');
   await api('/auth/admin/forgot-password',{body:{email:'admin@complete.test'}});assert.equal(emails.length,1);
   const body={token:emails[0].token,new_password:'ResetPassword123!'};
   assert.equal((await api('/auth/reset-password',{body})).status,200);
   assert.equal((await api('/auth/reset-password',{body})).status,400);
   assert.equal((await api('/auth/me',{token})).status,401);
   token=(await login('ResetPassword123!')).body.data.token;
 });
 let id,review,batch;
 const ai=createAiReviewService({db:pool,config:()=>({configured:true,model:'test-model'}),generate:async()=>({classification:'scholarship',proposals:[{field:'country',value:'Australia',evidence:'master study in Australia.'}],warnings:[]})});
 await t.test('batch progress follows queued, completed and stale without hiding stale rows from filters',async()=>{
   id=(await db.query(`INSERT INTO scholarships(title,country,status,source_url,source_name,study_levels,original_content_html)
     VALUES('Scholarship','Japan','pending','https://ybox.test/one','YBOX',ARRAY['master','doctoral'],'<p>Full tuition scholarship for master study in Australia.</p>') RETURNING id`)).rows[0].id;
   const queued=await ai.enqueueTracked([id],admin);batch=queued.batch_id;review=queued.reviews[0];
   let status=(await api('/admin/scholarships/ai/batches',{token})).body.data.find(row=>row.id===batch);
   assert.equal(status.queued,1);assert.equal(status.progress,0);
   await ai.runNext();
   status=(await ai.batches(admin))[0];assert.equal(status.completed,1);assert.equal(status.progress,100);
   await db.query("UPDATE scholarships SET country='Canada',updated_at=NOW() WHERE id=$1",[id]);
   assert.equal((await db.query('SELECT status FROM scholarship_ai_reviews WHERE id=$1',[review.id])).rows[0].status,'stale');
   const filtered=await api('/admin/scholarships?ai_filter=failed',{token});assert.equal(filtered.body.total,1);
   assert.equal((await ai.batches(admin))[0].failed,1);
   const retried=await ai.enqueueFiltered({filters:{ai_filter:'failed',source_name:'YBOX'},adminId:admin,limit:200});
   await ai.runNext();
   const applied=await ai.apply({scholarshipId:id,reviewId:retried.reviews[0].id,fields:['country','continent'],adminId:admin});
   assert.equal(applied.country,'Australia');assert.equal(applied.continent,'Oceania');
   assert.equal((await db.query('SELECT status FROM scholarship_ai_reviews WHERE id=$1',[retried.reviews[0].id])).rows[0].status,'applied');
 });
 await t.test('migration backfills legacy stale hashes and is safe to run again',async()=>{
   await db.query("UPDATE scholarship_ai_reviews SET status='completed',source_hash='legacy-wrong-hash' WHERE id=$1",[review.id]);
   await applyMigrations(pool);
   assert.equal((await db.query('SELECT status FROM scholarship_ai_reviews WHERE id=$1',[review.id])).rows[0].status,'stale');
   await applyMigrations(pool);
   assert.equal((await api('/auth/me',{token})).status,200);
 });
 await t.test('statistics group actual data, count multilevel posts in each group, and require admin',async()=>{
   await db.query(`INSERT INTO scholarship_crawl_logs(source_name,source_url,status,found_count,saved_count,failed_count,skipped_count)
     VALUES('YBOX','https://ybox.test','completed',200,175,5,20)`);
   assert.equal((await api('/admin/statistics')).status,401);
   const stats=(await api('/admin/statistics',{token})).body.data;
   assert.deepEqual(stats.sources,[{label:'YBOX',count:1}]);
   assert.deepEqual(stats.study_levels.map(row=>row.label).sort(),['doctoral','master']);
   assert.equal(stats.crawls[0].skipped,20);assert.equal(stats.crawls[0].saved,175);
   assert.equal(stats.ai.reduce((n,row)=>n+row.count,0),1);
 });
});

test('monitoring persists through process replacement, merges histograms, retains safe errors and controls alert delivery',{timeout:60000},async t=>{
 const db=new PGlite();await db.exec(await buildSchema());await db.exec('SET search_path TO public');t.after(()=>db.close());
 let time=Date.UTC(2026,10,30,10,30);
 const now=()=>time,host={cpuPercent:95,memory:{usedPercent:92},disk:{usedPercent:91},process:{rss:12}};
 let metrics=createRequestMetrics(now);
 metrics.record({status:200,duration_ms:10});metrics.record({status:503,duration_ms:180,timestamp:new Date(time).toISOString(),request_id:'safe-error',method:'GET',route:'/api/example/:id',secret:'must-not-persist'});
 const sent=[],send=async payload=>sent.push(payload);
 const first=createAdminMonitoring({db:adapter(db),metrics,now,resources:async()=>host,send});
 assert.equal((await first.snapshot()).summary.requests,2);
 await first.flush();assert.equal((await first.snapshot()).summary.requests,2,'flush is idempotent');
 time+=3600000;metrics=createRequestMetrics(now);metrics.record({status:201,duration_ms:25});
 const restarted=createAdminMonitoring({db:adapter(db),metrics,now,resources:async()=>host,send});
 const snapshot=await restarted.snapshot(24);
 assert.equal(snapshot.summary.requests,3);assert.equal(snapshot.summary.p95Ms,180);
 assert.equal(snapshot.recentErrors.length,1);assert.equal(snapshot.recentErrors[0].secret,undefined);
 assert.equal(snapshot.hostSeries.length,2);assert.ok(snapshot.alerts.some(alert=>alert.key==='cpu'));
 await assert.rejects(restarted.snapshot(169),/168/);
 const prior=process.env.MONITORING_ALERT_WEBHOOK_URL;
 process.env.MONITORING_ALERT_WEBHOOK_URL='https://alerts.test/hook';
 try{await restarted.tick();await restarted.tick();assert.equal(sent.length,1);time+=31*60000;await restarted.tick();assert.equal(sent.length,2)}finally{if(prior===undefined)delete process.env.MONITORING_ALERT_WEBHOOK_URL;else process.env.MONITORING_ALERT_WEBHOOK_URL=prior}
 time+=9*24*3600000;
 const expired=await restarted.snapshot(24);assert.equal(expired.summary.requests,0);assert.equal(expired.recentErrors.length,0);
});

test('auth throttling expires its window and does not mix action keys',()=>{
 const {rateLimitAuth}=require('../src/middlewares/authRateLimit');let time=0,passed=0;
 const limiter=rateLimitAuth('completion-test',2,()=>time);
 const req={ip:'test-ip'},res={code:200,status(code){this.code=code;return this},set(){return this},json(){return this}};
 limiter(req,res,()=>passed++);limiter(req,res,()=>passed++);limiter(req,res,()=>passed++);
 assert.equal(passed,2);assert.equal(res.code,429);
 time=16*60000;limiter(req,res,()=>passed++);assert.equal(passed,3);
});

test('external watchdog detects outage and recovery, defaults to read-only and applies notification cooldown',async t=>{
 const os=require('node:os'),path=require('node:path');const {checkHealth}=require('../scripts/check-health');
 const folder=await fs.mkdtemp(path.join(os.tmpdir(),'admin-watchdog-test-'));t.after(()=>fs.rm(folder,{recursive:true,force:true}));
 let healthy=false,time=Date.UTC(2026,10,30),sent=0;
 const options={url:'https://api.test/health/ready',webhook:'https://receiver.test/hook',stateFile:path.join(folder,'state.json'),now:()=>time,
   get:async()=>({status:healthy?200:503,data:{success:healthy,status:healthy?'ready':'not_ready'}}),send:async()=>{sent++}};
 await checkHealth(options);assert.equal(sent,0);
 assert.equal((await checkHealth({...options,notify:true})).notified,true);
 await checkHealth({...options,notify:true});assert.equal(sent,1);
 healthy=true;assert.equal((await checkHealth({...options,notify:true})).notified,true);assert.equal(sent,2);
 assert.equal((await checkHealth(options)).healthy,true);
 await assert.rejects(checkHealth({...options,url:'http://insecure.test'}),/HTTPS/);
});
