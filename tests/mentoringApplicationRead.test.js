const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const express = require('express');
const jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');

test('mentoring application reads: pagination, history and participant privacy', { timeout: 60000 }, async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await fs.readFile(path.join(__dirname, '../database/schema-v2.sql'), 'utf8'));
  await db.exec('SET search_path TO public');
  let tail = Promise.resolve();
  async function connect() {
    const prior = tail;
    let release;
    tail = new Promise((resolve) => { release = resolve; });
    await prior;
    return { query: (sql, params) => db.query(sql, params), release };
  }
  const pool = {
    connect,
    query: async (sql, params) => {
      const client = await connect();
      try { return await client.query(sql, params); }
      finally { client.release(); }
    },
  };
  const dbKey = require.resolve('../src/config/db');
  require.cache[dbKey] = { id: dbKey, filename: dbKey, loaded: true, exports: pool };
  const oldSecret = process.env.JWT_SECRET;
  process.env.JWT_SECRET = 'mentoring-read-fixture-only';
  const [mentee, mentor, other, otherMentor, admin] = [7100, 7101, 7102, 7103, 7104];
  for (const [id, name, role] of [
    [mentee, 'Mentee Read', 'user'], [mentor, 'Mentor Read', 'mentor'],
    [other, 'Outside User', 'user'], [otherMentor, 'Outside Mentor', 'mentor'],
    [admin, 'Outside Admin', 'admin'],
  ]) {
    await db.query(`INSERT INTO users(id,email,password_hash,full_name,username,role,is_mentor)
      OVERRIDING SYSTEM VALUE VALUES($1,$2,'private-hash',$3,$4,$5,$6)`,
    [id, id + '@read.test', name, 'read_' + id, role, role === 'mentor']);
  }
  const scholarships = [];
  for (const title of ['History Scholarship', 'Current Scholarship']) {
    const result = await db.query(`INSERT INTO scholarships(title,organization,country,type,status,study_levels,official_url,deadline)
      VALUES($1,'School','Canada','full','published',ARRAY['master'],$2,'2099-01-01') RETURNING id`,
    [title, 'https://school.test/' + scholarships.length]);
    scholarships.push(result.rows[0].id);
  }
  const owned = [];
  for (let i = 0; i < 125; i++) {
    const status = i < 100 ? 'completed' : i < 120 ? 'pending' : 'in_progress';
    const result = await db.query(`INSERT INTO mentee_applications
      (mentee_id,mentor_id,scholarship_id,cv_file_url,introduction,status,created_at,mentoring_started_at,mentoring_completed_at)
      VALUES($1,$2,$3,'/private-cv/read-fixture.pdf','Goals and availability',$4::text,'2026-01-01','2026-01-01',
      CASE WHEN $4::text='completed' THEN '2026-01-02'::timestamp ELSE NULL END) RETURNING id`,
    [mentee, mentor, scholarships[i < 100 ? 0 : 1], status]);
    owned.push(result.rows[0].id);
  }
  for (let i = 0; i < 5; i++) {
    await db.query(`INSERT INTO mentee_applications(mentee_id,mentor_id,scholarship_id,cv_file_url)
      VALUES($1,$2,$3,'/private-cv/outsider.pdf')`, [other, otherMentor, scholarships[1]]);
  }
  const reversed = (await db.query(`INSERT INTO mentee_applications(mentee_id,mentor_id,scholarship_id,cv_file_url)
    VALUES($1,$2,$3,'/private-cv/reversed.pdf') RETURNING id`, [mentor, otherMentor, scholarships[1]])).rows[0].id;
  const oldest = owned[0];
  // Historical duplicate reviews must not duplicate rows or inflate the total.
  for (const rating of [2, 5]) {
    await db.query(`INSERT INTO mentor_reviews(mentor_id,mentee_id,application_id,rating,comment,created_at)
      VALUES($1,$2,$3,$4,$5,'2026-01-03')`, [mentor, mentee, oldest, rating, 'Review ' + rating]);
  }
  await db.query(`INSERT INTO mentoring_outcome_submissions
    (application_id,submitted_by,outcome,evidence_file_url,status,reviewed_by,reviewed_at,review_note)
    VALUES($1,$2,'awarded','/private-evidence/old.pdf','rejected',$3,NOW(),'Need clear evidence')`,
  [oldest, mentee, admin]);
  const outcome = (await db.query(`INSERT INTO mentoring_outcome_submissions
    (application_id,submitted_by,outcome,evidence_file_url,note)
    VALUES($1,$2,'awarded','/private-evidence/latest.pdf','Private submission note') RETURNING id`,
  [oldest, mentee])).rows[0].id;
  await db.query("UPDATE scholarships SET status='archived',deadline='2020-01-01' WHERE id=$1", [scholarships[0]]);

  const app = express();
  app.use(express.json());
  app.use('/api/mentoring', require('../src/routes/mentoringRoutes'));
  app.use(require('../src/middlewares/errorHandler').errorHandler);
  const server = app.listen(0, '127.0.0.1');
  await new Promise((resolve) => server.once('listening', resolve));
  t.after(async () => {
    server.closeAllConnections();
    await new Promise((resolve) => server.close(resolve));
    if (oldSecret === undefined) delete process.env.JWT_SECRET;
    else process.env.JWT_SECRET = oldSecret;
  });
  const base = 'http://127.0.0.1:' + server.address().port + '/api/mentoring/applications';
  async function api(url, actor = mentee, claims = {}) {
    const headers = actor === null ? {} : { Authorization: 'Bearer ' + jwt.sign({ id: actor, ...claims }, process.env.JWT_SECRET) };
    const response = await fetch(base + url, { headers });
    return { status: response.status, body: await response.json(), cache: response.headers.get('cache-control') };
  }
  await t.test('legacy response retains 100 rows while exposing all 125 through pagination', async () => {
    const first = await api('/mine');
    assert.equal(first.status, 200, JSON.stringify(first.body));
    assert.equal(first.body.total, 125);
    assert.equal(first.body.limit, 100);
    assert.equal(first.body.page, 1);
    assert.equal(first.body.totalPages, 2);
    assert.equal(first.body.hasMore, true);
    assert.equal(first.body.data.length, 100);
    assert.equal(first.cache, 'private, no-store');
    const second = await api('/mine?page=2');
    assert.equal(second.body.data.length, 25);
    assert.equal(second.body.hasMore, false);
    const ids = [...first.body.data, ...second.body.data].map((row) => row.id);
    assert.deepEqual(ids, [...owned].reverse());
    const detail = await api('/' + oldest);
    assert.equal(detail.body.data.id, oldest);
  });
  await t.test('small pages, empty filters and out-of-range pages have correct totals', async () => {
    const first = await api('/mine?limit=20');
    const second = await api('/mine?limit=20&page=2');
    assert.equal(first.body.totalPages, 7);
    assert.deepEqual(first.body.data.map((r) => r.id), [...owned].reverse().slice(0, 20));
    assert.deepEqual(second.body.data.map((r) => r.id), [...owned].reverse().slice(20, 40));
    const empty = await api('/mine?status=rejected');
    assert.equal(empty.body.total, 0);
    assert.equal(empty.body.totalPages, 0);
    assert.equal(empty.body.hasMore, false);
    assert.deepEqual(empty.body.data, []);
    const past = await api('/mine?page=99');
    assert.equal(past.body.total, 125);
    assert.equal(past.body.hasMore, false);
    assert.deepEqual(past.body.data, []);
  });
  await t.test('status, scholarship and username filters are scoped before counting', async () => {
    const r = await api(`/mine?status=pending&scholarship_id=${scholarships[1]}&search=%40read_${mentor}&limit=7&page=3`);
    assert.equal(r.body.total, 20);
    assert.equal(r.body.totalPages, 3);
    assert.equal(r.body.data.length, 6);
    assert.ok(r.body.data.every((row) => row.mentee_id === mentee && row.status === 'pending'));
    assert.equal((await api('/mine?search=History%20Scholarship')).body.total, 100);
    assert.equal((await api('/mine?search=Mentor%20Read')).body.total, 125);
    assert.equal((await api('/mine?search=Outside')).body.total, 0);
    for (const search of ['%', '_', "' OR 1=1 --"]) {
      assert.equal((await api('/mine?search=' + encodeURIComponent(search === '_' ? '__missing__' : search))).body.total, 0);
    }
  });
  await t.test('a mentor who also applies as mentee can filter each direction', async () => {
    assert.equal((await api('/mine', mentor)).body.total, 126);
    assert.equal((await api('/mine?viewer_role=mentor', mentor)).body.total, 125);
    const r = await api('/mine?viewer_role=mentee', mentor);
    assert.equal(r.body.total, 1);
    assert.equal(r.body.data[0].id, reversed);
    assert.equal(r.body.data[0].viewer_role, 'mentee');
    assert.equal((await api('/mine?viewer_role=mentor')).body.total, 0);
  });
  await t.test('detail includes latest outcome/review and retains archived scholarship history', async () => {
    const a = await api('/' + oldest);
    const b = await api('/' + oldest, mentor);
    assert.equal(a.status, 200);
    assert.equal(a.cache, 'private, no-store');
    assert.equal(a.body.data.viewer_role, 'mentee');
    assert.equal(b.body.data.viewer_role, 'mentor');
    assert.equal(a.body.data.outcome_submission_id, outcome);
    assert.equal(a.body.data.outcome_submission_status, 'pending');
    assert.equal(a.body.data.review_rating, 5);
    assert.equal(a.body.data.review_comment, 'Review 5');
    assert.equal(a.body.data.scholarship_status, 'archived');
    assert.equal(a.body.data.has_cv, true);
    for (const row of [a.body.data, ...(await api('/mine?page=2')).body.data]) {
      for (const key of ['cv_file_url', 'evidence_file_url', 'password_hash', 'email', 'note'])
        assert.equal(Object.hasOwn(row, key), false, key);
      assert.doesNotMatch(JSON.stringify(row), /private-cv|private-evidence|private-hash|@read\.test/);
    }
  });
  await t.test('unrelated users and admins cannot enumerate participant application details', async () => {
    const missing = await api('/2147483647');
    assert.equal(missing.status, 404);
    for (const actor of [other, otherMentor, admin]) {
      const r = await api('/' + oldest, actor, { role: 'admin' });
      assert.equal(r.status, 404);
      assert.deepEqual(r.body, missing.body);
    }
    assert.equal((await api('/mine', admin)).body.total, 0);
    assert.equal((await api('/' + oldest, null)).status, 401);
    assert.equal((await api('/mine', null)).status, 401);
    await db.query('UPDATE users SET is_active=FALSE WHERE id=$1', [mentee]);
    assert.equal((await api('/' + oldest)).status, 403);
    assert.equal((await api('/mine')).status, 403);
    await db.query('UPDATE users SET is_active=TRUE WHERE id=$1', [mentee]);
  });
  await t.test('invalid IDs and pagination/filter values fail validation without SQL errors', async () => {
    for (const id of ['0', '-1', '1.5', 'abc', '2147483648', '9007199254740991']) {
      assert.equal((await api('/' + id)).status, 400, id);
    }
    for (const query of ['page=0', 'page=-1', 'page=1.5', 'page=1&page=2', 'page=9007199254740991',
      'limit=0', 'limit=101', 'limit=hello', 'limit=1&limit=2', 'status=invalid', 'status=pending&status=completed',
      'viewer_role=admin', 'viewer_role=mentor&viewer_role=mentee', 'scholarship_id=0',
      'scholarship_id=2147483648', 'search=a&search=b', 'search=' + 'x'.repeat(201)]) {
      const r = await api('/mine?' + query);
      assert.equal(r.status, 400, query + ': ' + JSON.stringify(r.body));
    }
  });
  await t.test('deleted scholarship keeps mentoring history accessible with null scholarship fields', async () => {
    const detached = (await db.query(`INSERT INTO mentee_applications(mentee_id,mentor_id,scholarship_id,cv_file_url)
      VALUES($1,$2,NULL,'/private-cv/detached.pdf') RETURNING id`, [mentee, mentor])).rows[0].id;
    const r = await api('/' + detached);
    assert.equal(r.status, 200);
    assert.equal(r.body.data.scholarship_id, null);
    assert.equal(r.body.data.scholarship_title, null);
    assert.equal((await api('/mine')).body.total, 126);
  });
});
