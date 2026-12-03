const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { createAiReviewService } = require('../src/services/scholarshipAiReviewService');

test('AI review: real HTTP, durable PostgreSQL queue and selected-field apply', { timeout: 60000 }, async t => {
  const db = new PGlite();
  await db.exec(await fs.readFile(path.join(__dirname, 'fixtures/database-v1-schema.sql'), 'utf8'));
  const migration = await fs.readFile(path.join(__dirname, '../migrations/20261130_scholarship_ai_reviews.sql'), 'utf8');
  await db.exec(migration);
  await db.exec(migration);
  await db.exec('SET search_path TO public');
  const pool = {
    query: (sql, params) => db.query(sql, params),
    connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }),
  };
  const key = require.resolve('../src/config/db');
  require.cache[key] = { id: key, filename: key, loaded: true, exports: pool };
  const envKeys = ['JWT_SECRET', 'SCHOLARSHIP_AI_ENABLED', 'GEMINI_API_KEY', 'GEMINI_MODEL'];
  const prior = Object.fromEntries(envKeys.map(k => [k, process.env[k]]));
  Object.assign(process.env, { JWT_SECRET: 'test-secret', SCHOLARSHIP_AI_ENABLED: 'true', GEMINI_API_KEY: 'test-only', GEMINI_MODEL: 'test-model' });
  const admin = (await db.query("INSERT INTO users(email,password_hash,full_name,role) VALUES('admin@ai.test','test','Admin','admin') RETURNING id")).rows[0].id;
  const user = (await db.query("INSERT INTO users(email,password_hash,full_name) VALUES('user@ai.test','test','User') RETURNING id")).rows[0].id;
  const html = '<p>ABC Scholarship supports master study in Australia. Apply by April 30, 2027. Tuition fees only.</p><a href="https://example.test/apply">Apply online</a>';
  const create = async (status = 'pending', source = html) => (await db.query(
    'INSERT INTO scholarships(title,country,deadline,original_content_html,status,source_url) VALUES($1,$2,$3,$4,$5,$6) RETURNING id',
    ['ABC Scholarship', 'Canada', '2027-05-30', source, status, 'https://example.test/' + Math.random()],
  )).rows[0].id;
  const first = await create();
  const published = await create('published');
  const empty = await create('pending', null);
  let calls = 0;
  let failure = false;
  const service = createAiReviewService({ db: pool, generate: async () => {
    calls++;
    if (failure) throw Object.assign(new Error('private-provider-message'), { code: 'AI_RATE_LIMIT' });
    return { classification: 'scholarship', proposals: [
      { field: 'country', value: 'Australia', evidence: 'master study in Australia.' },
      { field: 'deadline', value: '2027-04-30', evidence: 'Apply by April 30, 2027.' },
      { field: 'study_levels', value: 'master', evidence: 'master study in Australia.' },
      { field: 'official_url', value: 'https://example.test/apply', evidence: 'https://example.test/apply' },
    ], warnings: [] };
  } });
  const app = express();
  app.use(express.json());
  app.use('/api/admin/scholarships', require('../src/routes/adminScholarshipRoutes'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  const base = `http://127.0.0.1:${server.address().port}/api/admin/scholarships`;
  async function api(endpoint, { method = 'GET', body, actor = admin } = {}) {
    const headers = { 'Content-Type': 'application/json' };
    if (actor) headers.Authorization = 'Bearer ' + jwt.sign({ id: actor, role: 'admin' }, process.env.JWT_SECRET);
    const response = await fetch(base + endpoint, { method, headers, body: body ? JSON.stringify(body) : undefined });
    return { status: response.status, body: await response.json() };
  }
  t.after(async () => {
    server.closeAllConnections();
    await new Promise(resolve => server.close(resolve));
    await db.close();
    for (const key of envKeys) { if (prior[key] === undefined) delete process.env[key]; else process.env[key] = prior[key]; }
  });
  let reviewId;
  await t.test('admin-only authorization and bounded input; disabled configuration makes no jobs', async () => {
    assert.equal((await api('/ai/status', { actor: null })).status, 401);
    assert.equal((await api('/ai/status', { actor: user })).status, 403);
    assert.equal((await api('/ai/reviews', { method: 'POST', body: { scholarship_ids: Array(101).fill(first) } })).status, 400);
    assert.equal((await api('/ai/reviews?scholarship_ids=NaN')).status, 400);
    process.env.SCHOLARSHIP_AI_ENABLED = 'false';
    assert.equal((await api(`/${first}/ai-review`, { method: 'POST' })).status, 503);
    process.env.SCHOLARSHIP_AI_ENABLED = 'true';
    assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM scholarship_ai_reviews')).rows[0].n, 0);
  });
  await t.test('bulk queue skips published/missing-source records and reuses active jobs', async () => {
    const response = await api('/ai/reviews', { method: 'POST', body: { scholarship_ids: [first, first, published, empty] } });
    assert.equal(response.status, 202);
    assert.equal(response.body.data.reviews.length, 1);
    assert.equal(response.body.data.skipped.length, 2);
    reviewId = response.body.data.reviews[0].id;
    const duplicate = await api(`/${first}/ai-review`, { method: 'POST' });
    assert.equal(duplicate.body.data.reviews[0].id, reviewId);
    assert.equal(calls, 0);
  });
  await t.test('worker persists normalized results without modifying scholarship; caches completed analysis', async () => {
    assert.equal(await service.runNext(), true);
    assert.equal(await service.runNext(), false);
    assert.equal(calls, 1);
    const response = await api(`/${first}/ai-review`);
    assert.equal(response.body.data.status, 'completed');
    assert.deepEqual(response.body.data.result.proposals.find(p => p.field === 'study_levels').value, ['master']);
    assert.equal((await db.query('SELECT country FROM scholarships WHERE id=$1', [first])).rows[0].country, 'Canada');
    await api(`/${first}/ai-review`, { method: 'POST' });
    assert.equal(await service.runNext(), false);
    assert.equal(calls, 1);
    assert.equal((await api(`/ai/reviews?scholarship_ids=${first},${published}`)).body.data.length, 1);
    const needsReview = await api('/?ai_filter=needs_review');
    assert.equal(needsReview.status, 200);
    assert.equal(needsReview.body.total, 0);
    const ready = await api('/?ai_filter=ready');
    assert.equal(ready.status, 200);
    assert.equal(ready.body.total, 1);
    assert.equal(ready.body.data[0].id, first);
    assert.equal((await api('/?ai_filter=unprocessed')).body.total, 2);
    assert.equal((await api('/?ai_filter=invalid')).status, 400);
  });
  await t.test('apply only selected validated fields, preserve original and pending state, record admin', async () => {
    const invalid = await api(`/${first}/ai-review/apply`, { method: 'POST', body: { review_id: reviewId, fields: ['status'] } });
    assert.equal(invalid.status, 400);
    for (const fields of [['continent'],['country']]) {
      const blocked = await api(`/${first}/ai-review/apply`, { method:'POST',body:{review_id:reviewId,fields} });
      assert.equal(blocked.status,400);
      assert.match(blocked.body.message,/Châu lục|Quốc gia/);
    }
    assert.equal((await db.query('SELECT country FROM scholarships WHERE id=$1',[first])).rows[0].country,'Canada');
    const response = await api(`/${first}/ai-review/apply`, { method: 'POST', body: { review_id: reviewId, fields: ['country','continent','type','study_levels'] } });
    assert.equal(response.status, 200);
    assert.equal(response.body.data.country, 'Australia');
    assert.equal(response.body.data.continent, 'Oceania');
    assert.equal(response.body.data.type, 'tuition');
    assert.equal(response.body.data.status, 'pending');
    assert.equal(response.body.data.original_content_html, html);
    const originalDate = (await db.query('SELECT deadline::text AS value FROM scholarships WHERE id=$1', [first])).rows[0].value;
    assert.equal(originalDate, '2027-05-30');
    const stored = (await db.query('SELECT * FROM scholarship_ai_reviews WHERE id=$1', [reviewId])).rows[0];
    assert.equal(stored.applied_by, admin);
    assert.deepEqual(stored.applied_fields, ['country','continent','type','study_levels']);
    assert.equal((await api(`/${first}/ai-review/apply`, { method: 'POST', body: { review_id: reviewId, fields: ['deadline'] } })).status, 409);
  });
  await t.test('changes during or after analysis invalidate results and prevent overwrites', async () => {
    const id = await create();
    let job = await api(`/${id}/ai-review`, { method: 'POST' });
    await db.query("UPDATE scholarships SET country='Japan' WHERE id=$1", [id]);
    const beforeCalls = calls;
    await service.runNext();
    assert.equal(calls, beforeCalls);
    assert.equal((await api(`/${id}/ai-review`)).body.data.status, 'stale');
    job = await api(`/${id}/ai-review`, { method: 'POST' });
    await service.runNext();
    await db.query("UPDATE scholarships SET deadline='2027-01-01' WHERE id=$1", [id]);
    assert.equal((await api(`/${id}/ai-review`)).body.data.status, 'stale');
    const response = await api(`/${id}/ai-review/apply`, { method: 'POST', body: { review_id: job.body.data.reviews[0].id, fields: ['country'] } });
    assert.equal(response.status, 409);
    assert.equal((await db.query('SELECT country FROM scholarships WHERE id=$1', [id])).rows[0].country, 'Japan');
  });
  await t.test('provider failure stays retryable; interrupted jobs fail without automatic paid retry', async () => {
    const id = await create();
    await api(`/${id}/ai-review`, { method: 'POST' });
    failure = true;
    await service.runNext();
    let current = (await api(`/${id}/ai-review`)).body.data;
    assert.equal(current.status, 'failed');
    assert.equal(current.error_code, 'AI_RATE_LIMIT');
    assert.ok(!JSON.stringify(current).includes('private-provider-message'));
    failure = false;
    await api(`/${id}/ai-review`, { method: 'POST' });
    await db.query("UPDATE scholarship_ai_reviews SET status='running',lease_until=NOW()-INTERVAL '1 minute' WHERE scholarship_id=$1 AND status='queued'", [id]);
    const beforeCalls = calls;
    await service.runNext();
    current = (await api(`/${id}/ai-review`)).body.data;
    assert.equal(current.status, 'failed');
    assert.equal(current.error_code, 'AI_INTERRUPTED');
    assert.equal(calls, beforeCalls);
  });
});
