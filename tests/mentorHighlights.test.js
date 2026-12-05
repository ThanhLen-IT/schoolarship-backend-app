const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
test('mentor profile highlights use the real scholarship Top 8 and deterministic best-rank order',async t=>{
 const db=new PGlite();await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));await db.exec('SET search_path TO public');t.after(()=>db.close());
 const key=require.resolve('../src/config/db');require.cache[key]={id:key,filename:key,loaded:true,exports:{query:(q,p)=>db.query(q,p)}};
 const {HIGHLIGHTS_SQL,selectHighlights}=require('../src/controllers/mentorHighlightsController');
 const id=(await db.query("INSERT INTO users(email,password_hash,full_name,role,is_mentor) VALUES('mentor@example.test','fixture','Mentor','mentor',true) RETURNING id")).rows[0].id;
 const schol=(await db.query("INSERT INTO scholarships(title,status,official_url) VALUES('Real scholarship','published','https://school.test') RETURNING id")).rows[0].id;
 await db.query("INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url,status) VALUES($1,$2,'fixture.pdf','approved')",[id,schol]);
 const rows=(await db.query(HIGHLIGHTS_SQL,[id])).rows;assert.equal(rows.length,1);assert.deepEqual(selectHighlights(rows,id),[]);
 const stats={mentor_id:id,decided_count:10,awarded_count:8,started_count:10,completed_count:10,rating_count:10,avg_rating:4.5,request_count:10,responded_count:10};
 const data=[{scholarship_id:3,title:'C',metrics:stats},{scholarship_id:1,title:'A',metrics:stats},{scholarship_id:2,title:'B',metrics:stats},{scholarship_id:4,title:'D',metrics:stats}];
 assert.deepEqual(selectHighlights(data,id).map(x=>x.scholarship_id),[1,2,3]);assert.ok(selectHighlights(data,id).every(x=>x.rank===1));
 const stronger={...stats,mentor_id:999,awarded_count:10,avg_rating:5};
 assert.equal(selectHighlights([...data,{scholarship_id:1,title:'A',metrics:stronger}],id).at(-1).scholarship_id,4);
 assert.deepEqual(selectHighlights([{scholarship_id:1,title:'A',metrics:stats},...Array.from({length:9},(_,i)=>({scholarship_id:1,title:'A',metrics:{...stronger,mentor_id:100+i}}))],id),[]);
 await db.query("UPDATE scholarships SET status='archived' WHERE id=$1",[schol]);assert.deepEqual((await db.query(HIGHLIGHTS_SQL,[id])).rows,[]);
});
