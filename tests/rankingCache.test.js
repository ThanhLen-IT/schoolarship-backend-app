const test=require('node:test');
const assert=require('node:assert/strict');
const vm=require('node:vm'),fs=require('node:fs'),path=require('node:path');
const {rankMentors}=require('../src/utils/mentorRanking');

test('ranking cache is used, refreshes in background and rejects stale roster/handles immediately',async()=>{
  let now=0,timer,timerStarts=0,metricCalls=0;
  const roster=[{id:1,full_name:'Mentor',username:'old_name',avatar_url:null,university:null}];
  let score=5;
  const pool={query:async sql=>{
    if(sql.includes('FROM scholarships WHERE'))return {rows:[{id:12,title:'Published'}]};
    if(sql.includes('WITH approved_mentors')){
      metricCalls++;
      return {rows:roster.map(u=>({mentor_id:u.id,full_name:u.full_name,username:u.username,
        decided_count:10,awarded_count:score,rating_count:10,avg_rating:4,
        started_count:10,completed_count:10,request_count:10,responded_count:10}))};
    }
    return {rows:roster.map(x=>({...x}))};
  }};
  const mod={exports:{}};
  const context={module:mod,exports:mod.exports,require:name=>name==='../config/db'?pool:{WEIGHTS:{},MIN_SAMPLE_SIZE:5,rankMentors},
    Date:class extends Date{static now(){return now;}},
    setInterval:fn=>{timer=fn;timerStarts++;return {unref(){}};},clearInterval:()=>{},console};
  vm.runInNewContext(fs.readFileSync(path.join(__dirname,'../src/controllers/mentorRankingController.js'),'utf8'),context);
  const ctrl=mod.exports;
  async function get(){
    const res={status(n){this.statusCode=n;return this;},json(x){this.body=x;}};
    await ctrl.getRanking({query:{scholarship_id:'12'}},res);return res.body;
  }
  let first=await get();assert.equal(metricCalls,1);
  assert.equal((await get()).data[0].ranking_score,first.data[0].ranking_score);assert.equal(metricCalls,1);
  ctrl.startRankingCronJob();ctrl.startRankingCronJob();assert.equal(timerStarts,1);
  score=9;now=10*60*1000;await timer();
  assert.ok((await get()).data[0].ranking_score>first.data[0].ranking_score);
  assert.equal(metricCalls,2);
  roster[0].username='new_name';
  assert.equal((await get()).data[0].username,'new_name');assert.equal(metricCalls,3);
  score=6;
  let finish;
  ctrl.invalidateAfterWrite({method:'POST'},{statusCode:201,on(event,fn){finish=fn;}},()=>{});
  finish();
  assert.equal((await get()).data.length,1);assert.equal(metricCalls,4);
  roster.length=0;
  assert.equal((await get()).data.length,0);assert.equal(metricCalls,5);
  ctrl.stopRankingCronJob();
});

test('top eight badges require actual ranking data and never mark insufficient mentors as ranked',()=>{
  const base={full_name:'Mentor',decided_count:10,awarded_count:9,rating_count:10,avg_rating:4,
    started_count:10,completed_count:10,request_count:10,responded_count:10};
  const rows=Array.from({length:10},(_,i)=>({...base,mentor_id:i+1}));
  rows.push({...base,mentor_id:11,decided_count:0});
  const result=rankMentors(rows);
  assert.equal(result.filter(x=>x.is_top_8).length,8);
  assert.equal(result[10].rank,null);
  assert.equal(result[10].hidden_rank,null);
  assert.equal(result[10].is_top_8,false);
  assert.equal(result[10].delta_xp,null);
  assert.equal(result[10].xp_points,0);
});
