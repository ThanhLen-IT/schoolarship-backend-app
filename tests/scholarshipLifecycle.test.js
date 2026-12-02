const test = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs/promises'),
  path = require('node:path'),
  express = require('express'),
  jwt = require('jsonwebtoken');
const { PGlite } = require('@electric-sql/pglite');
const {
  lifecycle,
  deadlineDate,
} = require('../src/utils/scholarshipLifecycle');
test('Vietnam calendar day includes the full deadline day; null deadlines are unknown', () => {
  const row = { status: 'published', deadline: '2026-12-03' };
  assert.equal(
    lifecycle(row, new Date('2026-12-03T16:59:59Z')).is_expired,
    false,
  );
  assert.equal(
    lifecycle(row, new Date('2026-12-03T17:00:00Z')).is_expired,
    true,
  );
  assert.equal(
    lifecycle({ ...row, deadline: null }).deadline_status,
    'unknown',
  );
  assert.equal(
    lifecycle({ ...row, deadline: null }).can_apply_for_mentoring,
    true,
  );
  const tz = process.env.TZ;
  process.env.TZ = 'Asia/Ho_Chi_Minh';
  try {
    assert.equal(deadlineDate(new Date(2026, 11, 3)), '2026-12-03');
  } finally {
    if (tz === undefined) delete process.env.TZ;
    else process.env.TZ = tz;
  }
});
test(
  'cleanup and expiry over authenticated HTTP and PostgreSQL',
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
      let release;
      const prev = tail;
      tail = new Promise((r) => (release = r));
      await prev;
      return { query: (q, p) => db.query(q, p), release };
    }
    const pool = {
      connect,
      query: async (q, p) => {
        const c = await connect();
        try {
          return await c.query(q, p);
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
    const prior = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'lifecycle-fixture-only';
    const actors = [];
    for (const [name, role] of [
      ['admin', 'admin'],
      ['admin2', 'admin'],
      ['mentee', 'user'],
      ['mentor', 'mentor'],
    ])
      actors.push(
        (
          await db.query(
            `INSERT INTO users(email,password_hash,full_name,role,is_mentor) VALUES($1,'hash',$2,$3,$4) RETURNING id`,
            [name + '@lifecycle.test', name, role, role === 'mentor'],
          )
        ).rows[0].id,
      );
    const [admin, admin2, mentee, mentor] = actors;
    async function scholarship({
      name = 'Fixture',
      status = 'pending',
      origin = 'crawler',
      source = 'YBOX',
      deadline = null,
    } = {}) {
      return (
        await db.query(
          `INSERT INTO scholarships(title,organization,source_name,source_url,ingestion_origin,status,study_levels,deadline,official_url)
    VALUES($1,'School',$2,$3,$4,$5,ARRAY['master'],$6,$7) RETURNING id`,
          [
            name,
            source,
            'https://ybox.vn/hoc-bong/' + Math.random(),
            origin,
            status,
            deadline,
            'https://school.test/program/' + Math.random(),
          ],
        )
      ).rows[0].id;
    }
    async function review(id, status = 'queued') {
      return db.query(
        `INSERT INTO scholarship_ai_reviews(scholarship_id,status,source_hash,source_snapshot,model) VALUES($1,$2,'fixture','{}','fixture')`,
        [id, status],
      );
    }
    const today = (
      await db.query(
        "SELECT (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date::text AS day",
      )
    ).rows[0].day;
    const day = (offset) =>
      new Date(new Date(today + 'T12:00:00Z').getTime() + offset * 86400000)
        .toISOString()
        .slice(0, 10);
    const expired = await scholarship({
        status: 'published',
        deadline: day(-1),
      }),
      due = await scholarship({ status: 'published', deadline: today }),
      future = await scholarship({ status: 'published', deadline: day(1) }),
      unknown = await scholarship({ status: 'published' });
    const pending = [];
    for (let i = 0; i < 25; i++)
      pending.push(await scholarship({ name: 'Candidate ' + i }));
    const uit = await scholarship({ source: 'UIT Forum' }),
      manual = await scholarship({ origin: 'manual' }),
      legacy = await scholarship({ origin: 'legacy' });
    const linked = await scholarship(),
      queued = await scholarship(),
      running = await scholarship();
    await db.query(
      "INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url,status) VALUES($1,$2,'fixture','pending')",
      [mentor, linked],
    );
    await review(queued);
    await review(running, 'running');
    const app = express();
    app.use(express.json());
    app.use(
      '/api/admin/scholarships',
      require('../src/routes/adminScholarshipRoutes'),
    );
    app.use('/api/scholarships', require('../src/routes/scholarshipRoutes'));
    app.use('/api/mentoring', require('../src/routes/mentoringRoutes'));
    app.use('/api/mentors', require('../src/routes/mentorRoutes'));
    app.use('/api/users', require('../src/routes/userRoutes'));
    app.use(require('../src/middlewares/errorHandler').errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      if (prior === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = prior;
    });
    async function api(url, { actor = admin, method = 'GET', body } = {}) {
      const r = await fetch(base + url, {
        method,
        headers: {
          Authorization:
            'Bearer ' + jwt.sign({ id: actor }, process.env.JWT_SECRET),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json() };
    }
    const preview = (source = 'YBOX') =>
      api('/api/admin/scholarships/cleanup/preview', {
        method: 'POST',
        body: { source_name: source },
      });
    const execute = (data, actor = admin) =>
      api('/api/admin/scholarships/cleanup/execute', {
        actor,
        method: 'POST',
        body: {
          preview_id: data.preview_id,
          confirm_count: data.eligible_count,
        },
      });
    let plan, newPending;
    await t.test(
      'default browsing hides expired; filters, saved records and detail preserve history',
      async () => {
        let r = await api('/api/scholarships?limit=100');
        assert.equal(r.status, 200);
        assert.deepEqual(
          new Set(r.body.data.map((s) => s.id)),
          new Set([due, future, unknown]),
        );
        r = await api('/api/scholarships?availability=expired');
        assert.equal(r.body.total, 1);
        assert.equal(r.body.data[0].id, expired);
        assert.equal(r.body.data[0].is_expired, true);
        r = await api('/api/scholarships?availability=open');
        assert.equal(r.body.total, 2);
        r = await api('/api/scholarships?availability=unknown');
        assert.equal(r.body.total, 1);
        assert.equal(r.body.data[0].deadline_status, 'unknown');
        r = await api('/api/scholarships?availability=all');
        assert.equal(r.body.total, 4);
        assert.equal(
          (await api('/api/scholarships?availability=bogus')).status,
          400,
        );
        r = await api(`/api/scholarships/${expired}`);
        assert.equal(r.status, 200);
        assert.equal(r.body.data.can_apply_for_mentoring, false);
        assert.equal(r.body.data.deadline, day(-1));
        assert.equal(
          (
            await api(`/api/users/saved/${expired}`, {
              actor: mentee,
              method: 'POST',
            })
          ).status,
          200,
        );
        r = await api('/api/users/saved', { actor: mentee });
        assert.equal(r.body.data[0].id, expired);
        assert.equal(r.body.data[0].is_expired, true);
        assert.equal(
          (
            await db.query('SELECT status FROM scholarships WHERE id=$1', [
              expired,
            ])
          ).rows[0].status,
          'published',
        );
      },
    );
    await t.test(
      'preview counts all pages, protects manual and legacy records, references and AI queue',
      async () => {
        assert.equal(
          (
            await api('/api/admin/scholarships/cleanup/preview', {
              actor: mentee,
              method: 'POST',
              body: {},
            })
          ).status,
          403,
        );
        let r = await preview();
        assert.equal(r.status, 200, JSON.stringify(r.body));
        plan = r.body.data;
        assert.equal(plan.total, 28);
        assert.equal(plan.eligible_count, 26);
        assert.equal(plan.related_count, 1);
        assert.equal(plan.active_ai_count, 1);
        assert.equal(plan.legacy_pending_count, 1);
        assert.equal((await execute(plan, admin2)).status, 404);
        r = await api('/api/admin/scholarships/cleanup/execute', {
          method: 'POST',
          body: { preview_id: plan.preview_id, confirm_count: 99 },
        });
        assert.equal(r.status, 409);
      },
    );
    await t.test(
      'execution rechecks approvals, source changes and new relations; never sweeps new crawl rows',
      async () => {
        let r = await api(`/api/admin/scholarships/${pending[0]}/approve`, {
          method: 'PATCH',
        });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        await db.query(
          "UPDATE scholarships SET source_name='UIT Forum' WHERE id=$1",
          [pending[1]],
        );
        await db.query(
          "INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url,status) VALUES($1,$2,'fixture','pending')",
          [mentor, pending[2]],
        );
        newPending = await scholarship({ name: 'Arrived after preview' });
        r = await execute(plan);
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(r.body.data.deleted_count, 23);
        assert.equal(r.body.data.skipped_count, 3);
        const again = await execute(plan);
        assert.deepEqual(again.body.data, r.body.data);
        assert.equal(
          (
            await db.query(
              'SELECT id FROM scholarship_ai_reviews WHERE scholarship_id=$1',
              [queued],
            )
          ).rows.length,
          0,
        );
        assert.equal(
          (await db.query('SELECT id FROM scholarships WHERE id=$1', [queued]))
            .rows.length,
          0,
        );
        for (const id of [
          pending[0],
          pending[1],
          pending[2],
          uit,
          manual,
          legacy,
          linked,
          running,
          newPending,
          expired,
        ])
          assert.equal(
            (await db.query('SELECT id FROM scholarships WHERE id=$1', [id]))
              .rows.length,
            1,
            'Preserved ' + id,
          );
        assert.equal(
          (
            await db.query(
              'SELECT scholarship_id FROM mentor_verifications WHERE scholarship_id=$1',
              [pending[2]],
            )
          ).rows[0].scholarship_id,
          pending[2],
        );
      },
    );
    await t.test(
      'new active AI jobs are skipped, preview expiration enforced, all sources can be selected',
      async () => {
        let r = await preview();
        const fresh = r.body.data;
        assert.equal(fresh.eligible_count, 1);
        await review(newPending, 'running');
        r = await execute(fresh);
        assert.equal(r.body.data.deleted_count, 0);
        assert.equal(r.body.data.skipped_count, 1);
        r = await preview('UIT Forum');
        const stale = r.body.data;
        await db.query(
          "UPDATE scholarship_cleanup_previews SET expires_at=NOW()-INTERVAL '1 second' WHERE id=$1",
          [stale.preview_id],
        );
        assert.equal((await execute(stale)).status, 409);
        r = await preview(null);
        assert.equal(r.body.data.eligible_count, 2);
        assert.equal((await execute(r.body.data)).body.data.deleted_count, 2);
        assert.equal(
          (
            await api('/api/admin/scholarships/cleanup/execute', {
              method: 'POST',
              body: {
                preview_id: '------------------------------------',
                confirm_count: 0,
              },
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      'approved/archived or linked scholarships cannot be permanently deleted',
      async () => {
        for (const id of [expired, pending[0], linked, running])
          assert.equal(
            (await api(`/api/admin/scholarships/${id}`, { method: 'DELETE' }))
              .status,
            409,
          );
        assert.equal(
          (await api(`/api/admin/scholarships/${manual}`, { method: 'DELETE' }))
            .status,
          200,
        );
        assert.equal(
          (await api('/api/admin/scholarships/999999', { method: 'DELETE' }))
            .status,
          404,
        );
        let r = await api('/api/admin/scholarships?availability=expired');
        assert.equal(r.status, 200);
        assert.equal(r.body.data[0].deadline_status, 'expired');
        r = await api(`/api/admin/scholarships/${expired}`);
        assert.equal(r.body.data.deadline, day(-1));
        assert.equal(r.body.data.deadline_status, 'expired');
      },
    );
    await t.test(
      'new mentoring is blocked after deadline; existing mentoring still progresses',
      async () => {
        for (const id of [expired, due])
          await db.query(
            "INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url,status) VALUES($1,$2,'fixture','approved')",
            [mentor, id],
          );
        const submit = (id) =>
          api('/api/mentoring/applications', {
            actor: mentee,
            method: 'POST',
            body: {
              mentor_id: mentor,
              scholarship_id: id,
              cv_file_url: 'https://example.test/cv.pdf',
            },
          });
        let r = await submit(expired);
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'SCHOLARSHIP_EXPIRED');
        r = await api(`/api/mentors/${mentor}?scholarship_id=${expired}`);
        assert.equal(r.status, 200);
        assert.equal(r.body.data.mentor.can_apply_for_mentoring, false);
        r = await submit(due);
        assert.equal(r.status, 201, JSON.stringify(r.body));
        const application = r.body.data.id;
        await db.query('UPDATE scholarships SET deadline=$2 WHERE id=$1', [
          due,
          day(-1),
        ]);
        for (const [action, actor] of [
          ['accept', mentor],
          ['start', mentor],
          ['complete', mentee],
        ]) {
          r = await api(`/api/mentoring/applications/${application}/progress`, {
            actor,
            method: 'PATCH',
            body: { action },
          });
          assert.equal(r.status, 200, JSON.stringify(r.body));
        }
        r = await api('/api/mentoring/applications/mine', { actor: mentee });
        assert.equal(r.body.data[0].status, 'completed');
        assert.equal(r.body.data[0].scholarship_id, due);
      },
    );
  },
);
