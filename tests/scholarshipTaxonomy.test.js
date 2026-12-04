const test=require('node:test'),assert=require('node:assert/strict'),fs=require('node:fs/promises'),path=require('node:path');
const {PGlite}=require('@electric-sql/pglite');
const {canonical}=require('../src/utils/scholarshipTaxonomy');const {buildFilters}=require('../src/utils/scholarshipQuery');
const {normalize}=require('../scripts/normalize-scholarship-filters');
test('funding and program aliases are separate; case/accent/country aliases query existing data without destructive migration',async t=>{
 const db=new PGlite();t.after(()=>db.close());await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));await db.exec('SET search_path TO public');
 await db.exec("INSERT INTO scholarships(title,status,country,type,program_type,deadline,official_url) VALUES ('HỌC BỔNG KỸ THUẬT','published','USA','TOÀN PHẦN','exchange','2099-01-01','https://example.org/a'),('Legacy','published','Mỹ','Exchange',NULL,'2099-01-01','https://example.org/b'),('Other','published','Japan',NULL,NULL,'2099-01-01','https://example.org/c')");
 assert.equal((await db.query("SELECT scholarship_filter_value('country','MY') AS value")).rows[0].value,'Malaysia');
 assert.equal((await db.query("SELECT scholarship_filter_value('country','Mỹ') AS value")).rows[0].value,'United States');
 assert.equal(canonical('country','MY'),'Malaysia');assert.equal(canonical('country','Mỹ'),'United States');
 assert.equal(canonical('type','  FULL  '),'full');assert.equal(canonical('country','mỹ'),'United States');
 for(const country of ['USA','Mỹ','united STATES','Hoa Ky']){
  const f=buildFilters({country,type:'toan phan',program_type:'TRAO ĐỔI NGẮN HẠN',search:'hoc bong ky thuat'},true);
  assert.equal((await db.query('SELECT id FROM scholarships '+f.whereClause,f.params)).rows.length,1);
 }
 const pendingUnknown=buildFilters({type:'unknown',program_type:'unknown'},true);
 assert.equal((await db.query('SELECT id FROM scholarships '+pendingUnknown.whereClause,pendingUnknown.params)).rows.length,2);
 const dry=await normalize(db);assert.equal(dry.applied,false);assert.equal(dry.affected,2);
 assert.equal((await db.query('SELECT type FROM scholarships WHERE id=2')).rows[0].type,'Exchange');
 await normalize(db,{apply:true});const legacy=(await db.query('SELECT type,program_type FROM scholarships WHERE id=2')).rows[0];assert.equal(legacy.type,null);assert.equal(legacy.program_type,'exchange');
 assert.equal((await normalize(db)).affected,0);
 const unknown=buildFilters({type:'unknown',program_type:'unknown'},true);
 assert.equal((await db.query('SELECT id FROM scholarships '+unknown.whereClause,unknown.params)).rows.length,1);
 assert.throws(()=>buildFilters({program_type:'made up'},true));
 const dbKey=require.resolve('../src/config/db');require.cache[dbKey]={loaded:true,exports:{query:(sql,args)=>db.query(sql,args)}};
 const controller=require('../src/controllers/scholarshipController');
 const response=()=>({statusCode:200,status(code){this.statusCode=code;return this;},json(data){this.body=data;return this;}});
 const invalid=response();await controller.getScholarships({query:{program_type:'made up'},logError(){}},invalid);assert.equal(invalid.statusCode,400);
 const edit=response();await controller.updateScholarship({params:{id:'1'},body:{program_type:'made up'},logError(){}},edit);assert.equal(edit.statusCode,400);

});
