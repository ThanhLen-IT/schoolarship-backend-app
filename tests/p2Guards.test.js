const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path');
const express = require('express'),
  jwt = require('jsonwebtoken'),
  bcrypt = require('bcryptjs'),
  { PGlite } = require('@electric-sql/pglite');
const { rateLimitAuth } = require('../src/middlewares/authRateLimit');
test('auth limiter counts by IP, isolates clients and expires after 15 minutes', () => {
  let now = 0,
    passed = 0;
  const limit = rateLimitAuth('p2-window-fixture', 2, () => now);
  function request(ip) {
    const r = {
      headers: {},
      statusCode: 200,
      set(k, v) {
        this.headers[k] = v;
        return this;
      },
      status(n) {
        this.statusCode = n;
        return this;
      },
      json(body) {
        this.body = body;
        return this;
      },
    };
    limit({ ip }, r, () => passed++);
    return r;
  }
  request('A');
  request('A');
  const denied = request('A');
  assert.equal(denied.statusCode, 429);
  assert.equal(denied.headers['Retry-After'], '900');
  request('B');
  assert.equal(passed, 3);
  now = 15 * 60 * 1000;
  request('A');
  assert.equal(passed, 4);
});
test(
  'P2: publication cannot bypass an official URL, scoped mentor details and register throttling',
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
    let tail = Promise.resolve(),
      queries = 0;
    async function connect() {
      let release;
      const prior = tail;
      tail = new Promise((r) => (release = r));
      await prior;
      return {
        query: (s, p) => {
          queries++;
          return db.query(s, p);
        },
        release,
      };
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
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'p2-guard-fixture-only';
    const actors = [];
    for (const [name, role] of [
      ['Admin', 'admin'],
      ['Mentor', 'mentor'],
      ['Mentee1', 'user'],
      ['Mentee2', 'user'],
    ])
      actors.push(
        (
          await db.query(
            `INSERT INTO users(email,password_hash,full_name,username,role,is_mentor) VALUES($1,'hash',$2,$3,$4,$5) RETURNING id`,
            [
              name + '@p2.test',
              name,
              name.toLowerCase(),
              role,
              role === 'mentor',
            ],
          )
        ).rows[0].id,
      );
    const [admin, mentor, mentee1, mentee2] = actors;
    const app = express();
    app.use(express.json());
    app.use('/api/auth', require('../src/routes/authRoutes'));
    app.use(
      '/api/admin/scholarships',
      require('../src/routes/adminScholarshipRoutes'),
    );
    app.use('/api/admin/crawler', require('../src/routes/adminCrawlerRoutes'));
    app.use('/api/mentors', require('../src/routes/mentorRoutes'));
    app.use('/api/scholarships', require('../src/routes/scholarshipRoutes'));
    app.use(require('../src/middlewares/errorHandler').errorHandler);
    const server = app.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    t.after(async () => {
      server.closeAllConnections();
      await new Promise((r) => server.close(r));
      if (priorSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = priorSecret;
    });
    async function api(
      url,
      { method = 'GET', body, anonymous = false, headers = {} } = {},
    ) {
      const r = await fetch(base + url, {
        method,
        headers: {
          ...(!anonymous
            ? {
                Authorization:
                  'Bearer ' + jwt.sign({ id: admin }, process.env.JWT_SECRET),
              }
            : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
          ...headers,
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json(), headers: r.headers };
    }
    let first, second;
    await t.test(
      'missing official URL stays pending through both approval routes, even with URL supplied only in approval body',
      async () => {
        const missingCheck = await api(
          '/api/admin/scholarships/duplicates/check',
          { method: 'POST', body: { official_url: null } },
        );
        assert.equal(missingCheck.status, 422);
        for (const source of ['A', 'B']) {
          const r = await api('/api/admin/scholarships', {
            method: 'POST',
            body: {
              title: 'Same real program',
              organization: 'University',
              source_url: 'https://ybox.vn/hoc-bong/' + source,
              scholarship_cycle: '2027',
            },
          });
          assert.equal(r.status, 201, JSON.stringify(r.body));
          if (source === 'A') first = r.body.data.id;
          else second = r.body.data.id;
        }
        for (const id of [first, second])
          for (const [route, method] of [
            [`/api/admin/scholarships/${id}/approve`, 'PATCH'],
            [`/api/admin/crawler/scholarships/${id}/approve`, 'POST'],
          ]) {
            const r = await api(route, {
              method,
              body: { official_url: 'https://university.test/program' },
            });
            assert.equal(r.status, 422, JSON.stringify(r.body));
            assert.equal(r.body.code, 'SCHOLARSHIP_OFFICIAL_URL_REQUIRED');
          }
        assert.equal(
          (
            await db.query(
              "SELECT COUNT(*)::int AS n FROM scholarships WHERE status='published'",
            )
          ).rows[0].n,
          0,
        );
      },
    );
    await t.test(
      'real information URL allows publication; matching URL+cycle blocked, a different cycle permitted',
      async () => {
        let r = await api(`/api/admin/scholarships/${first}`, {
          method: 'PUT',
          body: {
            official_url: 'https://university.test/program?utm_source=ybox',
          },
        });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        r = await api(`/api/admin/scholarships/${first}/approve`, {
          method: 'PATCH',
        });
        assert.equal(r.status, 200, JSON.stringify(r.body));
        assert.equal(
          r.body.data.official_url,
          'https://university.test/program',
        );
        r = await api(`/api/admin/scholarships/${second}`, {
          method: 'PUT',
          body: {
            official_url: 'https://university.test/program?fbclid=duplicate',
          },
        });
        assert.equal(r.status, 409);
        assert.equal(r.body.code, 'SCHOLARSHIP_DUPLICATE');
        r = await api(`/api/admin/scholarships/${second}`, {
          method: 'PUT',
          body: {
            official_url: 'https://university.test/program',
            scholarship_cycle: '2028',
          },
        });
        assert.equal(r.status, 200);
        r = await api(`/api/admin/crawler/scholarships/${second}/approve`, {
          method: 'POST',
        });
        assert.equal(r.status, 200);
        r = await api(`/api/admin/scholarships/${first}`, {
          method: 'PUT',
          body: { official_url: null },
        });
        assert.equal(r.status, 422);
        assert.equal(
          (
            await db.query(
              'SELECT official_url FROM scholarships WHERE id=$1',
              [first],
            )
          ).rows[0].official_url,
          'https://university.test/program',
        );
      },
    );
    await t.test(
      'form, social and aggregation links cannot substitute for an official program announcement',
      async () => {
        const draft = (
          await api('/api/admin/scholarships', {
            method: 'POST',
            body: { title: 'Needs source', organization: 'School' },
          })
        ).body.data.id;
        for (const url of [
          'https://forms.gle/application',
          'https://facebook.com/scholarship',
          'https://ybox.vn/hoc-bong/article',
        ]) {
          const r = await api(`/api/admin/scholarships/${draft}`, {
            method: 'PUT',
            body: { official_url: url },
          });
          assert.equal(r.status, 400, JSON.stringify(r.body));
        }
        await db.query(
          "UPDATE scholarships SET official_url='https://forms.gle/legacy-form' WHERE id=$1",
          [draft],
        );
        assert.equal(
          (
            await api(`/api/admin/scholarships/${draft}/approve`, {
              method: 'PATCH',
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      'database blocks raw publication and URL clearing without changing historical rows during migration',
      async () => {
        await assert.rejects(
          db.query(
            "INSERT INTO scholarships(title,status) VALUES('No official URL','published')",
          ),
          { code: '23514', constraint: 'scholarship_official_url_required' },
        );
        const raw = (
          await db.query(
            "INSERT INTO scholarships(title) VALUES('Raw pending') RETURNING id",
          )
        ).rows[0].id;
        await assert.rejects(
          db.query("UPDATE scholarships SET status='published' WHERE id=$1", [
            raw,
          ]),
          { code: '23514', constraint: 'scholarship_official_url_required' },
        );
        await assert.rejects(
          db.query('UPDATE scholarships SET official_url=NULL WHERE id=$1', [
            first,
          ]),
          { code: '23514', constraint: 'scholarship_official_url_required' },
        );
        await db.exec(
          'DROP TRIGGER scholarship_publication_url_required ON scholarships',
        );
        const legacy = (
          await db.query(
            "INSERT INTO scholarships(title,status) VALUES('Historical program','published') RETURNING id",
          )
        ).rows[0].id;
        const migration = await fs.readFile(
          path.join(
            __dirname,
            '../migrations/20261203_publication_official_url.sql',
          ),
          'utf8',
        );
        await db.exec(migration);
        await db.exec(migration);
        const row = (
          await db.query(
            'SELECT status,official_url FROM scholarships WHERE id=$1',
            [legacy],
          )
        ).rows[0];
        assert.equal(row.status, 'published');
        assert.equal(row.official_url, null);
        await db.query(
          "UPDATE scholarships SET title='Historical title corrected' WHERE id=$1",
          [legacy],
        );
      },
    );
    await t.test(
      'one mentor has scholarship-specific fee, review count, average and username; unrelated scholarship denied',
      async () => {
        for (const [id, rate] of [
          [first, 100],
          [second, 200],
        ])
          await db.query(
            "INSERT INTO mentor_verifications(user_id,scholarship_id,evidence_file_url,hourly_rate,status) VALUES($1,$2,'fixture.pdf',$3,'approved')",
            [mentor, id, rate],
          );
        for (const [id, mentee, rating] of [
          [first, mentee1, 5],
          [first, mentee2, 3],
          [second, mentee1, 1],
        ]) {
          const application = (
            await db.query(
              "INSERT INTO mentee_applications(mentor_id,mentee_id,scholarship_id,cv_file_url,status) VALUES($1,$2,$3,'fixture.pdf','completed') RETURNING id",
              [mentor, mentee, id],
            )
          ).rows[0].id;
          await db.query(
            'INSERT INTO mentor_reviews(mentor_id,mentee_id,application_id,rating) VALUES($1,$2,$3,$4)',
            [mentor, mentee, application, rating],
          );
        }
        for (const [id, rate, count, avg] of [
          [first, 100, 2, 4],
          [second, 200, 1, 1],
        ]) {
          const r = await api(`/api/mentors/${mentor}?scholarship_id=${id}`);
          assert.equal(r.status, 200);
          assert.equal(Number(r.body.data.mentor.hourly_rate), rate);
          assert.equal(r.body.data.mentor.username, 'mentor');
          assert.equal(r.body.data.mentor.total_reviews, count);
          assert.equal(Number(r.body.data.mentor.avg_rating), avg);
          assert.equal(r.body.data.reviews.length, count);
          const list = await api(`/api/mentors?scholarship_id=${id}`);
          assert.equal(list.body.data.length, 1);
          assert.equal(list.body.data[0].total_reviews, count);
          assert.equal(Number(list.body.data[0].avg_rating), avg);
        }
        const other = (
          await db.query(
            "INSERT INTO scholarships(title,official_url,status) VALUES('Other','https://university.test/other','published') RETURNING id",
          )
        ).rows[0].id;
        assert.equal(
          (await api(`/api/mentors/${mentor}?scholarship_id=${other}`)).status,
          404,
        );
      },
    );
    await t.test(
      'register checks existing identity before bcrypt and limits ten attempts per IP before controller work',
      async () => {
        const originalHash = bcrypt.hash;
        let hashes = 0;
        bcrypt.hash = async (...args) => {
          hashes++;
          return originalHash(...args);
        };
        try {
          const body = {
            email: 'fresh@p2.test',
            username: '@fresh_handle',
            password: 'StrongFixturePassword123!',
            full_name: 'Fixture',
          };
          let r = await api('/api/auth/register', {
            anonymous: true,
            method: 'POST',
            body,
          });
          assert.equal(r.status, 201, JSON.stringify(r.body));
          assert.equal(hashes, 1);
          r = await api('/api/auth/register', {
            anonymous: true,
            method: 'POST',
            body: { ...body, email: 'different@p2.test' },
          });
          assert.equal(r.status, 409);
          assert.match(r.body.message, /Username/);
          assert.equal(hashes, 1);
          for (let n = 0; n < 8; n++) {
            r = await api('/api/auth/register', {
              anonymous: true,
              method: 'POST',
              body,
            });
            assert.equal(r.status, 409);
            assert.match(r.body.message, /Email/);
          }
          const countBefore = queries;
          for (const spoofed of ['198.51.100.1', '198.51.100.2']) {
            r = await api('/api/auth/register', {
              anonymous: true,
              method: 'POST',
              headers: { 'X-Forwarded-For': spoofed },
              body: {
                ...body,
                email: 'blocked' + spoofed + '@p2.test',
                username: 'new_' + spoofed.replaceAll('.', ''),
              },
            });
            assert.equal(r.status, 429);
            assert.ok(Number(r.headers.get('retry-after')) > 0);
            assert.ok(Number(r.headers.get('retry-after')) <= 900);
          }
          assert.equal(hashes, 1);
          assert.equal(queries, countBefore);
        } finally {
          bcrypt.hash = originalHash;
        }
      },
    );
  },
);
