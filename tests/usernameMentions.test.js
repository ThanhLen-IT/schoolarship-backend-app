const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const express = require('express');
const jwt = require('jsonwebtoken');
const bcrypt = require('bcryptjs');
const { extractMentions } = require('../src/services/postMentionService');

test('mentions have UTF-16 offsets, ignore emails/URLs and bound distinct recipients', () => {
  const content = '🎓 Xin chào @LeN123, @len123! email a@len123.test https://site/@not_user @' + 'a'.repeat(31);
  const mentions = extractMentions('', content);
  assert.equal(mentions.length, 2);
  for (const m of mentions) assert.equal(content.slice(m.start_index, m.end_index).toLowerCase(), '@len123');
  assert.throws(() => extractMentions('', Array.from({ length: 11 }, (_, i) => '@user_' + i).join(' ')), /10/);
});

test('username changes, discovery and mentions over real HTTP/PostgreSQL', { timeout: 60000 }, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await fs.readFile(path.join(__dirname, 'fixtures/database-v1-schema.sql'), 'utf8'));
  await db.exec('SET search_path TO public');
  for (const name of ['20261110_midterm_mentor_ranking.sql', '20261111_mobile_completion.sql',
    '20261201_post_mentions.sql', '20261201_post_mentions.sql', '20261203_admin_community_realtime.sql', '20261204_mobile_api_completion.sql']) {
    await db.exec(await fs.readFile(path.join(__dirname, '../migrations', name), 'utf8'));
  }
  const pool = { query: (sql, params) => db.query(sql, params),
    connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) };
  const dbKey = require.resolve('../src/config/db');
  require.cache[dbKey] = { id: dbKey, filename: dbKey, loaded: true, exports: pool };
  const priorSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'username-mentions-test-only';
  t.after(() => { if (priorSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = priorSecret; });
  const hash = await bcrypt.hash('Password123', 4);
  const author = (await db.query("INSERT INTO users(email,password_hash,full_name,username) VALUES('author@test.local',$1,'Author','author123') RETURNING id", [hash])).rows[0].id;
  const target = (await db.query("INSERT INTO users(email,password_hash,full_name,username) VALUES('target@test.local',$1,'Target','len123') RETURNING id", [hash])).rows[0].id;
  const inactive = (await db.query("INSERT INTO users(email,password_hash,full_name,username,is_active) VALUES('inactive@test.local',$1,'Hidden','hidden123',FALSE) RETURNING id", [hash])).rows[0].id;
  const app = express();
  app.use(express.json());
  app.use('/api/users', require('../src/routes/userRoutes'));
  app.use('/api/posts', require('../src/routes/postRoutes'));
  app.use('/api/auth', require('../src/routes/authRoutes'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  async function api(url, { actor = author, method = 'GET', body } = {}) {
    const headers = {};
    if (actor !== null) headers.Authorization = 'Bearer ' + jwt.sign({ id: actor }, process.env.JWT_SECRET);
    if (body) headers['Content-Type'] = 'application/json';
    const r = await fetch('http://127.0.0.1:' + server.address().port + url, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: r.status, body: await r.json() };
  }
  await t.test('search requires authentication and never exposes private fields or inactive accounts', async () => {
    assert.equal((await api('/api/users/search?q=@le', { actor: null })).status, 401);
    const found = await api('/api/users/search?q=@Le');
    assert.equal(found.body.total, 1);
    assert.equal(found.body.data[0].id, target);
    for (const key of ['email', 'password_hash', 'reset_password_token']) assert.equal(found.body.data[0][key], undefined);
    assert.equal((await api('/api/users/search?q=%25%25')).body.total, 0);
    assert.equal((await api('/api/users/search?q=@hidden')).body.total, 0);
    assert.equal((await api('/api/users/' + inactive + '/public')).status, 404);
    assert.equal((await api('/api/users/by-username/%40LEN123')).body.data.id, target);
  });
  let postId;
  await t.test('pending post binds mentions without sending premature notifications', async () => {
    const r = await api('/api/posts', { method: 'POST', body: {
      title: 'Cảm ơn @len123', content: '🎓 @LeN123 @author123 @missing123 @hidden123 email x@len123.test'
    } });
    assert.equal(r.status, 201);
    postId = r.body.data.id;
    assert.equal(r.body.data.mentions.length, 3);
    const notices = await db.query("SELECT user_id, reference_id FROM notifications WHERE type='post_mention'");
    assert.deepEqual(notices.rows, []);
    assert.equal((await api('/api/posts/' + postId)).status,404);
    await db.query("UPDATE posts SET moderation_status='published' WHERE id=$1",[postId]);
    assert.equal((await api('/api/posts/' + postId)).body.data.mentions.length, 3);
    assert.equal((await api('/api/posts')).body.data[0].mentions.length, 3);
  });
  await t.test('renaming is normalized, unique, usable for login and keeps historical mentions bound to original ID', async () => {
    let r = await api('/api/users/profile', { actor: target, method: 'PUT', body: { username: '@NewLen123' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.username, 'newlen123');
    r = await api('/api/users/profile', { method: 'PUT', body: { username: '@NEWLEN123' } });
    assert.equal(r.status, 409);
    r = await api('/api/auth/login', { actor: null, method: 'POST', body: { identifier: '@NEWLEN123', password: 'Password123' } });
    assert.equal(r.status, 200);
    assert.equal(r.body.data.user.id, target);
    assert.equal((await api('/api/users/by-username/len123')).status, 404);
    await api('/api/users/profile', { method: 'PUT', body: { username: 'len123' } });
    const mentioned = (await api('/api/posts/' + postId)).body.data.mentions.filter(m => m.username === 'len123');
    assert.ok(mentioned.every(m => m.user_id === target));
  });
  await t.test('mention limit rejects post before insertion, mention persistence failure rolls back post', async () => {
    const before = (await db.query('SELECT COUNT(*)::int AS n FROM posts')).rows[0].n;
    const tooMany = await api('/api/posts', { method: 'POST', body: { title: 'Many', content: Array.from({ length: 11 }, (_, i) => '@user_' + i).join(' ') } });
    assert.equal(tooMany.status, 400);
    const originalQuery = pool.connect;
    pool.connect = async () => ({ release() {}, query(sql, params) {
      if (sql.startsWith('INSERT INTO post_mentions')) throw new Error('simulated notification failure');
      return db.query(sql, params);
    } });
    const failed = await api('/api/posts', { method: 'POST', body: { title: 'Rollback', content: '@newlen123' } });
    pool.connect = originalQuery;
    assert.equal(failed.status, 500);
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM posts')).rows[0].n, before);
  });
});
