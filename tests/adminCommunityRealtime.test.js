const test = require('node:test'),
  assert = require('node:assert/strict'),
  fs = require('node:fs/promises'),
  path = require('node:path');
const express = require('express'),
  http = require('node:http'),
  jwt = require('jsonwebtoken'),
  { PGlite } = require('@electric-sql/pglite');
const { io: clientIO } = require('socket.io-client');

test(
  'account moderation, private pending posts and durable realtime notifications',
  { timeout: 60000 },
  async (t) => {
    const db = new PGlite();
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
      const previous = tail;
      tail = new Promise((r) => (release = r));
      await previous;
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
    const dbKey = require.resolve('../src/config/db');
    require.cache[dbKey] = {
      id: dbKey,
      filename: dbKey,
      loaded: true,
      exports: pool,
    };
    const priorSecret = process.env.JWT_SECRET;
    process.env.JWT_SECRET = 'admin-community-realtime-test';
    const ids = [];
    for (const [name, role] of [
      ['admin', 'admin'],
      ['author', 'user'],
      ['mentioned', 'mentor'],
      ['subject', 'user'],
      ['other', 'user'],
    ])
      ids.push(
        (
          await db.query(
            'INSERT INTO users(email,password_hash,full_name,username,role) VALUES($1,$2,$3,$4,$5) RETURNING id',
            [name + '@fixture.invalid', 'unused', name, name + '123', role],
          )
        ).rows[0].id,
      );
    const [admin, author, mentioned, subject, other] = ids;
    const app = express();
    app.use(express.json());
    app.use('/api/admin', require('../src/routes/adminCommunityRoutes'));
    app.use('/api/posts', require('../src/routes/postRoutes'));
    app.use('/api', require('../src/routes/mobileRoutes'));
    app.use(require('../src/middlewares/errorHandler').errorHandler);
    const server = http.createServer(app),
      sockets = [],
      socketService = require('../src/services/socketService'),
      io = socketService.initSocket(server);
    server.listen(0, '127.0.0.1');
    await new Promise((r) => server.once('listening', r));
    const base = 'http://127.0.0.1:' + server.address().port;
    const token = (id, v = 0) =>
      jwt.sign({ id, v }, process.env.JWT_SECRET, { expiresIn: '1h' });
    async function api(
      url,
      { actor = admin, v = 0, method = 'GET', body } = {},
    ) {
      const r = await fetch(base + url, {
        method,
        headers: {
          ...(actor ? { Authorization: 'Bearer ' + token(actor, v) } : {}),
          ...(body ? { 'Content-Type': 'application/json' } : {}),
        },
        body: body ? JSON.stringify(body) : undefined,
      });
      return { status: r.status, body: await r.json() };
    }
    async function socket(id, v = 0) {
      const s = clientIO(base, {
        auth: { token: token(id, v) },
        transports: ['websocket'],
        reconnection: false,
      });
      sockets.push(s);
      await new Promise((r, j) => {
        s.once('connect', r);
        s.once('connect_error', j);
      });
      return s;
    }
    t.after(async () => {
      sockets.forEach((s) => s.disconnect());
      await new Promise((r) => io.close(r));
      await db.close();
      if (priorSecret === undefined) delete process.env.JWT_SECRET;
      else process.env.JWT_SECRET = priorSecret;
    });
    await t.test(
      'admin routes reject outsiders, filter and return only allowed account fields',
      async () => {
        assert.equal(
          (await api('/api/admin/users', { actor: null })).status,
          401,
        );
        assert.equal(
          (await api('/api/admin/users', { actor: author })).status,
          403,
        );
        const r = await api(
          '/api/admin/users?search=subject&status=active&role=user',
        );
        assert.equal(r.status, 200);
        assert.equal(r.body.total, 1);
        assert.equal(r.body.data[0].id, subject);
        assert.equal(
          (await api('/api/admin/users?search=%40subject123')).body.data[0].id,
          subject,
        );
        for (const field of [
          'password_hash',
          'reset_password_token',
          'token_version',
        ])
          assert.equal(r.body.data[0][field], undefined);
        assert.equal((await api('/api/admin/users?limit=0')).status, 400);
        assert.equal((await api('/api/admin/posts?status=bad')).status, 400);
      },
    );
    let post;
    await t.test(
      'new post stays private until approval; only its author can see pending status',
      async () => {
        let r = await api('/api/posts', {
          actor: author,
          method: 'POST',
          body: {
            title: 'Private @mentioned123',
            content: 'Hello @mentioned123 and @author123',
          },
        });
        assert.equal(r.status, 201);
        post = r.body.data.id;
        assert.equal(r.body.data.moderation_status, 'pending');
        assert.equal(
          (await api('/api/posts/' + post, { actor: null })).status,
          404,
        );
        assert.equal(
          (await api('/api/posts/' + post + '/comments', { actor: null }))
            .status,
          404,
        );
        assert.equal(
          (
            await api('/api/posts/' + post + '/like', {
              actor: other,
              method: 'POST',
            })
          ).status,
          404,
        );
        assert.equal(
          (await api('/api/posts/mine', { actor: author })).body.data[0].id,
          post,
        );
        assert.equal(
          (await api('/api/posts/mine', { actor: other })).body.total,
          0,
        );
        assert.equal(
          (await db.query('SELECT COUNT(*)::int n FROM notifications')).rows[0]
            .n,
          0,
        );
        assert.equal(
          (await api('/api/admin/posts?status=pending')).body.total,
          1,
        );
        assert.equal(
          (
            await api('/api/admin/posts/' + post + '/moderation', {
              actor: other,
              method: 'PATCH',
              body: {
                status: 'published',
                expected_status: 'pending',
                reason: 'ok',
              },
            })
          ).status,
          403,
        );
        assert.equal(
          (
            await api('/api/admin/posts/' + post + '/moderation', {
              method: 'PATCH',
              body: {
                status: 'published',
                expected_status: 'pending',
                reason: '',
              },
            })
          ).status,
          400,
        );
      },
    );
    await t.test(
      'failed notification write rolls back the approval and its audit',
      async () => {
        const original = pool.connect;
        pool.connect = async () => {
          const c = await original();
          return {
            release: c.release,
            query: (sql, params) => {
              if (sql.includes('INSERT INTO notifications'))
                throw new Error('Fixture notification failure');
              return c.query(sql, params);
            },
          };
        };
        let r;
        try {
          r = await api('/api/admin/posts/' + post + '/moderation', {
            method: 'PATCH',
            body: {
              status: 'published',
              expected_status: 'pending',
              reason: 'Review',
            },
          });
        } finally {
          pool.connect = original;
        }
        assert.equal(r.status, 500);
        assert.equal(
          (
            await db.query('SELECT moderation_status FROM posts WHERE id=$1', [
              post,
            ])
          ).rows[0].moderation_status,
          'pending',
        );
        assert.equal(
          (await db.query('SELECT COUNT(*)::int n FROM admin_moderation_audit'))
            .rows[0].n,
          0,
        );
      },
    );
    await t.test(
      'approval notifies mentions once; hide blocks all public reads/interactions; restore keeps history',
      async () => {
        const moderate = (status, expected_status) =>
          api('/api/admin/posts/' + post + '/moderation', {
            method: 'PATCH',
            body: {
              status,
              expected_status,
              reason: 'Reviewed source content',
            },
          });
        assert.equal((await moderate('published', 'pending')).status, 200);
        assert.equal((await moderate('published', 'pending')).status, 200);
        assert.equal(
          (
            await db.query(
              "SELECT COUNT(*)::int n FROM notifications WHERE type='post_mention'",
            )
          ).rows[0].n,
          1,
        );
        assert.equal(
          (await api('/api/posts/' + post, { actor: null })).status,
          200,
        );
        assert.equal((await moderate('hidden', 'published')).status, 200);
        for (const url of [
          '/api/posts/' + post,
          '/api/posts/' + post + '/comments',
        ])
          assert.equal((await api(url, { actor: null })).status, 404);
        assert.equal(
          (
            await api('/api/posts/' + post + '/comments', {
              actor: other,
              method: 'POST',
              body: { content: 'Bypass' },
            })
          ).status,
          404,
        );
        assert.equal(
          (await api('/api/posts/mine', { actor: author })).body.data[0]
            .moderation_status,
          'hidden',
        );
        assert.equal((await moderate('published', 'pending')).status, 409);
        assert.equal((await moderate('published', 'hidden')).status, 200);
        assert.equal(
          (
            await db.query(
              "SELECT COUNT(*)::int n FROM notifications WHERE type='post_mention'",
            )
          ).rows[0].n,
          1,
        );
        const audit = await api(
          '/api/admin/moderation/audit?target_type=post&target_id=' + post,
        );
        assert.equal(audit.body.total, 3);
        assert.equal(audit.body.data[0].admin_id, admin);
      },
    );
    await t.test(
      'locking revokes HTTP and live sockets; unlock cannot revive old JWT; admins/closed accounts protected',
      async () => {
        const peer = await socket(subject),
          invalid = new Promise((r) => peer.once('session_invalid', r));
        await db.query(
          "UPDATE users SET reset_password_token='old',reset_password_expires=NOW() WHERE id=$1",
          [subject],
        );
        const change = (target, active, expected) =>
          api('/api/admin/users/' + target + '/status', {
            method: 'PATCH',
            body: {
              is_active: active,
              expected_active: expected,
              reason: 'Review account activity',
            },
          });
        assert.equal((await change(admin, false, true)).status, 409);
        assert.equal((await change(subject, false, true)).status, 200);
        await invalid;
        assert.equal(
          (await api('/api/notifications', { actor: subject })).status,
          403,
        );
        assert.equal((await change(subject, false, true)).status, 200);
        assert.equal((await change(subject, true, false)).status, 200);
        assert.equal(
          (await api('/api/notifications', { actor: subject })).status,
          401,
        );
        assert.equal(
          (await api('/api/notifications', { actor: subject, v: 2 })).status,
          200,
        );
        assert.equal(
          (
            await db.query(
              'SELECT reset_password_token FROM users WHERE id=$1',
              [subject],
            )
          ).rows[0].reset_password_token,
          null,
        );
        await db.query(
          'UPDATE users SET closed_at=NOW(),is_active=FALSE WHERE id=$1',
          [other],
        );
        assert.equal((await change(other, true, false)).status, 409);
        const audit = await api(
          '/api/admin/moderation/audit?target_type=user&target_id=' + subject,
        );
        assert.equal(audit.body.total, 2);
      },
    );
    await t.test(
      'committed notification events retry delivery and push only to the valid owner',
      async () => {
        await db.query('DELETE FROM notification_events');
        const targetSocket = await socket(mentioned),
          outsider = await socket(author);
        let leaked = 0;
        outsider.on('new_notification', () => leaked++);
        const n = (
          await db.query(
            "INSERT INTO notifications(user_id,title,content,type,reference_id) VALUES($1,'Result','Open inbox','verification',1) RETURNING *",
            [mentioned],
          )
        ).rows[0];
        assert.equal(
          (await db.query('SELECT COUNT(*)::int n FROM notification_events'))
            .rows[0].n,
          1,
        );
        const {
          createNotificationDelivery,
        } = require('../src/services/notificationDeliveryService');
        let fail = true,
          errors = 0;
        const worker = createNotificationDelivery({
          db: pool,
          publish: async (n, c) => {
            if (fail) throw new Error('temporary');
            await socketService.publishNotification(n, c);
          },
          onError: () => errors++,
        });
        await worker.tick();
        assert.equal(errors, 1);
        assert.equal(
          (await db.query('SELECT COUNT(*)::int n FROM notification_events'))
            .rows[0].n,
          1,
        );
        const received = new Promise((r) =>
          targetSocket.once('new_notification', r),
        );
        fail = false;
        await worker.tick();
        const data = await received;
        assert.equal(data.id, n.id);
        assert.equal(data.user_id, undefined);
        assert.equal(leaked, 0);
        assert.equal(
          (await db.query('SELECT COUNT(*)::int n FROM notification_events'))
            .rows[0].n,
          0,
        );
        assert.equal(
          (await api('/api/notifications?unread=true', { actor: mentioned }))
            .body.data[0].id,
          n.id,
        );
        await db.exec('BEGIN');
        await db.query(
          "INSERT INTO notifications(user_id,title) VALUES($1,'Rollback')",
          [mentioned],
        );
        await db.exec('ROLLBACK');
        assert.equal(
          (await db.query('SELECT COUNT(*)::int n FROM notification_events'))
            .rows[0].n,
          0,
        );
      },
    );
    await t.test(
      'migration rerun preserves decisions, new default remains pending and inactive authors cannot publish',
      async () => {
        await db.exec(
          await fs.readFile(
            path.join(
              __dirname,
              '../migrations/20261203_admin_community_realtime.sql',
            ),
            'utf8',
          ),
        );
        assert.equal(
          (
            await db.query('SELECT moderation_status FROM posts WHERE id=$1', [
              post,
            ])
          ).rows[0].moderation_status,
          'published',
        );
        const pending = (
          await db.query(
            "INSERT INTO posts(author_id,title,content) VALUES($1,'Queued','Body') RETURNING *",
            [other],
          )
        ).rows[0];
        assert.equal(pending.moderation_status, 'pending');
        const r = await api('/api/admin/posts/' + pending.id + '/moderation', {
          method: 'PATCH',
          body: {
            status: 'published',
            expected_status: 'pending',
            reason: 'Review',
          },
        });
        assert.equal(r.status, 409);
      },
    );
  },
);

test('existing public posts survive first migration; new posts wait for review', async (t) => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(
    await fs.readFile(
      path.join(__dirname, 'fixtures/database-v1-schema.sql'),
      'utf8',
    ),
  );
  await db.exec('SET search_path TO public');
  await db.exec(
    await fs.readFile(
      path.join(__dirname, '../migrations/20261111_mobile_completion.sql'),
      'utf8',
    ),
  );
  const user = (
    await db.query(
      "INSERT INTO users(email,password_hash,full_name) VALUES('legacy@fixture.invalid','unused','Legacy') RETURNING id",
    )
  ).rows[0].id;
  const old = (
    await db.query(
      "INSERT INTO posts(author_id,title,content) VALUES($1,'Legacy public','Body') RETURNING id",
      [user],
    )
  ).rows[0].id;
  const sql = await fs.readFile(
    path.join(__dirname, '../migrations/20261203_admin_community_realtime.sql'),
    'utf8',
  );
  await db.exec(sql);
  assert.equal(
    (await db.query('SELECT moderation_status FROM posts WHERE id=$1', [old]))
      .rows[0].moderation_status,
    'published',
  );
  const fresh = (
    await db.query(
      "INSERT INTO posts(author_id,title,content) VALUES($1,'New submission','Body') RETURNING *",
      [user],
    )
  ).rows[0];
  assert.equal(fresh.moderation_status, 'pending');
  await db.exec(sql);
  assert.equal(
    (
      await db.query('SELECT moderation_status FROM posts WHERE id=$1', [
        fresh.id,
      ])
    ).rows[0].moderation_status,
    'pending',
  );
});
