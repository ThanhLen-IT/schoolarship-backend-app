const test = require('node:test');
const assert = require('node:assert/strict');
const vm = require('node:vm');
const cheerio = require('cheerio');
const { collectYboxItems, parseList } = require('../src/services/yboxListCrawler');
const configs = require('../src/config/crawlerConfig');

const config = {
  ...configs.find(source => source.key === 'ybox-all'),
  pagination: {
    ...configs.find(source => source.key === 'ybox-all').pagination,
    requestDelayMs: 0, waitTimeoutMs: 1,
  },
};
const post = (id, { community = '@Học Bổng', href = `/hoc-bong/${id}` } = {}) =>
  `<div class="post--article"><a class="community">${community}</a>` +
  `<h2 class="post-title"><a href="${href}">Scholarship ${id}</a></h2>` +
  '<div class="due-date"><span>15/01/2027</span></div></div>';
const listing = (html, total = null, trigger = true) =>
  `<div class="col-md-9"><h6 class="panel-title"><a class="text-primary">${total ?? ''}</a></h6>` +
  html + (trigger ? '<div id="tmp-check"></div>' : '') + '</div>' +
  `<aside>${post('sidebar')}</aside>`;

function fakePage(snapshots, { failWait } = {}) {
  let current = 0, scrolls = 0, waits = 0, disposed = 0;
  function document() {
    const $ = cheerio.load(snapshots[current]);
    const wrap = el => ({
      getAttribute: name => $(el).attr(name),
      matches: selector => $(el).is(selector),
      querySelector: selector => { const child = $(el).find(selector)[0]; return child ? wrap(child) : null; },
      scrollIntoView: () => { scrolls++; },
    });
    return {
      querySelector: selector => { const el = $(selector)[0]; return el ? wrap(el) : null; },
      querySelectorAll: selector => $(selector).toArray().map(wrap),
    };
  }
  const run = (fn, arg) => vm.runInNewContext(`(${fn.toString()})(arg)`, {
    document: document(), window: { dispatchEvent() {} }, Event, URL, arg,
  });
  return {
    content: async () => snapshots[current],
    url: () => config.sourceUrl,
    evaluate: async (fn, arg) => run(fn, arg),
    async waitForFunction(fn, options, arg) {
      waits++;
      assert.equal(options.timeout, config.pagination.waitTimeoutMs);
      if (failWait) throw failWait;
      if (current < snapshots.length - 1) current++;
      if (!run(fn, arg)) { const error = new Error('fixture timeout'); error.name = 'TimeoutError'; throw error; }
      return { async dispose() { disposed++; } };
    },
    stats: () => ({ scrolls, waits, disposed }),
  };
}

test('YBOX sources support larger crawls and a global source without guessing a level or continent', () => {
  assert.equal(config.maxItems, 200);
  assert.deepEqual(config.defaults, { study_levels: ['unknown'] });
  assert.match(config.sourceUrl, /\/hoc-bong-du-hoc-tk-c2$/);
  const ybox = configs.filter(source => source.sourceName === 'YBOX');
  assert.equal(ybox.length, 5);
  assert.ok(ybox.every(source => source.maxItems >= 100 && source.pagination.maxBatches === 40));
  assert.ok(ybox.indexOf(configs.find(source => source.key === 'ybox-all')) <
    ybox.indexOf(configs.find(source => source.key === 'ybox-bachelor')));
});

test('listing parser scopes results, excludes recruitment and unsafe links, and deduplicates fragment URLs later', () => {
  const parsed = parseList(listing(post('good') + post('job', { community: '@Tuyển dụng' }) +
    post('mislabeled', { href: '/tuyen-dung/recruitment' }) +
    post('evil', { href: 'https://evil.test/hoc-bong/a' }) +
    post('js', { href: 'javascript:alert(1)' }) + post('hash', { href: '#comments' }), 6), config);
  assert.deepEqual(parsed.rows.map(row => row.title), ['Scholarship good']);
  assert.equal(parsed.rows[0].deadline, '2027-01-15');
  assert.equal(parsed.total, 6);
  assert.equal(parsed.totalNodes, 6);
  assert.equal(parsed.rawUrls.length, 3);
});

test('infinite scrolling gathers over ten unique scholarships across batches and stops at the exact quota', async () => {
  const first = Array.from({ length: 10 }, (_, i) => post(i)).join('');
  const second = first + post(0, { href: '/hoc-bong/0#comments' }) +
    Array.from({ length: 10 }, (_, i) => post(i + 10)).join('');
  const page = fakePage([listing(first, 30), listing(second, 30)]);
  const result = await collectYboxItems(page, { ...config, maxItems: 17 });
  assert.equal(result.items.length, 17);
  assert.equal(new Set(result.items.map(row => row.detailUrl)).size, 17);
  assert.equal(result.items.at(-1).title, 'Scholarship 16');
  assert.equal(result.stopReason, 'limit');
  assert.equal(result.warning, null);
  assert.deepEqual(page.stats(), { scrolls: 1, waits: 1, disposed: 1 });
});

test('filtered-only batches do not stop scrolling; advertised total stops an exhausted list', async () => {
  const page = fakePage([
    listing(post('job', { community: '@Tuyển dụng' }), 3),
    listing(post('job', { community: '@Tuyển dụng' }) + post('real') + post('another'), 3),
  ]);
  const result = await collectYboxItems(page, config);
  assert.equal(result.items.length, 2);
  assert.equal(result.stopReason, 'exhausted');
  assert.equal(result.warning, null);
  assert.equal(page.stats().waits, 1);
  const empty = await collectYboxItems(fakePage([listing('', 0)]), config);
  assert.equal(empty.items.length, 0);
  assert.equal(empty.stopReason, 'exhausted');
});

test('repeated pages and unrelated sidebar changes cannot keep the crawler scrolling forever', async () => {
  const page = fakePage([listing(post('one'), 100), listing(post('one'), 100).replace('sidebar', 'new-sidebar')]);
  const result = await collectYboxItems(page, config);
  assert.equal(result.items.length, 1);
  assert.equal(result.stopReason, 'stalled');
  assert.match(result.warning, /chưa xác nhận hết danh sách/);
  assert.equal(page.stats().waits, 2);
});

test('missing controls, batch limits and browser errors retain partial items with an explicit warning', async () => {
  const missing = await collectYboxItems(fakePage([listing(post('one'), 100, false)]), config);
  assert.equal(missing.stopReason, 'error');
  assert.match(missing.warning, /Không tìm thấy điểm tải thêm/);
  assert.equal(missing.items.length, 1);
  const limited = await collectYboxItems(fakePage([listing(post('one'))]), {
    ...config, pagination: { ...config.pagination, maxBatches: 1 },
  });
  assert.equal(limited.stopReason, 'batch_limit');
  assert.match(limited.warning, /giới hạn 1/);
  const broken = await collectYboxItems(fakePage([listing(post('one'), 100)], {
    failWait: new Error('Target closed'),
  }), config);
  assert.equal(broken.stopReason, 'error');
  assert.match(broken.warning, /Target closed/);
  assert.equal(broken.items.length, 1);
});

test('invalid unbounded limits are rejected before reading pages', async () => {
  for (const maxItems of [0, -1, Infinity, '200']) {
    await assert.rejects(collectYboxItems({}, { ...config, maxItems }), /số nguyên dương/);
  }
});
