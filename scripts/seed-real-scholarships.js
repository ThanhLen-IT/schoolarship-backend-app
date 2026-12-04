require('dotenv').config({quiet:true});
const fs=require('node:fs/promises'),path=require('node:path');
const {randomUUID}=require('node:crypto');
const bcrypt=require('bcryptjs');
const {demoPdf}=require('./seed-demo');
const {extractMentions,saveMentions}=require('../src/services/postMentionService');
const DATASET='gs-real-scholarships-demo-v1';
const BIO='[DEMO] Dữ liệu mô phỏng Global Success; không phải hồ sơ hoặc thành tích thật.';
const DOMAIN='final.gs.demo.invalid';
const TABLES=new Set(['users','mentor_verifications','mentee_applications','mentor_reviews','mentoring_response_requests','mentoring_outcome_submissions','saved_scholarships','posts','comments','post_likes','saved_posts','scholarship_comments','user_follows','conversations','chat_messages','notifications','support_tickets','app_events']);
const ACTIVE=`status='published' AND title NOT LIKE '[DEMO]%' AND COALESCE(source_url,'') NOT LIKE '%.invalid/%' AND COALESCE(official_url,'') NOT LIKE '%.invalid/%'`;
async function insert(db,table,values){
 if(!TABLES.has(table))throw Error('Bảng không hợp lệ.');
 const keys=Object.keys(values);
 return (await db.query(`INSERT INTO ${table}(${keys.join(',')}) VALUES(${keys.map((_,i)=>'$'+(i+1)).join(',')}) RETURNING *`,Object.values(values))).rows[0];
}
function validIds(ids){
 if(!Array.isArray(ids)||!ids.length||ids.length>500||ids.some(n=>!Number.isSafeInteger(n)||n<1)||new Set(ids).size!==ids.length)throw Error('Cần 1–500 ID học bổng riêng biệt.');
 return [...ids].sort((a,b)=>a-b);
}
async function plan(db,{ids,adminMode='existing'}={}){
 if(adminMode!=='existing')throw Error('Chế độ admin không hợp lệ.');
 if(ids)ids=validIds(ids);
 const selected=await db.query(`SELECT id,title,deadline FROM scholarships WHERE ${ACTIVE}`+(ids?' AND id=ANY($1::integer[])':'')+' ORDER BY id',ids?[ids]:[]);
 if(!selected.rows.length || (ids && selected.rows.length!==ids.length))throw Error('Danh sách rỗng hoặc có học bổng chưa công khai/không phải dữ liệu thật.');
 const admins=(await db.query("SELECT id,email FROM users WHERE role='admin' AND is_active ORDER BY id")).rows;
 const prior=(await db.query("SELECT scholarship_id FROM app_events WHERE event_name='demo_scholarship_seed' AND properties->>'dataset'=$1",[DATASET])).rows;
 const done=new Set(prior.map(x=>x.scholarship_id));
 const fresh=selected.rows.filter(s=>!done.has(s.id));
 if(!admins.length)throw Error('Cần ít nhất một admin hoạt động đã có sẵn. Script không tạo admin.');
 return {dataset:DATASET,adminMode,scholarship_ids:selected.rows.map(s=>s.id),scholarships:selected.rows,
  new_scholarships:fresh.map(s=>s.id),existing_admins:admins.length,new_admins:0,
  target_demo_mentors:50,target_demo_students:80,mentors_per_scholarship:10,
  planned_new_verifications:fresh.length*10,planned_new_applications:fresh.length*43,
  warning:admins.length>2?'Đang có hơn 2 admin; script giữ nguyên tất cả.':null};
}
async function seed(db,{ids,password,adminMode='existing',uploadDir=path.join(__dirname,'../uploads'),anchor=new Date()}={}){
 ids=validIds(ids);
 const bytes=Buffer.byteLength(password||'');if(bytes<12||bytes>72)throw Error('DEMO_PASSWORD cần 12–72 byte.');
 anchor=new Date(anchor);if(Number.isNaN(anchor.getTime()))throw Error('Ngày không hợp lệ.');
 const at=(days,minutes=0)=>new Date(anchor.getTime()+days*86400000+minutes*60000).toISOString();
 const files=[],created={};let committed=false;
 const add=async(table,values)=>{const row=await insert(db,table,values);created[table]=(created[table]||0)+1;return row;};
 await db.query('BEGIN');
 try{
  // One dataset writer. Lock only selected scholarships, keeping admin review of other rows available.
  await db.query("SELECT pg_advisory_xact_lock(628118,20261204)");
  const p=await plan(db,{ids,adminMode});
  await db.query("SELECT id FROM scholarships WHERE id=ANY($1::integer[]) ORDER BY id FOR SHARE",[ids]);
  const check=await db.query(`SELECT id FROM scholarships WHERE ${ACTIVE} AND id=ANY($1::integer[])`,[ids]);
  if(check.rows.length!==ids.length)throw Error('Trạng thái học bổng thay đổi; hãy tạo lại kế hoạch.');
  if(!p.new_scholarships.length){await db.query('ROLLBACK');return {alreadySeeded:true,created:{},plan:p};}
  const existing=(await db.query('SELECT * FROM users WHERE email LIKE $1',['%@'+DOMAIN])).rows;
  const byEmail=new Map(existing.map(u=>[u.email,u]));
  const hash=await bcrypt.hash(password,12);
  async function account(kind,n,role){
   const serial=String(n).padStart(2,'0'),email=`${kind}${serial}@${DOMAIN}`,username=`gsfinal_${kind}${serial}`;
   const old=byEmail.get(email);
   if(old){if(old.bio!==BIO||old.role!==role||!old.is_active||old.username!==username)throw Error('Tài khoản demo đã thay đổi hoặc trùng email: '+email);return old;}
   return add('users',{email,username,password_hash:hash,full_name:`[DEMO] ${kind==='mentor'?'Mentor':kind==='student'?'Sinh viên':'Admin'} ${serial}`,
    role,is_mentor:role==='mentor',bio:BIO,university:['UIT','ĐH Bách khoa','ĐH Kinh tế'][n%3],major:['Công nghệ thông tin','Kinh tế','Kỹ thuật'][n%3],skills:['Viết luận','Tiếng Anh'],created_at:at(-90)});
  }
  const mentors=[],students=[];
  for(let i=1;i<=50;i++)mentors.push(await account('mentor',i,'mentor'));
  for(let i=1;i<=80;i++)students.push(await account('student',i,'user'));
  const admins=(await db.query("SELECT id,email FROM users WHERE role='admin' AND is_active ORDER BY (email LIKE $1) DESC,id",['%@'+DOMAIN])).rows;
  if(!admins.length)throw Error('Thiếu admin để liên kết các kết quả mô phỏng.');
  const admin=admins[0];
  await fs.mkdir(uploadDir,{recursive:true});
  const pdfName=`evidence-${admin.id}-${Date.now()}-${randomUUID().replaceAll('-','')}.pdf`;
  const pdfPath=path.join(uploadDir,pdfName);await fs.writeFile(pdfPath,demoPdf(),{flag:'wx',mode:0o600});files.push(pdfPath);
  const evidence='/uploads/'+pdfName;
  const fresh=new Set(p.new_scholarships),firstApps=[];
  for(let h=0;h<p.scholarships.length;h++){
   const scholarship=p.scholarships[h];if(!fresh.has(scholarship.id))continue;
   for(let slot=0;slot<10;slot++){
    const mi=(h*7+slot)%50,mentor=mentors[mi];
    await add('mentor_verifications',{user_id:mentor.id,scholarship_id:scholarship.id,evidence_file_url:evidence,status:'approved',admin_note:BIO,hourly_rate:0});
    const size=slot<4?6:slot<8?4:1;
    for(let k=0;k<size;k++){
     // A mentor can be a mentee of a different mentor, using the same account.
     const mentee=slot===0&&k===0?mentors[(mi+17)%50]:students[(h*11+slot*5+k)%80];
     const status=slot===8?'pending':slot===9?'accepted':k===size-1?'in_progress':'completed';
     const complete=status==='completed',decided=complete&&!(slot===7&&k===2),outcome=decided?((slot+k+h)%5<Math.max(1,5-Math.floor(slot/2))?'awarded':'not_awarded'):'pending';
     const app=await add('mentee_applications',{mentee_id:mentee.id,mentor_id:mentor.id,scholarship_id:scholarship.id,cv_file_url:'/private-cv/'+pdfName,introduction:BIO,status,created_at:at(-35),
      mentoring_started_at:slot<8?at(-30):null,mentoring_completed_at:complete?at(-10):null,scholarship_outcome:outcome,
      outcome_verified_at:decided?at(-8):null,outcome_verified_by:decided?admin.id:null,outcome_note:decided?BIO:null});
     if(firstApps.length<12)firstApps.push(app);
     if(complete){
      await add('mentor_reviews',{mentor_id:mentor.id,mentee_id:mentee.id,application_id:app.id,rating:Math.max(1,5-Math.floor(slot/3)-(k===2?1:0)),comment:BIO,created_at:at(-9)});
      const answered=(slot+k+h)%4!==0;
      await add('mentoring_response_requests',{application_id:app.id,requested_by:mentee.id,request_note:BIO,requested_at:at(-20),responded_by:answered?mentor.id:null,response_note:answered?BIO:null,responded_at:answered?at(-19):null});
      await add('mentoring_outcome_submissions',{application_id:app.id,submitted_by:mentee.id,outcome:decided?outcome:'awarded',evidence_file_url:'/private-outcomes/'+pdfName,note:BIO,status:decided?'approved':'pending',reviewed_by:decided?admin.id:null,review_note:decided?BIO:null,created_at:at(-9),reviewed_at:decided?at(-8):null});
     }else if(status==='in_progress')await add('mentoring_response_requests',{application_id:app.id,requested_by:mentee.id,request_note:BIO,requested_at:at(-1)});
    }
   }
   await add('mentee_applications',{mentee_id:students[(h+60)%80].id,mentor_id:mentors[h*7%50].id,scholarship_id:scholarship.id,cv_file_url:'/private-cv/'+pdfName,introduction:BIO,status:h%2?'cancelled':'rejected',created_at:at(-40)});
   await add('scholarship_comments',{scholarship_id:scholarship.id,user_id:students[h%80].id,content:BIO});
   for(let k=0;k<3;k++)await add('saved_scholarships',{scholarship_id:scholarship.id,user_id:students[(h+k)%80].id});
   const post=await add('posts',{author_id:students[h%80].id,scholarship_id:scholarship.id,title:'[DEMO] Thảo luận hồ sơ học bổng '+scholarship.id,content:BIO+' @'+mentors[h%50].username,
    moderation_status:h%5===0?'pending':'published',like_count:1,comment_count:1,created_at:at(-5),updated_at:at(-5)});
   await saveMentions(db,post,extractMentions(post.title,post.content),post.author_id,post.moderation_status==='published');
   await add('comments',{post_id:post.id,user_id:mentors[h%50].id,content:BIO});
   await add('post_likes',{post_id:post.id,user_id:students[(h+1)%80].id});
   await add('saved_posts',{post_id:post.id,user_id:students[(h+1)%80].id});
   await add('app_events',{event_name:'demo_scholarship_seed',user_id:admin.id,session_id:randomUUID(),scholarship_id:scholarship.id,properties:JSON.stringify({dataset:DATASET,synthetic:true}),occurred_at:at(0)});
  }
  const existingSocial=(await db.query("SELECT 1 FROM app_events WHERE event_name='demo_social_seed' AND properties->>'dataset'=$1 LIMIT 1",[DATASET])).rows;
  if(!existingSocial.length){
   for(let i=0;i<80;i++){
    await add('user_follows',{follower_id:students[i].id,followed_id:mentors[i%50].id});
    if(i<12)await add('support_tickets',{user_id:students[i].id,subject:'[DEMO] Hỗ trợ hồ sơ',message:BIO,status:i%2?'resolved':'open',admin_response:i%2?BIO:null,resolved_at:i%2?at(-1):null});
   }
   const pairs=new Set();
   for(const app of firstApps){
    const ids=[app.mentor_id,app.mentee_id].sort((a,b)=>a-b),key=ids.join(':');if(pairs.has(key))continue;pairs.add(key);
    const c=await add('conversations',{user1_id:ids[0],user2_id:ids[1],last_message:BIO,last_message_at:at(-1)});
    for(let i=0;i<4;i++)await add('chat_messages',{conversation_id:c.id,sender_id:i%2?app.mentor_id:app.mentee_id,message:BIO,is_read:i<2,created_at:at(-1,i),client_message_id:randomUUID()});
    await add('notifications',{user_id:app.mentee_id,title:'[DEMO] Tin nhắn mới',content:BIO,type:'chat',reference_id:c.id});
   }
   for(let day=0;day<30;day++)for(let i=0;i<10;i++)await add('app_events',{
    event_name:['app_open','scholarship_view','scholarship_search','scholarship_save'][i%4],
    user_id:students[(day*3+i)%80].id,session_id:randomUUID(),scholarship_id:p.scholarship_ids[(day+i)%p.scholarship_ids.length],
    properties:JSON.stringify({dataset:DATASET,demo:true,platform:'android'}),occurred_at:at(-day,i),received_at:at(-day,i)});
   await add('app_events',{event_name:'demo_social_seed',user_id:admin.id,session_id:randomUUID(),properties:JSON.stringify({dataset:DATASET}),occurred_at:at(0)});
  }
  await db.query('COMMIT');committed=true;
  return {alreadySeeded:false,created,plan:p,account_domain:DOMAIN,admin_emails:admins.map(a=>a.email),note:BIO};
 }catch(error){await db.query('ROLLBACK').catch(()=>{});throw error;}
 finally{if(!committed)for(const file of files)await fs.unlink(file).catch(()=>{});}
}
async function main(){
 const args=process.argv.slice(2),value=key=>args[args.indexOf(key)+1];
 const apply=args.includes('--apply');
 if(!process.env.DB_NAME)throw Error('Thiếu DB_NAME.');
 if(apply&&!args.includes('--allow-current-db'))throw Error('Cần --allow-current-db để ghi vào DB hiện tại.');
 const planPath=args.includes('--plan')?value('--plan'):null;
 const loadedPlan=planPath?JSON.parse(await fs.readFile(planPath,'utf8')):null;
 const ids=loadedPlan?validIds(loadedPlan.scholarship_ids):undefined;
 const adminMode='existing';
 if(apply&&!ids)throw Error('Phải dùng --plan FILE đã xem trước khi nạp dữ liệu.');
 const {Client}=require('pg');const db=new Client({host:process.env.DB_HOST,port:process.env.DB_PORT,database:process.env.DB_NAME,user:process.env.DB_USER,password:process.env.DB_PASSWORD});
 try{await db.connect();
  const actual=(await db.query('SELECT current_database() AS name')).rows[0].name;if(actual!==process.env.DB_NAME)throw Error('Sai database đích.');
  const result=apply?await seed(db,{ids,password:process.env.DEMO_PASSWORD,adminMode}):await plan(db,{ids,adminMode});
  if(!apply&&args.includes('--plan-out'))await fs.writeFile(value('--plan-out'),JSON.stringify(result,null,2),{flag:'wx',mode:0o600});
  console.log(JSON.stringify(result,null,2));
 }finally{await db.end().catch(()=>{});}
}
if(require.main===module)main().catch(error=>{console.error('Không thể nạp demo: '+(error.code||error.message));process.exitCode=1;});
module.exports={plan,seed,validIds,DATASET,DOMAIN};
