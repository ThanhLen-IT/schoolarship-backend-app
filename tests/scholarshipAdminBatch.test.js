const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { createAiReviewService } = require('../src/services/scholarshipAiReviewService');

test('admin source filters and AI batches work across pages with a stable bounded selection', { timeout: 60000 }, async t => {
  const db = new PGlite();
  await db.exec(await fs.readFile(path.join(__dirname, 'fixtures/database-v1-schema.sql'), 'utf8'));
  await db.exec(await fs.readFile(path.join(__dirname, '../migrations/20261130_scholarship_ai_reviews.sql'), 'utf8'));
  await db.exec('SET search_path TO public');
  await db.exec(await fs.readFile(path.join(__dirname, '../migrations/20261204_scholarship_filter_taxonomy.sql'), 'utf8'));
  const pool = { query: (sql, args) => db.query(sql, args),
    connect: async () => ({ query: (sql, args) => db.query(sql, args), release() {} }) };
  const dbKey = require.resolve('../src/config/db');
  const previousDb = require.cache[dbKey];
  require.cache[dbKey] = { loaded: true, exports: pool };
  const envKeys = ['JWT_SECRET', 'SCHOLARSHIP_AI_ENABLED', 'GEMINI_API_KEY', 'GEMINI_MODEL'];
  const previousEnv = Object.fromEntries(envKeys.map(key => [key, process.env[key]]));
  Object.assign(process.env, { JWT_SECRET: 'batch-test-secret', SCHOLARSHIP_AI_ENABLED: 'true',
    GEMINI_API_KEY: 'test-only', GEMINI_MODEL: 'test-model' });
  const admin = (await db.query("INSERT INTO users(email,password_hash,full_name,role) VALUES('admin@batch.test','test','Admin','admin') RETURNING id")).rows[0].id;
  const user = (await db.query("INSERT INTO users(email,password_hash,full_name) VALUES('user@batch.test','test','User') RETURNING id")).rows[0].id;
  const html = '<p>Merit Scholarship for master study in Australia with full tuition funding.</p>';
  await db.query(`INSERT INTO scholarships(title,source_url,source_name,country,type,study_levels,deadline,status,original_content_html,created_at)
    SELECT 'Merit ' || n, 'https://ybox.test/' || n, CASE WHEN n = 1 THEN ' YBOX ' ELSE 'YBOX' END,
      'Australia', 'fully funded', ARRAY['master'], '2027-05-30', 'pending', $1, '2026-11-30'
    FROM generate_series(1,240) n`, [html]);
  await db.query(`INSERT INTO scholarships(title,source_url,source_name,country,status,original_content_html)
    SELECT 'UIT ' || n, 'https://uit.test/' || n, 'UIT Forum', 'Vietnam', 'pending',
      CASE WHEN n = 1 THEN NULL ELSE $1 END FROM generate_series(1,30) n`, [html]);
  await db.query(`INSERT INTO scholarships(title,source_url,source_name,country,status,original_content_html)
    SELECT 'Published ' || n, 'https://published.test/' || n, 'YBOX', 'Australia', 'published', $1
      FROM generate_series(1,3) n`, [html]);
  await db.query(`INSERT INTO scholarships(title,source_url,source_name,country,status,original_content_html)
    SELECT 'Other country ' || n, 'https://canada.test/' || n, 'YBOX', 'Canada', 'pending', $1
      FROM generate_series(1,5) n`, [html]);
  const specialSource = "Special' OR 1=1 --";
  await db.query(`INSERT INTO scholarships(title,source_name,status) VALUES ('Custom', $1, 'pending'), ('Manual', NULL, 'pending')`, [specialSource]);
  const app = express();
  app.use(express.json());
  app.use('/api/admin/scholarships', require('../src/routes/adminScholarshipRoutes'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await db.close();
    if (previousDb) require.cache[dbKey] = previousDb; else delete require.cache[dbKey];
    for (const key of envKeys) {
      if (previousEnv[key] === undefined) delete process.env[key]; else process.env[key] = previousEnv[key];
    }
  });
  const base = `http://127.0.0.1:${server.address().port}/api/admin/scholarships`;
  async function api(endpoint, { body, actor = admin } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (actor) headers.Authorization = 'Bearer ' + jwt.sign({ id: actor }, process.env.JWT_SECRET);
    const response = await fetch(base + endpoint, { method: body ? 'POST' : 'GET', headers,
      body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  }
  const filters = { source_name: 'YBOX', search: 'Merit', status: 'pending', country: 'Australia',
    type: 'fully funded', study_level: 'master', deadline_from: '2027-01-01', deadline_to: '2027-12-31', sort: 'newest' };
  const count = async () => (await db.query('SELECT COUNT(*)::int AS n FROM scholarship_ai_reviews')).rows[0].n;

  await t.test('sources and bulk endpoints require an admin session', async () => {
    for (const actor of [null, user]) {
      const expected = actor ? 403 : 401;
      assert.equal((await api('/sources', { actor })).status, expected);
      assert.equal((await api('/ai/reviews/batch', { actor, body: { filters, limit: 200 } })).status, expected);
    }
    assert.equal(await count(), 0);
  });
  await t.test('source choices include custom sources; the same exact filter applies to rows and counts', async () => {
    const sources = await api('/sources');
    assert.equal(sources.status, 200);
    assert.deepEqual(sources.body.data.find(row => row.source_name === 'YBOX'), { source_name: 'YBOX', count: 248 });
    assert.ok(sources.body.data.some(row => row.source_name === specialSource));
    const page = await api('/?' + new URLSearchParams({ ...filters, page: 2, limit: 100 }));
    assert.equal(page.body.total, 240);
    assert.equal(page.body.data.length, 100);
    assert.deepEqual(page.body.data.map(row => row.id), Array.from({ length: 100 }, (_, i) => 140 - i));
    const exact = await api('/?' + new URLSearchParams({ source_name: specialSource }));
    assert.equal(exact.body.total, 1);
    assert.equal(exact.body.data[0].title, 'Custom');
    assert.equal((await api('/?source_name=missing')).body.total, 0);
  });
  await t.test('invalid filters and unbounded limits enqueue nothing', async () => {
    for (const limit of [0, 501, 5.5, '200', null]) {
      assert.equal((await api('/ai/reviews/batch', { body: { filters, limit } })).status, 400);
    }
    for (const invalid of [[], null, { status: 'published' }, { source_name: {} }, { sql: 'DROP TABLE scholarships' },
      { ai_filter: 'invalid' }, { deadline_from: '2027-02-30' }]) {
      assert.equal((await api('/ai/reviews/batch', { body: { filters: invalid } })).status, 400);
    }
    process.env.SCHOLARSHIP_AI_ENABLED = 'false';
    assert.equal((await api('/ai/reviews/batch', { body: { filters } })).status, 503);
    process.env.SCHOLARSHIP_AI_ENABLED = 'true';
    assert.equal(await count(), 0);
  });
  await t.test('one request selects 200 across all pages; later requests reach the remainder without offset drift', async () => {
    const first = await api('/ai/reviews/batch', { body: { filters } });
    assert.equal(first.status, 202);
    assert.equal(first.body.data.limit, 200);
    assert.equal(first.body.data.matched, 200);
    assert.equal(first.body.data.reviews.length, 200);
    assert.equal(first.body.data.reviews[0].scholarship_id, 240);
    assert.equal(first.body.data.reviews.at(-1).scholarship_id, 41);
    const second = await api('/ai/reviews/batch', { body: { filters, limit: 200 } });
    assert.equal(second.body.data.reviews.length, 40);
    assert.equal(await count(), 240);
    const third = await api('/ai/reviews/batch', { body: { filters, limit: 200 } });
    assert.equal(third.status, 200);
    assert.equal(third.body.success, true);
    assert.equal(third.body.data.matched, 0);
    const stats = (await db.query('SELECT status, requested_by, COUNT(*)::int AS n FROM scholarship_ai_reviews GROUP BY status, requested_by')).rows;
    assert.deepEqual(stats, [{ status: 'queued', requested_by: admin, n: 240 }]);
  });
  await t.test('explicit AI-state filters reuse active jobs, while source changes select only that source', async () => {
    const reused = await api('/ai/reviews/batch', { body: { filters: { ...filters, ai_filter: 'active' }, limit: 50 } });
    assert.equal(reused.body.data.reviews.length, 50);
    assert.equal(await count(), 240);
    const uit = await api('/ai/reviews/batch', { body: { filters: { source_name: 'UIT Forum' }, limit: 100 } });
    assert.equal(uit.body.data.matched, 30);
    assert.equal(uit.body.data.reviews.length, 29);
    assert.equal(uit.body.data.skipped.length, 1);
    const wrongSource = await db.query(`SELECT r.id FROM scholarship_ai_reviews r JOIN scholarships s ON s.id=r.scholarship_id
      WHERE s.status <> 'pending' OR s.country = 'Canada'`);
    assert.equal(wrongSource.rows.length, 0);
  });
});

test('a large enqueue request stops adding new jobs at the queue capacity', async () => {
  let inserts = 0;
  const db = { async query(sql, args) {
    if (sql.startsWith('SELECT COUNT')) return { rows: [{ count: 999 }] };
    if (sql.startsWith('SELECT * FROM scholarships')) return { rows: [{ id: args[0], title: 'Test', status: 'pending',
      original_content_html: '<p>Scholarship funding for masters at the university in Australia.</p>' }] };
    if (sql.startsWith('INSERT INTO scholarship_ai_reviews')) { inserts++; return { rows: [{ id: inserts }] }; }
    return { rows: [] };
  } };
  const service = createAiReviewService({ db, config: () => ({ configured: true, model: 'test' }) });
  const result = await service.enqueue([{ id: 1, adminId: 1 }, { id: 2, adminId: 1 }]);
  assert.equal(inserts, 1);
  assert.equal(result.skipped.length, 1);
  assert.match(result.skipped[0].reason, /đang đầy/);
});
