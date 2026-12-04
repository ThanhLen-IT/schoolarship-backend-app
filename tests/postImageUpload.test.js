const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const sharp = require('sharp');
const {PGlite} = require('@electric-sql/pglite');

test('post photos are decoded, saved atomically with posts and gated by moderation', {timeout:60000}, async t => {
  const db = new PGlite();
  t.after(()=>db.close());
  await db.exec(await fs.readFile(path.join(__dirname,'../database/schema-v2.sql'),'utf8'));
  await db.exec('SET search_path TO public');
  let tail=Promise.resolve();
  async function connect() {const previous=tail;let release;tail=new Promise(r=>release=r);await previous;return {query:(s,p)=>db.query(s,p),release};}
  const pool={connect,query:async(s,p)=>{const c=await connect();try{return await c.query(s,p);}finally{c.release();}}};
  const key=require.resolve('../src/config/db');require.cache[key]={id:key,filename:key,loaded:true,exports:pool};
  const previous=process.env.JWT_SECRET;process.env.JWT_SECRET='post-image-fixture-only';
  for(const [id,role] of [[8100,'user'],[8101,'user'],[8102,'admin']])
    await db.query(`INSERT INTO users(id,email,password_hash,full_name,username,role) OVERRIDING SYSTEM VALUE
      VALUES($1,$2,'hash','Image fixture',$3,$4)`,[id,id+'@image.test','photo_'+id,role]);
  const app=express();app.use(express.json());app.use('/api/posts',require('../src/routes/postRoutes'));
  app.use(require('../src/middlewares/errorHandler').errorHandler);
  const server=app.listen(0,'127.0.0.1');await new Promise(r=>server.once('listening',r));
  const base='http://127.0.0.1:'+server.address().port;
  const root=path.join(__dirname,'../media/posts');await fs.mkdir(root,{recursive:true});
  const before=new Set(await fs.readdir(root));
  t.after(async()=>{server.closeAllConnections();await new Promise(r=>server.close(r));
    for(const name of await fs.readdir(root))if(!before.has(name))await fs.unlink(path.join(root,name));
    if(previous===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=previous;
  });
  const auth=id=>({Authorization:'Bearer '+jwt.sign({id},process.env.JWT_SECRET)});
  const png=await sharp({create:{width:32,height:18,channels:3,background:'red'}}).png().toBuffer();
  const form=(bytes=png,type='image/png',title='Image post')=>{
    const f=new FormData();f.set('title',title);f.set('content','Photo uploaded directly from a device.');
    f.set('image',new Blob([bytes],{type}),'../../untrusted.png');return f;
  };
  const upload=async(body,actor=8100)=>{
    const r=await fetch(base+'/api/posts',{method:'POST',headers:actor?auth(actor):{},body});return {status:r.status,body:await r.json()};
  };
  async function settleFiles(expected) {for(let i=0;i<30;i++){if((await fs.readdir(root)).length===expected)return;await new Promise(r=>setTimeout(r,10));}assert.equal((await fs.readdir(root)).length,expected);}
  let url,id;
  await t.test('device upload creates pending post and re-encodes into a server-generated WebP',async()=>{
    const r=await upload(form());assert.equal(r.status,201,JSON.stringify(r.body));
    id=r.body.data.id;url=r.body.data.image_url;
    assert.match(url,/^\/api\/posts\/images\/[a-f0-9-]{36}\.webp$/);
    assert.equal(r.body.data.moderation_status,'pending');
    const info=await sharp(await fs.readFile(path.join(root,path.basename(url)))).metadata();
    assert.equal(info.format,'webp');assert.equal(info.width,32);assert.equal(info.height,18);assert.equal(info.exif,undefined);
  });
  await t.test('pending/hidden images require owner or active admin and are never cached publicly',async()=>{
    for(const actor of [null,8101]){const r=await fetch(base+url,{headers:actor?auth(actor):{}});assert.equal(r.status,404);}
    for(const actor of [8100,8102]){const r=await fetch(base+url,{headers:auth(actor)});assert.equal(r.status,200);assert.equal(r.headers.get('content-type'),'image/webp');assert.match(r.headers.get('cache-control'),/no-store/);}
    await db.query("UPDATE posts SET moderation_status='published' WHERE id=$1",[id]);
    assert.equal((await fetch(base+url)).status,200);
    await db.query("UPDATE posts SET moderation_status='hidden' WHERE id=$1",[id]);
    assert.equal((await fetch(base+url)).status,404);
    assert.equal((await fetch(base+url,{headers:auth(8100)})).status,200);
    await db.query('UPDATE users SET is_active=false WHERE id=8100');
    assert.equal((await fetch(base+url,{headers:auth(8100)})).status,403);
    await db.query('UPDATE users SET is_active=true WHERE id=8100');
  });
  await t.test('failed validation, unavailable scholarship and DB failure do not leave image files or rows',async()=>{
    const count=before.size+1;
    assert.equal((await upload(form(png,'image/png',''))).status,400);await settleFiles(count);
    const missing=form();missing.set('scholarship_id','2147483647');assert.equal((await upload(missing)).status,404);await settleFiles(count);
    const originalConnect=pool.connect;
    pool.connect=async()=>{throw new Error('database unavailable fixture');};
    try{assert.equal((await upload(form())).status,500);}finally{pool.connect=originalConnect;}
    await settleFiles(count);assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM posts')).rows[0].n,1);
  });
  await t.test('rejects unauthorized, malformed, oversized and unexpected uploads',async()=>{
    assert.equal((await upload(form(),null)).status,401);
    assert.equal((await upload(form(Buffer.from('<svg/>'),'image/png'))).status,400);
    assert.equal((await upload(form(Buffer.from('<svg/>'),'image/svg+xml'))).status,400);
    assert.equal((await upload(form(Buffer.alloc(5*1024*1024+1),'image/png'))).status,413);
    const duplicate=form();duplicate.append('image',new Blob([png],{type:'image/png'}),'second.png');assert.equal((await upload(duplicate)).status,400);
    assert.equal((await fetch(base+'/api/posts/images/not-a-file.webp')).status,404);
    await settleFiles(before.size+1);
  });
  await t.test('existing JSON text-only posts remain compatible',async()=>{
    const r=await fetch(base+'/api/posts',{method:'POST',headers:{...auth(8100),'Content-Type':'application/json'},body:JSON.stringify({title:'Text only',content:'No image attached.'})});
    assert.equal(r.status,201);assert.equal((await r.json()).data.image_url,null);
  });
});
