const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const { PGlite } = require('@electric-sql/pglite');
const express = require('express');
const http = require('node:http');
const jwt = require('jsonwebtoken');
const { io: clientIO } = require('socket.io-client');

test('real Socket.IO and REST share chat authorization, revocation, idempotency and atomic writes', { timeout: 60000 }, async t => {
  const db = new PGlite();
  await db.exec(await fs.readFile(path.join(__dirname, 'fixtures/database-v1-schema.sql'), 'utf8'));
  await db.exec('SET search_path TO public');
  await db.exec(await fs.readFile(path.join(__dirname, '../migrations/20261111_mobile_completion.sql'), 'utf8'));
  await db.exec('ALTER TABLE users ADD COLUMN IF NOT EXISTS token_version integer NOT NULL DEFAULT 0');
  const pool = { query: (sql, args) => db.query(sql, args), connect: async () => ({ query: (sql, args) => db.query(sql, args), release() {} }) };
  const dbKey = require.resolve('../src/config/db');
  require.cache[dbKey] = { id: dbKey, filename: dbKey, loaded: true, exports: pool };
  const previous = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'socket-test-only';
  const users = [];
  for (let i = 0; i < 3; i++) users.push((await db.query('INSERT INTO users(email,password_hash,full_name) VALUES($1,$2,$3) RETURNING id', ['socket'+i+'@test.local', 'unused', 'User '+i])).rows[0].id);
  const [one, two, outsider] = users;
  const cid = (await db.query('INSERT INTO conversations(user1_id,user2_id) VALUES($1,$2) RETURNING id', [one,two])).rows[0].id;
  const app = express();
  app.use(express.json());
  app.get('/health', (req,res) => res.json({ success: true }));
  app.use('/api', require('../src/routes/mobileRoutes'));
  app.use(require('../src/middlewares/errorHandler').errorHandler);
  const server = http.createServer(app);
  const io = require('../src/services/socketService').initSocket(server);
  server.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening',resolve));
  const base = 'http://127.0.0.1:'+server.address().port, sockets=[];
  const token = (id, v=0, expiresIn='1h') => jwt.sign({id,v},process.env.JWT_SECRET,{expiresIn});
  t.after(async () => { sockets.forEach(s=>s.disconnect()); await new Promise(resolve=>io.close(resolve)); await db.close(); if(previous===undefined)delete process.env.JWT_SECRET;else process.env.JWT_SECRET=previous; });
  async function connect(id, version=0, expectError=false, expires='1h') {
    const s=clientIO(base,{auth:{token:token(id,version,expires)},transports:['websocket'],reconnection:false});sockets.push(s);
    await new Promise((resolve,reject)=>{s.once(expectError?'connect_error':'connect',resolve);s.once(expectError?'connect':'connect_error',reject);});
    return s;
  }
  const emit=(s,event,...args)=>new Promise((resolve,reject)=>s.timeout(3000).emit(event,...args,(err,result)=>err?reject(err):resolve(result)));
  const a=await connect(one),b=await connect(two),c=await connect(outsider);
  await t.test('outsider cannot join or type into another conversation; valid members can',async()=>{
    assert.equal((await emit(c,'join_conversation',cid)).success,false);
    assert.equal((await emit(c,'typing',{conversation_id:cid,is_typing:true})).success,false);
    assert.equal((await emit(a,'join_conversation',cid)).success,true);
    assert.equal((await emit(b,'join_conversation',cid)).success,true);
    const typed=new Promise(resolve=>b.once('user_typing',resolve));
    assert.equal((await emit(a,'typing',{conversation_id:cid,is_typing:true})).success,true);
    assert.equal((await typed).user_id,one);
  });
  await t.test('missing/null/array payloads are acknowledged as errors and server stays alive',async()=>{
    for(const value of [null,[],{},'bad']) assert.equal((await emit(a,'typing',value)).status,400);
    assert.equal((await emit(a,'typing')).status,400);
    assert.equal((await emit(a,'send_message',null)).status,400);
    assert.equal((await fetch(base+'/health')).status,200);
  });
  const originalKey=randomUUID();
  let leaked=0,received=0;
  c.on('new_message',()=>leaked++);b.on('new_message',()=>received++);
  await t.test('retry returns original message, creates one notice and never leaks to outsider',async()=>{
    const first=await emit(a,'send_message',{conversation_id:cid,message:'Original',client_message_id:originalKey});
    assert.equal(first.success,true);assert.equal(first.data.message,'Original');
    const retry=await emit(a,'send_message',{conversation_id:cid,message:'Overwrite attempt',client_message_id:originalKey});
    assert.equal(retry.data.id,first.data.id);assert.equal(retry.data.message,'Original');
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM chat_messages')).rows[0].n,1);
    assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM notifications WHERE type='chat'")).rows[0].n,1);
    await new Promise(r=>setTimeout(r,30));assert.equal(received,1);assert.equal(leaked,0);
    assert.equal((await emit(c,'send_message',{conversation_id:cid,message:'Intrusion',client_message_id:randomUUID()})).success,false);
  });
  await t.test('REST writes broadcast to sockets; retry of socket write through REST preserves text',async()=>{
    const send=body=>fetch(base+'/api/chat/conversations/'+cid+'/messages',{method:'POST',headers:{Authorization:'Bearer '+token(one),'Content-Type':'application/json'},body:JSON.stringify(body)});
    const retry=await send({message:'Changed via REST',client_message_id:originalKey});
    assert.equal(retry.status,200);assert.equal((await retry.json()).data.message,'Original');
    const event=new Promise(resolve=>b.once('new_message',resolve));
    const fresh=await send({message:'REST message',client_message_id:randomUUID()});assert.equal(fresh.status,201);
    assert.equal((await event).message,'REST message');
  });
  await t.test('notification failure rolls back message and conversation metadata',async()=>{
    const count=(await db.query('SELECT COUNT(*)::int AS n FROM chat_messages')).rows[0].n;
    const prior=pool.connect;
    pool.connect=async()=>({release(){},query(sql,args){if(sql.includes('INSERT INTO notifications'))throw new Error('simulated write failure');return db.query(sql,args);}});
    const r=await emit(a,'send_message',{conversation_id:cid,message:'Must rollback',client_message_id:randomUUID()});
    pool.connect=prior;
    assert.equal(r.status,500);
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM chat_messages')).rows[0].n,count);
    assert.equal((await db.query('SELECT last_message FROM conversations WHERE id=$1',[cid])).rows[0].last_message,'REST message');
  });
  await t.test('disabled/deleted accounts and revoked JWTs fail connection and current sockets lose access',async()=>{
    await db.query('UPDATE users SET is_active=FALSE WHERE id=$1',[outsider]);await connect(outsider,0,true);
    await db.query('UPDATE users SET token_version=1 WHERE id=$1',[two]);
    const disconnected=new Promise(resolve=>b.once('disconnect',resolve));
    await emit(a,'send_message',{conversation_id:cid,message:'No revoked delivery',client_message_id:randomUUID()});
    await disconnected;await connect(two,0,true);
    const renewed=await connect(two,1);
    await db.query('UPDATE users SET token_version=2 WHERE id=$1',[two]);
    assert.equal((await emit(renewed,'join_conversation',cid)).status,401);
    await connect(999999,0,true);
  });
  await t.test('expired signed JWT is rejected',async()=>{await connect(one,0,true,'-1s');});
});
