const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path');
const express = require('express'),
  jwt = require('jsonwebtoken'),
  { PGlite } = require('@electric-sql/pglite');
test(
  'P1: unranked mentor, real application, private evidence, admin decision and ranking',
  { timeout: 60000 },
  async (t) => {
    const db = new PGlite();
    t.after(() => db.close());
    await db.exec(
      await fs.readFile(
        path.join(__dirname, '../database/schema-v2.sql'),
        'utf8',
      ),
    );
    await db.exec('SET search_path TO public');
    let tail = Promise.resolve();
    async function connect() {
      const prior = tail;
      let release;
      tail = new Promise((r) => (release = r));
      await prior;
      return { query: (s, p) => db.query(s, p), release };
    }
    const pool = {
      connect,
      query: async (s, p) => {
        const c = await connect();
        try {
          return await c.query(s, p);
        } finally {
          c.release();
        }
      },
    };
    const key = require.resolve('../src/config/db');
    require.cache[key] = {
      id: key,
      filename: key,
      loaded: true,
      exports: pool,
    };
    const oldSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'p1-fixture-only';
    const users = [];
    for (const [name, role] of [
      ['Mentee', 'user'],
      ['Mentor', 'mentor'],
      ['Admin', 'admin'],
      ['Other', 'user'],
    ])
      users.push(
        (
          await db.query(
            `INSERT INTO users(id,email,password_hash,full_name,username,role,is_mentor) OVERRIDING SYSTEM VALUE VALUES($6,$1,'hash',$2,$3,$4,$5) RETURNING id`,
            [
              name + '@p1.test',
              name,
              name.toLowerCase() + '_p1',
              role,
              role === 'mentor',
              5000 + users.length,
            ],
          )
        ).rows[0].id,
      );
    const [mentee, mentor, admin, other] = users,
      sch = [];
    for (const title of ['A', 'B'])
      sch.push(
        (
          await db.query(
            `INSERT INTO scholarships(title,organization,country,type,status,study_levels,official_url) VALUES($1::text,'School','VN','full','published',ARRAY['master'],'https://school.test/scholarships/' || $1) RETURNING id`,
            [title],
          )
        ).rows[0].id,
      );
    for (const [s, rate] of [
      [sch[0], 100],
      [sch[1], 200],
    ])
      await db.query(
        `INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url,status,hourly_rate) VALUES($1,$2,'fixture.pdf','approved',$3)`,
        [mentor, s, rate],
      );
    const ranking = require('../src/controllers/mentorRankingController'),
      app = express();
    app.use(express.json());
    app.use(ranking.invalidateAfterWrite);
    app.use('/api/mentoring', require('../src/routes/mentoringRoutes'));
    app.use(
      '/api/admin/mentoring',
      require('../src/routes/adminMentoringRoutes'),
    );
    app.use('/api/mentors', require('../src/routes/mentorRoutes'));
    app.use('/api/users', require('../src/routes/userRoutes'));
    app.use(require('../src/middlewares/errorHandler').errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const folder = path.join(__dirname, '../uploads'),
      before = new Set(await fs.readdir(folder));
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      for (const name of await fs.readdir(folder))
        if (!before.has(name) && /^evidence-500[0-3]-/.test(name))
          await fs.unlink(path.join(folder, name)).catch(() => {});
      ranking.invalidateCache();
      if (oldSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = oldSecret;
    });
    const token = (actor) =>
      'Bearer ' + jwt.sign({ id: actor }, process.env.JWT_SECRET);
    async function api(
      url,
      { actor = mentee, method = 'GET', body, form } = {},
    ) {
      const headers = { Authorization: token(actor) };
      if (body) headers['Content-Type'] = 'application/json';
      const r = await fetch(base + url, {
        method,
        headers,
        body: form || (body ? JSON.stringify(body) : undefined),
      });
      return { status: r.status, body: await r.json() };
    }
    const pdf = (bytes = '%PDF-1.7\nprivate evidence') => {
      const f = new FormData();
      f.set('outcome', 'awarded');
      f.set('note', 'Official letter');
      f.set(
        'evidence_file',
        new Blob([bytes], { type: 'application/pdf' }),
        'result.pdf',
      );
      return f;
    };
    const rankUrl = `/api/mentors/ranking?scholarship_id=${sch[0]}`;
    let application, submission;
    await t.test(
      'approved directory includes new mentor; ranking empty and detail scoped to scholarship A',
      async () => {
        let r = await api(
          `/api/mentors?scholarship_id=${sch[0]}&search=mentor_p1&limit=1`,
        );
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.totalPages, 1);
        assert.equal(r.body.data[0].username, 'mentor_p1');
        r = await api(rankUrl);
        assert.equal(r.body.total, 0);
        r = await api(`/api/mentors/${mentor}?scholarship_id=${sch[0]}`);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(Number(r.body.data.mentor.hourly_rate), 100);
        assert.equal(r.body.data.mentor.username, 'mentor_p1');
      },
    );
    await t.test(
      'profile fields persist, may clear optional data and reject duplicate usernames',
      async () => {
        let r = await api('/api/users/profile', {
          method: 'PUT',
          body: {
            full_name: 'Lên',
            username: '@New_Len',
            university: 'UIT',
            major: 'Networks',
            bio: 'Goals',
            skills: ['Linux', 'SQL'],
          },
        });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.data.username, 'new_len');
        assert.deepEqual(r.body.data.skills, ['Linux', 'SQL']);
        r = await api('/api/users/profile', {
          method: 'PUT',
          body: { university: '', major: '', bio: '', skills: [] },
        });
        assert.equal(r.status, 200);
        assert.equal(r.body.data.university, null);
        assert.equal(r.body.data.bio, null);
        r = await api('/api/users/profile', {
          method: 'PUT',
          body: { username: 'mentor_p1' },
        });
        assert.equal(r.status, 409);
      },
    );
    await t.test(
      'private CV application persists, duplicate is blocked and result requires completion',
      async () => {
        const f = new FormData();
        f.set('mentor_id', mentor);
        f.set('scholarship_id', sch[0]);
        f.set('introduction', 'Review my essay');
        f.set(
          'cv',
          new Blob(['%PDF-1.7\nCV'], { type: 'application/pdf' }),
          'cv.pdf',
        );
        let r = await api('/api/mentoring/applications/with-cv', {
          method: 'POST',
          form: f,
        });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        application = r.body.data.id;
        assert.equal(
          (
            await db.query(
              'SELECT introduction FROM mentee_applications WHERE id=$1',
              [application],
            )
          ).rows[0].introduction,
          'Review my essay',
        );
        r = await api('/api/mentoring/applications/with-cv', {
          method: 'POST',
          form: f,
        });
        assert.equal(r.status, 409);
        r = await api(
          `/api/mentoring/applications/${application}/outcome-submissions`,
          { method: 'POST', form: pdf() },
        );
        assert.equal(r.status, 409);
        for (const action of ['accept', 'start']) {
          r = await api(`/api/mentoring/applications/${application}/progress`, {
            actor: mentor,
            method: 'PATCH',
            body: { action },
          });
          assert.equal(r.status, 200);
        }
        r = await api(
          `/api/mentoring/applications/${application}/response-requests`,
          { method: 'POST', body: { request_note: 'Essay' } },
        );
        assert.equal(r.status, 201);
        const request = r.body.data.id;
        r = await api(`/api/mentoring/response-requests/${request}/respond`, {
          actor: mentor,
          method: 'PATCH',
          body: { response_note: 'Reviewed' },
        });
        assert.equal(r.status, 200);
        r = await api(`/api/mentoring/applications/${application}/progress`, {
          method: 'PATCH',
          body: { action: 'complete' },
        });
        assert.equal(r.status, 200);
        r = await api(`/api/mentors/${mentor}/reviews`, {
          method: 'POST',
          body: { application_id: application, rating: 5 },
        });
        assert.equal(r.status, 201);
        assert.equal((await api(rankUrl)).body.total, 0);
      },
    );
    await t.test(
      'only owning mentee can submit PDF, only one pending, evidence remains private',
      async () => {
        const url = `/api/mentoring/applications/${application}/outcome-submissions`;
        for (const actor of [other, mentor])
          assert.equal(
            (await api(url, { method: 'POST', actor, form: pdf() })).status,
            404,
          );
        assert.equal(
          (await api(url, { method: 'POST', form: pdf('not PDF') })).status,
          400,
        );
        let r = await api(url, { method: 'POST', form: pdf() });
        assert.equal(r.status, 201, JSON.stringify(r.body));
        submission = r.body.data.id;
        assert.equal(
          (await api(url, { method: 'POST', form: pdf() })).status,
          409,
        );
        assert.equal((await api(rankUrl)).body.total, 0);
        const evidence =
          base + `/api/mentoring/outcome-submissions/${submission}/evidence`;
        assert.equal((await fetch(evidence)).status, 401);
        for (const [actor, status] of [
          [other, 404],
          [mentor, 404],
          [admin, 200],
          [mentee, 200],
        ]) {
          const r = await fetch(evidence, {
            headers: { Authorization: token(actor) },
          });
          assert.equal(r.status, status);
          if (status === 200) {
            assert.equal(r.headers.get('cache-control'), 'no-store');
            assert.match(await r.text(), /^%PDF-/);
          }
        }
        r = await api('/api/mentoring/applications/mine');
        assert.equal(r.body.data[0].outcome_submission_status, 'pending');
      },
    );
    await t.test(
      'admin refusal requires reason; rejected mentee resubmits, old API cannot bypass evidence',
      async () => {
        assert.equal(
          (
            await api('/api/admin/mentoring/outcome-submissions', {
              actor: other,
            })
          ).status,
          403,
        );
        let r = await api(
          '/api/admin/mentoring/outcome-submissions?status=pending&limit=1',
          { actor: admin },
        );
        assert.equal(r.status, 200);
        assert.equal(r.body.total, 1);
        assert.equal(r.body.data[0].application_id, application);
        const url = `/api/admin/mentoring/outcome-submissions/${submission}/review`;
        assert.equal(
          (
            await api(url, {
              actor: admin,
              method: 'PATCH',
              body: { decision: 'rejected' },
            })
          ).status,
          400,
        );
        assert.equal(
          (
            await api(url, {
              actor: admin,
              method: 'PATCH',
              body: { decision: 'rejected', note: 'Need clearer letter' },
            })
          ).status,
          200,
        );
        assert.equal(
          (
            await api(url, {
              actor: admin,
              method: 'PATCH',
              body: { decision: 'approved' },
            })
          ).status,
          409,
        );
        r = await api('/api/mentoring/applications/mine');
        assert.equal(r.body.data[0].outcome_review_note, 'Need clearer letter');
        assert.equal(
          (
            await api(
              `/api/admin/mentoring/applications/${application}/outcome`,
              { actor: admin, method: 'PATCH', body: { outcome: 'awarded' } },
            )
          ).status,
          400,
        );
        r = await api(
          `/api/mentoring/applications/${application}/outcome-submissions`,
          { method: 'POST', form: pdf() },
        );
        assert.equal(r.status, 201);
        submission = r.body.data.id;
        assert.equal((await api(rankUrl)).body.total, 0);
      },
    );
    await t.test(
      'only admin approval updates success rate and invalidates previously cached ranking',
      async () => {
        const url = `/api/admin/mentoring/outcome-submissions/${submission}/review`;
        assert.equal(
          (
            await api(url, {
              actor: mentor,
              method: 'PATCH',
              body: { decision: 'approved' },
            })
          ).status,
          403,
        );
        let r = await api(url, {
          actor: admin,
          method: 'PATCH',
          body: { decision: 'approved', note: 'Checked' },
        });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        r = await api(rankUrl);
        assert.equal(r.status, 200);
        assert.equal(r.body.total, 1);
        assert.equal(r.body.data[0].mentor_id, mentor);
        assert.equal(r.body.data[0].mentee_success_rate, 100);
        assert.equal(r.body.data[0].rank, 1);
        assert.equal(
          (
            await api(url, {
              actor: admin,
              method: 'PATCH',
              body: { decision: 'rejected', note: 'Again' },
            })
          ).status,
          409,
        );
        assert.equal(
          (
            await api(
              `/api/mentoring/applications/${application}/outcome-submissions`,
              { method: 'POST', form: pdf() },
            )
          ).status,
          409,
        );
        assert.equal(
          (
            await db.query(
              'SELECT outcome_verified_by FROM mentee_applications WHERE id=$1',
              [application],
            )
          ).rows[0].outcome_verified_by,
          admin,
        );
        r = await api(
          '/api/admin/mentoring/outcome-submissions?status=all&limit=1',
          { actor: admin },
        );
        assert.equal(r.body.total, 2);
        assert.equal(r.body.totalPages, 2);
      },
    );
    await t.test(
      'not-awarded evidence is counted only once and produces a real 50 percent success rate',
      async () => {
        let r = await api('/api/mentoring/applications', {
          actor: other,
          method: 'POST',
          body: {
            mentor_id: mentor,
            scholarship_id: sch[0],
            cv_file_url: 'https://example.test/cv.pdf',
            introduction: 'Another mentee',
          },
        });
        assert.equal(r.status, 201);
        const secondApp = r.body.data.id;
        for (const [action, actor] of [
          ['accept', mentor],
          ['start', mentor],
          ['complete', other],
        ]) {
          r = await api(`/api/mentoring/applications/${secondApp}/progress`, {
            actor,
            method: 'PATCH',
            body: { action },
          });
          assert.equal(r.status, 200);
        }
        const form = pdf();
        form.set('outcome', 'not_awarded');
        r = await api(
          `/api/mentoring/applications/${secondApp}/outcome-submissions`,
          { actor: other, method: 'POST', form },
        );
        assert.equal(r.status, 201);
        const evidenceId = r.body.data.id;
        assert.equal(
          (await api(rankUrl)).body.data[0].mentee_success_rate,
          100,
        );
        const reviews = await Promise.all(
          [1, 2].map(() =>
            api(
              `/api/admin/mentoring/outcome-submissions/${evidenceId}/review`,
              { actor: admin, method: 'PATCH', body: { decision: 'approved' } },
            ),
          ),
        );
        assert.deepEqual(reviews.map((r) => r.status).sort(), [200, 409]);
        r = await api(rankUrl);
        assert.equal(r.body.data[0].mentee_success_rate, 50);
      },
    );
  },
);
