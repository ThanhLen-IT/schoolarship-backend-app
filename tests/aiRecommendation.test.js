const test = require('node:test');
const assert = require('node:assert/strict');
const { generateScholarshipRecommendations, baseline } = require('../src/services/aiService');
const now=new Date('2026-12-01T08:00:00Z');
const profile={ major:'Networks',skills:['Java'],study_level:'bachelor',target_country:'Japan' };
const base={ id:1,title:'Networks grant',description:'Computer Networks',country:'Japan',study_levels:['bachelor'],deadline:'2027-01-10',status:'published',official_url:'https://example.test/scholarship' };
const config={configured:true,enabled:true,apiKey:'test-only-key',model:'configured-test-model'};
const successful=items=>({ok:true,json:async()=>({candidates:[{finishReason:'STOP',content:{parts:[{text:JSON.stringify(items)}]}}]})});
const item={scholarship_id:1,match_score:80,reason:'Có ngành Networks trong nội dung.',improvement_tip:'Đối chiếu điều kiện.'};

test('eligibility excludes expired/unpublished/incompatible scholarships and avoids invented eligibility claims',async()=>{
  const schools=[base,{...base,id:2,deadline:'2000-01-01'},{...base,id:3,study_levels:['doctoral']},{...base,id:4,status:'pending'},
    {...base,id:5,study_levels:['unknown'],deadline:null,title:'Unrelated',description:'Unrelated',country:'Canada'}];
  const result=await generateScholarshipRecommendations(profile,schools,10,{config:{configured:false,enabled:false},now});
  assert.deepEqual(result.data.map(x=>x.scholarship_id),[1,5]);
  assert.equal(result.engine,'smart-matching');
  assert.equal(result.data[1].match_score,0);
  assert.match(result.data[1].reason,/Chưa đủ thông tin/);
  assert.ok(result.data[1].eligibility_notes.some(s=>s.includes('Chưa rõ hạn nộp')));
  assert.ok(result.data[1].eligibility_notes.some(s=>s.includes('chưa xác định bậc học')));
  assert.equal(baseline(profile,[{...base,study_levels:['all']}],5,now).length,1);
});

test('provider failures report fallback truthfully and do not expose API credentials',async()=>{
  const result=await generateScholarshipRecommendations(profile,[base],5,{config,now,fetchImpl:async()=>{throw new Error('secret URL and key must not leak');}});
  assert.equal(result.engine,'smart-matching');assert.equal(result.model,null);
  assert.equal(result.fallback_reason,'provider_unavailable');
  assert.ok(!JSON.stringify(result).includes(config.apiKey));
});

test('configured model and plural study_levels reach provider; valid results are cached per user',async()=>{
  let calls=0;
  const fetchImpl=async(url,opts)=>{
    calls++; assert.ok(url.includes(config.model));assert.ok(!url.includes(config.apiKey));
    assert.equal(opts.headers['x-goog-api-key'],config.apiKey);
    const prompt=JSON.parse(JSON.parse(opts.body).contents[0].parts[0].text);
    assert.deepEqual(prompt.candidates[0].study_levels,['bachelor']);
    assert.equal(prompt.profile.full_name,undefined);
    return successful([item,item,{...item,scholarship_id:999}]);
  };
  const first=await generateScholarshipRecommendations(profile,[base],5,{config,now,fetchImpl,userId:101});
  assert.equal(first.engine,'gemini-ai');assert.equal(first.model,config.model);assert.equal(first.data.length,1);
  first.data[0].reason='Mutated by caller';
  const second=await generateScholarshipRecommendations(profile,[base],5,{config,now,fetchImpl,userId:101});
  assert.equal(calls,1);assert.equal(second.data[0].reason,item.reason);
  await generateScholarshipRecommendations(profile,[base],5,{config,now,fetchImpl,userId:102});
  assert.equal(calls,2);
  await generateScholarshipRecommendations(profile,[{...base,official_url:'https://example.test/new'}],5,{config,now,fetchImpl,userId:101});
  assert.equal(calls,3);
});

test('invalid/unknown/ineligible provider results never enter response',async()=>{
  for(const invalid of [[{...item,scholarship_id:999}],[{...item,match_score:Infinity}],[null],{}]){
    const result=await generateScholarshipRecommendations(profile,[base],5,{config,now,fetchImpl:async()=>successful(invalid),userId:Math.random()});
    assert.equal(result.engine,'smart-matching');assert.equal(result.fallback_reason,'invalid_output');
    assert.deepEqual(result.data.map(x=>x.scholarship_id),[1]);
  }
});

test('recommendation API validates inputs and uses real published/date filters', {timeout:60000},async t=>{
  const {PGlite}=require('@electric-sql/pglite'),fs=require('node:fs/promises'),path=require('node:path');
  const db=new PGlite();
  await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));
  await db.exec('SET search_path TO public');
  const dbKey=require.resolve('../src/config/db');
  require.cache[dbKey]={id:dbKey,filename:dbKey,loaded:true,exports:{query:(sql,args)=>db.query(sql,args)}};
  const oldSecret=process.env.JWT_SECRET,oldEnabled=process.env.SCHOLARSHIP_AI_ENABLED;
  process.env.JWT_SECRET='recommendation-test';process.env.SCHOLARSHIP_AI_ENABLED='false';
  const user=(await db.query("INSERT INTO users(email,password_hash,full_name,major,skills) VALUES('recommend@test.local','hash','Name','Networks',ARRAY['Java']) RETURNING id")).rows[0].id;
  for(const [title,status,deadline,levels] of [['Valid','published','2099-01-01',['bachelor']],['Expired','published','2000-01-01',['bachelor']],['Doctoral','published','2099-01-01',['doctoral']],['Private','pending','2099-01-01',['bachelor']]])
    await db.query("INSERT INTO scholarships(title,organization,country,type,status,deadline,study_levels,official_url) VALUES($1::text,'School','Japan','Full',$2,$3,$4,'https://school.test/program/' || $1)",[title,status,deadline,levels]);
  const express=require('express'),jwt=require('jsonwebtoken');
  const app=express();app.use(express.json());app.use('/api/ai',require('../src/routes/aiRoutes'));
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));await db.close();if(oldSecret===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=oldSecret;if(oldEnabled===undefined)delete process.env.SCHOLARSHIP_AI_ENABLED;else process.env.SCHOLARSHIP_AI_ENABLED=oldEnabled;});
  const url='http://127.0.0.1:'+server.address().port+'/api/ai/recommend-scholarships';
  const headers={Authorization:'Bearer '+jwt.sign({id:user},process.env.JWT_SECRET),'Content-Type':'application/json'};
  assert.equal((await fetch(url)).status,401);
  const valid=await fetch(url,{method:'POST',headers,body:JSON.stringify({study_level:'bachelor',limit:10,gpa:0})});
  assert.equal(valid.status,200);
  const body=await valid.json();assert.equal(body.total,1);assert.equal(body.data[0].title,'Valid');assert.equal(body.engine,'smart-matching');assert.equal(body.profile_used.gpa,0);
  for(const input of [{limit:'bad'},{limit:100},{study_level:'bad'},{gpa:11},{gpa:true},{skills:[123]}]){
    const response=await fetch(url,{method:'POST',headers,body:JSON.stringify(input)});assert.equal(response.status,400);
  }
  assert.equal((await fetch(url+'?study_level=bachelor',{headers})).status,200);
  let status;
  for(let i=0;i<21;i++)status=(await fetch(url,{headers})).status;
  assert.equal(status,429);
});
