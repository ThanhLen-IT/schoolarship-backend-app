const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const {PGlite} = require('@electric-sql/pglite');
const majors = require('../src/utils/scholarshipMajors');
const {buildFilters} = require('../src/utils/scholarshipQuery');
const {normalize} = require('../scripts/normalize-scholarship-filters');
const {toPublicScholarship} = require('../src/utils/publicScholarship');
const {processAiOutput, buildSource} = require('../src/utils/scholarshipAiOutput');

test('major aliases preserve independent and compound disciplines, unknown values and explicit all', () => {
  assert.deepEqual(majors.normalizeMajors([' IT ', 'CÔNG NGHỆ THÔNG TIN', 'cntt', 'Computer Science', 'khoa hoc may tinh', 'ICT']),
    ['information_technology', 'computer_science', 'information_and_communications_technology']);
  assert.deepEqual(majors.normalizeMajors(['Business and Economics', 'Economics', 'Business', 'Computer', 'BFA programs']),
    ['business_and_economics', 'economics', 'business', 'Computer', 'BFA programs']);
  assert.equal(majors.canonicalMajor('all'), 'all_fields');
  assert.equal(majors.normalizeMajors(null), null);
  assert.deepEqual(majors.normalizeMajors([]), []);
  for (const invalid of ['IT', [null], [42], [''], ['x'.repeat(201)], Array(101).fill('IT')])
    assert.throws(() => majors.normalizeMajors(invalid), {status:400});
  const response = toPublicScholarship({majors:['IT','Computer Science','Computer'],status:'published'});
  assert.deepEqual(response.major_codes, ['information_technology','computer_science','Computer']);
  assert.deepEqual(response.majors, ['Công nghệ thông tin','Khoa học máy tính','Computer']);
  assert.deepEqual(response.major_labels, response.majors);
});

test('AI majors require each alias in evidence and normalize without expanding scope', () => {
  const row = {title:'Scholarship', original_content_html:'<p>Eligible disciplines: Computer Science and Software Engineering. All international students may apply.</p>', majors:[]};
  function result(value) {
    return processAiOutput({classification:'scholarship', warnings:[], proposals:[{field:'majors',value,evidence:'Eligible disciplines: Computer Science and Software Engineering.'}]}, buildSource(row), row).proposals.find(p=>p.field==='majors');
  }
  const supported = result('Computer Science; Khoa học máy tính\nSoftware Engineering');
  assert.deepEqual(supported.value, ['computer_science','software_engineering']);
  assert.equal(supported.applicable,true);
  assert.equal(result('Information Technology').applicable,false);
  assert.equal(result('all').applicable,false);
  assert.equal(result('Science').applicable,false);
  assert.equal(result('Engineering').applicable,false);
  assert.equal(majors.supportedByEvidence('Economics','Business and Economics'),false);
  assert.equal(majors.supportedByEvidence('Economics','Economics and Business Administration'),true);
  assert.equal(majors.supportedByEvidence('IT','with students'),false);
  assert.equal(majors.supportedByEvidence('IT','it is possible to apply'),false);
});

test('legacy and canonical majors filter identically before/after backfill; metadata, writes and dry-run preserve data', async t => {
  const db = new PGlite(); t.after(()=>db.close());
  await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));
  await db.exec('SET search_path TO public');
  const entries = [
    ['IT','cntt','Computer Science'], ['khoa hoc may tinh'], ['all'], null, [],
    ['Business and Economics'], ['Economics'], ['Computer'], ['information_technology'],
  ];
  for (let i=0;i<entries.length;i++) await db.query("INSERT INTO scholarships(title,status,majors,deadline,official_url) VALUES($1,'published',$2,'2099-01-01',$3)", ['Row '+(i+1),entries[i],'https://school.test/'+i]);
  await db.query("INSERT INTO scholarships(title,status,majors) VALUES('Private','pending',ARRAY['Secret major'])");
  const ids = async major => {
    const f=buildFilters({major},true);
    return (await db.query('SELECT id FROM scholarships '+f.whereClause+' ORDER BY id',f.params)).rows.map(r=>r.id);
  };
  async function check() {
    for (const alias of ['IT','Công nghệ thông tin','information_technology','cntt']) assert.deepEqual(await ids(alias),[1,3,9]);
    for (const alias of ['CS','Computer Science','khoa hoc may tinh']) assert.deepEqual(await ids(alias),[1,2,3]);
    assert.deepEqual(await ids('Economics'),[3,7]); // Compound scope is not broadened.
    assert.deepEqual(await ids('Business and Economics'),[3,6]);
    assert.deepEqual(await ids('Computer'),[3,8]);
    assert.deepEqual(await ids('all_fields'),[3]);
    assert.deepEqual(await ids("IT'); DROP TABLE scholarships; --"),[3]);
  }
  await check();
  await db.query("INSERT INTO scholarship_ai_reviews(scholarship_id,status,source_hash,source_snapshot,model) VALUES(1,'completed','test','{}','test')");
  const before=(await db.query('SELECT * FROM scholarships ORDER BY id')).rows;
  const dry=await normalize(db);
  assert.equal(dry.applied,false); assert.equal(dry.affected,5);
  assert.ok(dry.report.some(r=>r.warnings.some(w=>w.includes('Computer'))));
  assert.deepEqual((await db.query('SELECT * FROM scholarships ORDER BY id')).rows,before);
  assert.equal((await db.query('SELECT status FROM scholarship_ai_reviews')).rows[0].status,'completed');
  await normalize(db,{apply:true}); await check();
  assert.equal((await db.query('SELECT status FROM scholarship_ai_reviews')).rows[0].status,'stale');
  assert.equal((await normalize(db)).affected,0);
  const after=(await db.query('SELECT * FROM scholarships ORDER BY id')).rows;
  for(let i=0;i<before.length;i++) for(const key of ['title','status','deadline','official_url']) assert.deepEqual(after[i][key],before[i][key]);
  assert.equal(after[3].majors,null); assert.deepEqual(after[4].majors,[]);
  // Alias reference migration is safe to run twice without updating scholarship rows.
  const migration=await fs.readFile(path.join(__dirname,'../migrations/20261204_scholarship_major_taxonomy.sql'),'utf8');
  await db.exec(migration); await db.exec(migration);
  for (const {alias,canonical} of majors.aliases)
    assert.equal((await db.query("SELECT scholarship_filter_value('major',$1) AS value",[alias])).rows[0].value,canonical);
  assert.deepEqual((await db.query('SELECT * FROM scholarships ORDER BY id')).rows,after);
  const key=require.resolve('../src/config/db');require.cache[key]={loaded:true,exports:{query:(sql,args)=>db.query(sql,args)}};
  const mobile=require('../src/controllers/mobileController');
  const controller=require('../src/controllers/scholarshipController');
  const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(body){this.body=body;return this;}});
  const metadata=response();await mobile.filters({},metadata);
  assert.equal(metadata.body.data.major_catalog.length,majors.catalog.length);
  assert.ok(metadata.body.data.major_options.some(o=>o.value==='computer_science'&&o.label==='Khoa học máy tính'));
  assert.equal(metadata.body.data.major_options.filter(o=>o.value==='information_technology').length,1);
  assert.ok(!metadata.body.data.majors.includes('Secret major'));
  assert.ok(metadata.body.data.majors.includes('Công nghệ thông tin'));
  const edit=response();await controller.updateScholarship({params:{id:'1'},body:{majors:['IT','cntt','Computer Science','BFA programs']}},edit);
  assert.equal(edit.statusCode,200,JSON.stringify(edit.body));
  assert.deepEqual(edit.body.data.majors,['information_technology','computer_science','BFA programs']);
  const invalid=response();await controller.updateScholarship({params:{id:'1'},body:{majors:['']}},invalid);assert.equal(invalid.statusCode,400);
  const publicResponse=response();await controller.getScholarships({query:{major:'CNTT'}},publicResponse);
  assert.equal(publicResponse.statusCode,200);
  assert.ok(publicResponse.body.data.some(row=>row.major_codes.includes('information_technology')&&row.majors.includes('Công nghệ thông tin')));
});
