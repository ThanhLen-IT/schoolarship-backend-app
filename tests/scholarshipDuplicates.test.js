const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const { normalizeScholarshipCycle } = require('../src/utils/scholarshipCycle');
const { findDuplicates } = require('../src/services/scholarshipDuplicateService');
const { createAiReviewService } = require('../src/services/scholarshipAiReviewService');

async function database(t) {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await fs.readFile(path.join(__dirname, '../database/schema-v2.sql'), 'utf8'));
  await db.exec('SET search_path TO public');
  return db;
}
async function insert(db, url, cycle, source = null) {
  return (await db.query(`INSERT INTO scholarships(title,official_url,scholarship_cycle,source_url)
    VALUES('Scholarship',$1,$2,$3) RETURNING *`, [url, cycle, source])).rows[0];
}
const official = 'https://university.test/scholarships/program';

test('scholarship editions require an explicit year/intake and normalize Vietnamese round labels', () => {
  assert.equal(normalizeScholarshipCycle('2027 Đợt 1'), '2027-dot-1');
  assert.equal(normalizeScholarshipCycle('2026-2027'), '2026-2027');
  assert.equal(normalizeScholarshipCycle(''), null);
  for (const value of ['next year', 'dot-1', [], '2027/2028']) assert.throws(() => normalizeScholarshipCycle(value));
});

test('database key detects cross-source URL variants, preserves semantic parameters and allows different editions', { timeout: 60000 }, async t => {
  const db = await database(t);
  const first = await insert(db, 'https://UNIVERSITY.test:443/scholarships/program/?b=2&a=1&utm_source=ybox#eligibility', '2027', 'https://ybox.vn/source');
  assert.equal(first.official_url_key, official + '?a=1&b=2');
  await assert.rejects(insert(db, official + '?a=1&b=2', '2027', 'https://forum.uit.edu.vn/t/1'), {
    code: '23505', constraint: 'uq_scholarships_official_cycle',
  });
  const next = await insert(db, official + '?a=1&b=2', '2028', 'https://forum.uit.edu.vn/t/2');
  await assert.rejects(db.query('UPDATE scholarships SET scholarship_cycle=$1 WHERE id=$2', ['2027', next.id]), { code: '23505' });
  assert.equal((await db.query('SELECT scholarship_cycle FROM scholarships WHERE id=$1', [next.id])).rows[0].scholarship_cycle, '2028');
  await insert(db, official + '?a=2&b=2', '2027');
  await insert(db, official + '#/edition/a', '2027');
  await insert(db, official + '#/edition/b', '2027');
  assert.equal((await db.query('SELECT source_url FROM scholarships WHERE id=$1', [first.id])).rows[0].source_url, 'https://ybox.vn/source');
});

test('unknown editions stay pending and cannot be published while an unresolved same-URL candidate exists', { timeout: 60000 }, async t => {
  const db = await database(t);
  const unknown = await insert(db, official, null);
  const known = await insert(db, official + '/?fbclid=tracking', '2027');
  const candidates = await findDuplicates(db, { officialUrl: official, cycle: '2027', id: known.id });
  assert.equal(candidates[0].id, unknown.id);
  assert.equal(candidates[0].duplicate_kind, 'review');
  for (const id of [unknown.id, known.id]) {
    await assert.rejects(db.query("UPDATE scholarships SET status='published' WHERE id=$1", [id]), {
      code: '23514', constraint: 'scholarship_duplicate_review_required',
    });
  }
  await db.query('UPDATE scholarships SET scholarship_cycle=$1 WHERE id=$2', ['2028', unknown.id]);
  await db.query("UPDATE scholarships SET status='published' WHERE id IN ($1,$2)", [unknown.id, known.id]);
  assert.equal((await db.query("SELECT COUNT(*)::int AS n FROM scholarships WHERE status='published'")).rows[0].n, 2);
  assert.equal((await findDuplicates(db, { officialUrl: official, cycle: '2027', id: known.id })).length, 0);
});

test('simultaneously submitted confirmed editions have exactly one winning database insert', { timeout: 60000 }, async t => {
  const db = await database(t);
  const results = await Promise.allSettled([
    insert(db, official, '2027', 'https://ybox.vn/a'),
    insert(db, official + '/#section', '2027', 'https://forum.uit.edu.vn/t/5'),
  ]);
  assert.equal(results.filter(r => r.status === 'fulfilled').length, 1);
  assert.equal(results.find(r => r.status === 'rejected').reason.constraint, 'uq_scholarships_official_cycle');
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM scholarships')).rows[0].n, 1);
});

test('migration refuses pre-existing confirmed collisions without deleting or merging scholarship data', { timeout: 60000 }, async t => {
  const db = await database(t);
  await db.exec('DROP INDEX uq_scholarships_official_cycle');
  await insert(db, official, '2027', 'https://ybox.vn/one');
  await insert(db, official + '/', '2027', 'https://forum.uit.edu.vn/t/one');
  const migration = await fs.readFile(path.join(__dirname, '../migrations/20261130_scholarship_deduplication.sql'), 'utf8');
  await assert.rejects(db.exec(migration), { code: '23505' });
  await db.exec('ROLLBACK');
  assert.equal((await db.query('SELECT COUNT(*)::int AS n FROM scholarships')).rows[0].n, 2);
});

test('admin HTTP create/update/approval and duplicate check enforce the same rules and authorization', { timeout: 60000 }, async t => {
  const db = await database(t);
  const admin = (await db.query("INSERT INTO users(email,password_hash,full_name,role) VALUES('admin@dup.test','test','Admin','admin') RETURNING id")).rows[0].id;
  const user = (await db.query("INSERT INTO users(email,password_hash,full_name) VALUES('user@dup.test','test','User') RETURNING id")).rows[0].id;
  const pool = { query: (sql, params) => db.query(sql, params), connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) };
  const dbKey = require.resolve('../src/config/db');
  require.cache[dbKey] = { id: dbKey, filename: dbKey, loaded: true, exports: pool };
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'dedup-test-secret';
  t.after(() => { if (oldSecret === undefined) delete process.env.JWT_SECRET; else process.env.JWT_SECRET = oldSecret; });
  const app = express(); app.use(express.json());
  app.use('/api/admin/scholarships', require('../src/routes/adminScholarshipRoutes'));
  app.use('/api/admin/crawler', require('../src/routes/adminCrawlerRoutes'));
  const server = app.listen(0, '127.0.0.1');
  await new Promise(resolve => server.once('listening', resolve));
  t.after(async () => { server.closeAllConnections(); await new Promise(resolve => server.close(resolve)); });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/admin';
  async function api(route, method, body, actor = admin) {
    const headers = { 'Content-Type': 'application/json' };
    if (actor) headers.Authorization = 'Bearer ' + jwt.sign({ id: actor, role: actor === admin ? 'admin' : 'user' }, process.env.JWT_SECRET);
    const response = await fetch(base + route, { method, headers, body: body && JSON.stringify(body) });
    return { status: response.status, body: await response.json() };
  }
  const candidate = { title: 'First', official_url: official, scholarship_cycle: '2027', source_url: 'https://ybox.vn/first' };
  const first = await api('/scholarships', 'POST', candidate);
  assert.equal(first.status, 201, JSON.stringify(first.body));
  const id = first.body.data.id;
  const duplicate = await api('/scholarships', 'POST', { ...candidate, source_url: 'https://forum.uit.edu.vn/t/second' });
  assert.equal(duplicate.status, 409);
  assert.equal(duplicate.body.duplicates[0].id, id);
  assert.match(duplicate.body.message, new RegExp('#' + id));
  assert.equal((await api('/scholarships/duplicates/check', 'POST', candidate, null)).status, 401);
  assert.equal((await api('/scholarships/duplicates/check', 'POST', candidate, user)).status, 403);
  const check = await api('/scholarships/duplicates/check', 'POST', candidate);
  assert.equal(check.body.data[0].duplicate_kind, 'duplicate');
  assert.equal((await api('/scholarships/duplicates/check', 'POST', { ...candidate, exclude_id: id })).body.data.length, 0);
  const unknown = await api('/scholarships', 'POST', { ...candidate, scholarship_cycle: null, source_url: 'https://forum.uit.edu.vn/t/unknown' });
  assert.equal(unknown.status, 201);
  const unknownId = unknown.body.data.id;
  assert.equal((await api('/scholarships/' + unknownId, 'PUT', { scholarship_cycle: '2027' })).status, 409);
  assert.equal((await api('/scholarships/' + unknownId + '/approve', 'PATCH', {})).status, 409);
  assert.equal((await api('/crawler/scholarships/' + unknownId + '/approve', 'POST', {})).status, 409);
  assert.equal((await api('/scholarships/' + unknownId, 'PUT', { scholarship_cycle: '2028' })).status, 200);
  assert.equal((await api('/scholarships/' + unknownId + '/approve', 'PATCH', {})).status, 200);
});

test('AI applying a duplicate URL/edition rolls back all selected fields and retains the completed review', { timeout: 60000 }, async t => {
  const db = await database(t);
  await insert(db, official, '2027');
  const html = '<p>This scholarship is for the 2027 intake. Master study in Vietnam.</p><a href="' + official + '">Official information</a>';
  const draft = (await db.query('INSERT INTO scholarships(title,original_content_html) VALUES($1,$2) RETURNING *', ['Draft', html])).rows[0];
  const pool = { query: (sql, params) => db.query(sql, params), connect: async () => ({ query: (sql, params) => db.query(sql, params), release() {} }) };
  const service = createAiReviewService({ db: pool, config: () => ({ configured: true, model: 'test', enabled: true }), generate: async () => ({
    classification: 'scholarship', warnings: [], proposals: [
      { field: 'official_url', value: official, evidence: official },
      { field: 'scholarship_cycle', value: '2027', evidence: 'This scholarship is for the 2027 intake.' },
    ],
  }) });
  const queue = await service.enqueue([{ id: draft.id, adminId: null }]);
  const reviewId = queue.reviews[0].id;
  await service.runNext();
  await assert.rejects(service.apply({ scholarshipId: draft.id, reviewId, fields: ['official_url', 'scholarship_cycle'], adminId: null }), {
    code: 'AI_SCHOLARSHIP_DUPLICATE', status: 409,
  });
  const after = (await db.query('SELECT * FROM scholarships WHERE id=$1', [draft.id])).rows[0];
  assert.equal(after.official_url, null);
  assert.equal(after.scholarship_cycle, null);
  assert.equal(after.status, 'pending');
  assert.equal((await db.query('SELECT status FROM scholarship_ai_reviews WHERE id=$1', [reviewId])).rows[0].status, 'completed');
});
