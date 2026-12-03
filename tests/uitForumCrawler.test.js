const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs/promises');
const path = require('node:path');
const { PGlite } = require('@electric-sql/pglite');
const { collectUitScholarships, isScholarshipCandidate, listingUrl, parseTopic } = require('../src/services/uitForumCrawler');
const config = require('../src/config/crawlerConfig').find(item => item.key === 'uit-forum');
const base = 'https://forum.uit.edu.vn';
const topic = (id, title = 'Học bổng GEMS-University') => ({ id, title, category_id: 31 });
const detail = (id, changes = {}) => ({
  ...topic(id), post_stream: { posts: [
    { post_number: 2, cooked: '<p>PRIVATE REPLY CONTENT</p>' },
    { post_number: 1, cooked: '<p>Thông báo học bổng dành cho sinh viên, xem điều kiện và nộp hồ sơ.</p><a href="/uploads/form.pdf">Hồ sơ</a><script>unsafe()</script>' },
  ] }, ...changes,
});
const noPause = async () => {};

test('UIT keeps genuine scholarships with recruitment tags and skips results, Q&A, loans and ordinary recruitment', () => {
  assert.equal(isScholarshipCandidate('Marvell Vietnam Excellence Scholarship 2027'), true);
  assert.equal(isScholarshipCandidate('Tuyển sinh học bổng SaigonChildren dành cho nữ sinh viên'), true);
  assert.equal(isScholarshipCandidate('Chương trình học bổng sau đại học năm 2026'), true);
  for (const title of ['Tuyển dụng lập trình viên', 'Sinh viên được vay ưu đãi',
    'Danh sách sinh viên nhận học bổng UIT Global', '[Thông báo] Kết quả học bổng',
    'Nơi giải đáp thắc mắc về Học bổng', 'Nơi trao đổi về Học bổng',
    'Danh mục các học bổng', 'About the Học bổng category', 'Buổi giao lưu văn hóa']) {
    assert.equal(isScholarshipCandidate(title), false, title);
  }
});

test('UIT accepts only the configured category pagination URLs', () => {
  assert.match(listingUrl(config.sourceUrl), /31\.json$/);
  assert.match(listingUrl('/c/ho-tro-doi-song/hoc-bong-giai-thuong-giao-luu/31?page=1'), /31\.json\?page=1$/);
  for (const value of ['https://evil.test/list', '//evil.test/list', '/t/1.json',
    'https://forum.uit.edu.vn.evil.test/c/31', 'https://user:pass@forum.uit.edu.vn/c/31']) {
    assert.throws(() => listingUrl(value), /không hợp lệ/);
  }
});

test('UIT imports only the first public post and does not infer levels, deadlines or destination', () => {
  const item = parseTopic(detail(1), 1);
  assert.equal(item.detailUrl, base + '/t/1');
  assert.doesNotMatch(item.html, /PRIVATE REPLY/);
  assert.equal(item.deadline, null);
  assert.deepEqual(config.defaults, { study_levels: ['unknown'] });
  for (const data of [detail(2), detail(1, { category_id: 99 }), detail(1, { visible: false }),
    detail(1, { archetype: 'private_message' }), detail(1, { post_stream: { posts: [{ post_number: 2, cooked: 'Reply' }] } }),
    detail(1, { post_stream: { posts: [{ post_number: 1, hidden: true, cooked: '<p>Học bổng</p>' }] } })]) {
    assert.throws(() => parseTopic(data, 1));
  }
});

test('UIT follows pagination, deduplicates topic IDs, ignores tags and retains partial detail failures', async () => {
  const calls = [];
  const result = await collectUitScholarships({ ...config, maxPages: 2 }, {
    pause: noPause,
    async fetchJson(url) {
      calls.push(url);
      if (url.includes('page=1')) return { topic_list: { topics: [topic(1), topic(3), topic(4)] } };
      if (url.includes('/c/')) return { topic_list: {
        topics: [topic(1), topic(2, 'Danh sách sinh viên nhận học bổng'),
          { ...topic(5), visible: false }, { ...topic(6), archived: true }, { ...topic(7), category_id: 99 }],
        more_topics_url: '/c/ho-tro-doi-song/hoc-bong-giai-thuong-giao-luu/31?page=1',
      } };
      if (url.endsWith('/3.json')) throw new Error('403');
      return detail(Number(url.match(/\/(\d+)\.json$/)[1]), url.endsWith('/4.json') ? {
        title: 'Marvell Vietnam Excellence Scholarship 2027', tags: ['tuyển-dụng', 'internship'],
      } : {});
    },
  });
  assert.deepEqual(result.items.map(item => item.detailUrl), [base + '/t/1', base + '/t/4']);
  assert.equal(result.failed, 1);
  assert.equal(result.found, 3);
  assert.equal(result.skipped, 4);
  assert.equal(calls.filter(url => url === base + '/t/1.json').length, 1);
});

test('UIT bounds items/pages, stops repeated pagination and rejects unsafe next URLs without fetching them', async () => {
  for (const maxItems of [1, 100]) {
    const calls = [];
    const result = await collectUitScholarships({ ...config, maxItems, maxPages: 2 }, {
      pause: noPause, async fetchJson(url) {
        calls.push(url);
        if (url.includes('/t/')) return detail(1);
        return { topic_list: { topics: [topic(1)], more_topics_url: config.sourceUrl } };
      },
    });
    assert.equal(result.items.length, 1);
    assert.equal(calls.length, 2);
  }
  const result = await collectUitScholarships(config, {
    pause: noPause, async fetchJson(url) {
      assert.ok(url.startsWith(base + '/'));
      return { topic_list: { topics: [], more_topics_url: 'https://evil.test/list' } };
    },
  });
  assert.equal(result.failed, 1);
  await assert.rejects(collectUitScholarships(config, {
    pause: noPause, fetchJson: async () => ({ error: 'login_required' }),
  }), /không hợp lệ/);
});

test('UIT shares PostgreSQL persistence: pending, original/safe HTML, idempotency and partial-error logs', { timeout: 60000 }, async t => {
  const db = new PGlite();
  t.after(() => db.close());
  await db.exec(await fs.readFile(path.join(__dirname, 'fixtures/database-v1-schema.sql'), 'utf8'));
  await db.exec(await fs.readFile(path.join(__dirname, '../migrations/20261111_crawler_status_width.sql'), 'utf8'));
  await db.exec(await fs.readFile(path.join(__dirname, '../migrations/20261203_scholarship_cleanup.sql'), 'utf8'));
  await db.exec('SET search_path TO public');
  const keys = ['../src/config/db', '../src/services/uitForumCrawler', '../src/services/crawlerService'].map(require.resolve);
  const previous = keys.map(key => require.cache[key]);
  t.after(() => keys.forEach((key, i) => {
    if (previous[i]) require.cache[key] = previous[i]; else delete require.cache[key];
  }));
  const pool = { async query(sql, params) {
    const result = await db.query(sql, params);
    return { ...result, rowCount: result.rows.length };
  } };
  require.cache[keys[0]] = { id: keys[0], filename: keys[0], loaded: true, exports: pool };
  require.cache[keys[1]] = { id: keys[1], filename: keys[1], loaded: true, exports: {
    collectUitScholarships: async () => ({ items: [parseTopic(detail(1), 1)], found: 2, failed: 1, skipped: 3 }),
  } };
  delete require.cache[keys[2]];
  const { crawlScholarships } = require('../src/services/crawlerService');
  assert.equal((await crawlScholarships(config)).saved, 1);
  assert.equal((await crawlScholarships(config)).saved, 0);
  const rows = (await db.query('SELECT * FROM scholarships')).rows;
  assert.equal(rows.length, 1);
  assert.equal(rows[0].status, 'pending');
  assert.equal(rows[0].source_name, 'UIT Forum');
  assert.equal(rows[0].ingestion_origin, 'crawler');
  assert.deepEqual(rows[0].study_levels, ['unknown']);
  assert.equal(rows[0].country, null);
  assert.match(rows[0].original_content_html, /<script/);
  assert.doesNotMatch(rows[0].content_html, /<script|unsafe|PRIVATE REPLY/);
  assert.match(rows[0].content_html, /https:\/\/forum.uit.edu.vn\/uploads\/form.pdf/);
  const logs = (await db.query('SELECT status, failed_count, skipped_count FROM scholarship_crawl_logs ORDER BY id')).rows;
  assert.equal(logs.length, 2);
  assert.ok(logs.every(log => log.status === 'completed_with_errors' && log.failed_count === 1));
  assert.deepEqual(logs.map(log => log.skipped_count), [3,4]);
});
