const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),os=require('node:os'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {plan,seed,validIds,DOMAIN}=require('../scripts/seed-real-scholarships');
test('seed uses only selected real published scholarships, retains real data and is repeatable', {timeout:60000},async t=>{
 const db=new PGlite(),dir=await fs.mkdtemp(path.join(os.tmpdir(),'gs-final-'));t.after(async()=>{await db.close();await fs.rm(dir,{recursive:true,force:true});});
 await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));await db.exec('SET search_path TO public');
 await db.exec(`INSERT INTO users(email,password_hash,full_name,username,role) VALUES('real@test.local','unchanged','Real Admin','real_admin','admin');
 INSERT INTO scholarships(title,status,official_url,source_url,deadline) VALUES
 ('Real A','published','https://example.org/a','https://example.org/source/a','2099-01-01'),
 ('Real B','published','https://example.org/b','https://example.org/source/b','2099-01-01'),
 ('Pending','pending',NULL,'https://example.org/pending',NULL);`);
 const original=(await db.query('SELECT * FROM scholarships ORDER BY id')).rows;
 assert.throws(()=>validIds([1,1]));await assert.rejects(plan(db,{ids:[3]}));
 const p=await plan(db);assert.deepEqual(p.scholarship_ids,[1,2]);assert.equal(p.new_admins,0);assert.equal(p.planned_new_applications,86);
 assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n,1);assert.deepEqual(await fs.readdir(dir),[]);
 const options={ids:[1],password:'DemoFixturePassword123',uploadDir:dir};
 // Inject rollback after accounts, file and application insertion.
 await assert.rejects(seed({query(sql,args){if(sql.startsWith('INSERT INTO mentor_reviews'))throw Error('injected');return db.query(sql,args);}},options),/injected/);
 assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n,1);assert.deepEqual(await fs.readdir(dir),[]);
 const result=await seed(db,options);assert.equal(result.created.users,130);assert.equal(result.created.mentor_verifications,10);assert.equal(result.created.mentee_applications,43);
 assert.deepEqual((await db.query('SELECT * FROM scholarships ORDER BY id')).rows,original);
 assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM users WHERE role='admin'")).rows[0].n,1);
 assert.equal((await db.query("SELECT password_hash FROM users WHERE email='real@test.local'")).rows[0].password_hash,'unchanged');
 assert.equal((await seed(db,options)).alreadySeeded,true);assert.equal((await fs.readdir(dir)).length,1);
 const next=await seed(db,{...options,ids:[1,2]});assert.equal(next.created.users,undefined);assert.equal(next.created.mentor_verifications,10);
 assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM users WHERE email LIKE $1",['%@'+DOMAIN])).rows[0].n,130);
 const dual=(await db.query("SELECT COUNT(*)::int AS n FROM mentee_applications a JOIN users u ON u.id=a.mentee_id WHERE u.role='mentor' AND a.mentor_id<>a.mentee_id")).rows[0].n;assert.equal(dual,2);
 const cacheKey=require.resolve('../src/config/db');require.cache[cacheKey]={id:cacheKey,filename:cacheKey,loaded:true,exports:{query:(sql,args)=>db.query(sql,args)}};
 const ranking=require('../src/controllers/mentorRankingController');let response;
 await ranking.getRanking({query:{scholarship_id:'1'},logError:e=>{throw e;}},{json:data=>{response=data;},status:code=>{throw Error('Ranking '+code);}});
 assert.equal(response.data.length,8);assert.equal(response.data.filter(m=>m.ranking_status==='established').length,4);
 assert.ok(response.data.every(m=>m.ranking_score!==null&&m.full_name.startsWith('[DEMO]')));
 const app=(await db.query('SELECT * FROM mentee_applications WHERE scholarship_id=1 ORDER BY id LIMIT 1')).rows[0];
 assert.match(app.cv_file_url,/^\/private-cv\/evidence-/);
 assert.equal((await fs.readFile(path.join(dir,path.basename(app.cv_file_url)))).subarray(0,5).toString(),'%PDF-');
 const submission=(await db.query('SELECT * FROM mentoring_outcome_submissions LIMIT 1')).rows[0];assert.match(submission.evidence_file_url,/^\/private-outcomes\/evidence-/);
 const broken=(await db.query("SELECT id FROM mentee_applications WHERE mentoring_completed_at < mentoring_started_at OR mentee_id=mentor_id")).rows;assert.equal(broken.length,0);
 const outsider=(await db.query('SELECT id FROM mentee_applications WHERE scholarship_id=3')).rows;assert.equal(outsider.length,0);
});
