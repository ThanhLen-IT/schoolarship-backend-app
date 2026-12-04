require('dotenv').config({quiet:true});
const majorTax=require('../src/utils/scholarshipMajors');
const {canonical,fundingOptions,programOptions}=require('../src/utils/scholarshipTaxonomy');
function change(row){
 const changes={},warnings=[];
 for(const field of ['country','continent','type']){
  if(row[field]==null)continue;
  const value=canonical(field,row[field]);
  if(field==='type'&&!fundingOptions.some(o=>o.value===value)){
   const program=canonical('program_type',row.type);
   if(programOptions.some(o=>o.value===program)&&!['other','unknown'].includes(program)&&!row.program_type){changes.program_type=program;changes.type=null;}
   else warnings.push('type chưa nhận diện: '+row.type);
  }else if(value!==row[field])changes[field]=value;
 }
 if(row.majors){
  const majors=majorTax.normalizeMajors(row.majors,{strict:false});
  if(JSON.stringify(majors)!==JSON.stringify(row.majors))changes.majors=majors;
  for(const value of majors)if(!majorTax.isKnown(value))warnings.push('Ngành chưa nhận diện, giữ nguyên: '+value);
 }
 return {id:row.id,before:row,changes,warnings};
}
async function normalize(db,{apply=false}={}){
 await db.query('BEGIN');
 try{
  const rows=(await db.query('SELECT id,country,continent,type,program_type,majors FROM scholarships ORDER BY id'+(apply?' FOR UPDATE':''))).rows;
  const report=rows.map(change).filter(r=>Object.keys(r.changes).length||r.warnings.length);
  if(apply)for(const row of report){
   const keys=Object.keys(row.changes);if(!keys.length)continue;
   await db.query('UPDATE scholarships SET '+keys.map((k,i)=>k+'=$'+(i+1)).join(',')+',updated_at=NOW() WHERE id=$'+(keys.length+1),[...Object.values(row.changes),row.id]);
   await db.query("UPDATE scholarship_ai_reviews SET status='stale' WHERE scholarship_id=$1 AND status='completed'",[row.id]);
  }
  await db.query(apply?'COMMIT':'ROLLBACK');return {applied:apply,affected:report.filter(r=>Object.keys(r.changes).length).length,report};
 }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}
}
async function main(){const {Client}=require('pg');const db=new Client({host:process.env.DB_HOST,port:process.env.DB_PORT,database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD});try{await db.connect();console.log(JSON.stringify(await normalize(db,{apply:process.argv.includes('--apply')}),null,2));}finally{await db.end();}}
if(require.main===module)main().catch(e=>{console.error(e.code||e.message);process.exitCode=1;});
module.exports={normalize,change};
