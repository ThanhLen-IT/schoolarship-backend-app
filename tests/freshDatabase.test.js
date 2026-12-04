const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const bcrypt = require('bcryptjs');
const express = require('express');
const { PGlite } = require('@electric-sql/pglite');
const { targetDatabase, initializeFreshDatabase } = require('../scripts/init-fresh');
const { applyMigrations } = require('../scripts/lib/migrations');
const { buildSchema } = require('../scripts/export-schema');

const fields = { email: 'admin@fresh.test', fullName: 'Fresh Admin', username: 'fresh_admin', password: 'StrongFreshPassword123!' };
function clientFor(db, before = () => {}) {
  return { async query(sql, params) {
    await before(sql, params);
    if (params === undefined && sql.includes(';\n')) {
      await db.exec(sql); return { rows: [] };
    }
    return db.query(sql, params);
  }, async connect() { return { ...this, release() {} }; } };
}

test('fresh initialization requires an explicit target and rejects system databases and credential arguments', () => {
  assert.equal(targetDatabase(['--database=scholarship_db_v2']), 'scholarship_db_v2');
  for (const args of [[], ['--database=postgres'], ['--database=template0'],
    ['--database=bad;DROP'], ['--database=scholarship_db_v2', '--password=secret']]) {
    assert.throws(() => targetDatabase(args));
  }
});

test('the downloadable schema includes every migration and imports as an empty PostgreSQL database', { timeout: 60000 }, async t => {
  const sql = await fs.readFile(path.join(__dirname, '../database/schema-v2.sql'), 'utf8');
  assert.equal(sql, await buildSchema());
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(sql);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM public.users')).rows[0].n, 0);
  await db.query('SELECT source_url, official_url FROM public.scholarships LIMIT 0');
  await db.query('SELECT source_hash FROM public.scholarship_ai_reviews LIMIT 0');
  await db.query('SELECT client_message_id FROM public.chat_messages LIMIT 0');
});

test('fresh initialization creates only one hashed admin, all business tables empty, and rolls back failures', { timeout: 60000 }, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const client = clientFor(db);
  await assert.rejects(initializeFreshDatabase(client, { database: 'wrong_database', fields }), /không khớp/);
  await assert.rejects(initializeFreshDatabase(client, { database: 'postgres', fields: { ...fields, password: 'short' } }), /12/);
  const broken = clientFor(db, sql => { if (sql.startsWith('INSERT INTO users')) throw new Error('injected admin failure'); });
  await assert.rejects(initializeFreshDatabase(broken, { database: 'postgres', fields }), /injected admin failure/);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM pg_tables WHERE schemaname='public'")).rows[0].n, 0);
  const result = await initializeFreshDatabase(client, { database: 'postgres', fields });
  assert.equal(result.adminEmail, fields.email);
  const users = (await db.query('SELECT * FROM public.users')).rows;
  assert.equal(users.length, 1);
  assert.equal(users[0].role, 'admin');
  assert.equal(users[0].username, fields.username);
  assert.notEqual(users[0].password_hash, fields.password);
  assert.equal(await bcrypt.compare(fields.password, users[0].password_hash), true);
  const cols = (await db.query("SELECT column_name FROM information_schema.columns WHERE table_schema='public' AND table_name='scholarships'")).rows.map(r => r.column_name);
  assert.ok(cols.includes('source_url') && cols.includes('official_url'));
  assert.ok(!cols.includes('application_link'));
  const tables = (await db.query("SELECT tablename FROM pg_tables WHERE schemaname='public' AND tablename<>'users' AND tablename<>'scholarship_filter_aliases'")).rows;
  for (const { tablename } of tables) assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM public.' + tablename)).rows[0].n, 0, tablename);
  await assert.rejects(initializeFreshDatabase(client, { database: 'postgres', fields }), /DB đã có/);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM public.users')).rows[0].n, 1);
  await client.query('SET search_path TO public');
  await applyMigrations(client);
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM users')).rows[0].n, 1);
});

test('official URL migration converts only an empty legacy schema and refuses data loss in populated databases', { timeout: 60000 }, async t => {
  const sql = await fs.readFile(path.join(__dirname, '../migrations/20261130_scholarship_official_url.sql'), 'utf8');
  for (const populated of [false, true]) {
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec('CREATE TABLE scholarships(id integer, source_url text, application_link text)');
    if (populated) await db.exec("INSERT INTO scholarships VALUES(1, 'https://ybox.vn/original', 'https://forms.gle/form')");
    if (populated) {
      await assert.rejects(db.exec(sql), /Legacy scholarships/);
      await db.exec('ROLLBACK');
      assert.equal((await db.query('SELECT application_link FROM scholarships')).rows[0].application_link, 'https://forms.gle/form');
    } else {
      await db.exec(sql);
      await db.exec(sql);
      assert.equal((await db.query("SELECT column_name FROM information_schema.columns WHERE table_name='scholarships' AND column_name='application_link'")).rows.length, 0);
    }
  }
});

test('official URL round-trips through admin/public APIs with source_url preserved and forms rejected', { timeout: 60000 }, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  const client = clientFor(db);
  await initializeFreshDatabase(client, { database: 'postgres', fields });
  await db.exec('SET search_path TO public');
  const dbKey = require.resolve('../src/config/db');
  const ctlKey = require.resolve('../src/controllers/scholarshipController');
  const crawlerKey = require.resolve('../src/controllers/adminCrawlerController');
  const keys = [dbKey, ctlKey, crawlerKey];
  const previous = keys.map(key => require.cache[key]);
  t.after(() => keys.forEach((key, i) => { if (previous[i]) require.cache[key] = previous[i]; else delete require.cache[key]; }));
  require.cache[dbKey] = { id: dbKey, filename: dbKey, loaded: true, exports: client };
  delete require.cache[ctlKey]; delete require.cache[crawlerKey];
  const ctl = require('../src/controllers/scholarshipController');
  const crawler = require('../src/controllers/adminCrawlerController');
  const app = express(); app.use(express.json());
  app.post('/admin/scholarships', ctl.createScholarship);
  app.put('/admin/scholarships/:id', ctl.updateScholarship);
  app.put('/admin/crawler/:id', crawler.updateScholarship);
  app.get('/scholarships/:id', ctl.getScholarshipById);
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = 'http://127.0.0.1:' + server.address().port;
  async function api(url, method, body) {
    const r = await fetch(base + url, { method, headers: { 'Content-Type': 'application/json' }, body: body && JSON.stringify(body) });
    return { status: r.status, body: await r.json() };
  }
  const source = 'https://ybox.vn/hoc-bong/source';
  const official = 'https://university.test/scholarships/program';
  const wrapper = 'https://l.facebook.com/l.php?u=' + encodeURIComponent(official + '?fbclid=test');
  const created = await api('/admin/scholarships', 'POST', { title: 'Test scholarship', source_url: source, official_url: wrapper });
  assert.equal(created.status, 201, JSON.stringify(created.body));
  assert.equal(created.body.data.official_url, official);
  assert.equal(created.body.data.source_url, source);
  assert.equal(created.body.data.status, 'pending');
  const id = created.body.data.id;
  for (const route of ['/admin/scholarships/', '/admin/crawler/']) {
    assert.equal((await api(route + id, 'PUT', { official_url: 'https://forms.gle/form' })).status, 400);
    assert.equal((await api(route + id, 'PUT', { official_url: official + '?utm_source=forum' })).status, 200);
    assert.equal((await api(route + id, 'PUT', { application_link: official })).status, 400);
  }
  await db.query("UPDATE scholarships SET status='published', published_at=NOW() WHERE id=$1", [id]);
  const detail = await api('/scholarships/' + id, 'GET');
  assert.equal(detail.status, 200);
  assert.equal(detail.body.data.official_url, official);
  assert.equal(detail.body.data.source_url, source);
  assert.ok(!Object.hasOwn(detail.body.data, 'application_link'));
});
