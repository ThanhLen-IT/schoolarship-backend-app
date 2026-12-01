const axios = require('axios');
const cheerio = require('cheerio');

const ORIGIN = 'https://forum.uit.edu.vn';
const CATEGORY_ID = 31;
const CATEGORY_PATH = '/c/ho-tro-doi-song/hoc-bong-giai-thuong-giao-luu/31';
const delay = ms => new Promise(resolve => setTimeout(resolve, ms));
const plain = value => String(value || '').normalize('NFC').replace(/\s+/g, ' ').trim();

// A recruitment tag is not decisive: genuine scholarships may include internships.
function isScholarshipCandidate(title) {
  const text = plain(title).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/đ/g, 'd');
  if (!/hoc bong|scholarship|fellowship/.test(text)) return false;
  return !/(?:danh muc cac hoc bong|danh sach|ket qua|noi giai dap|noi trao doi|hoi dap|\[hoi\]|^about\b|vay von|vay uu dai)/.test(text);
}

function listingUrl(value) {
  const url = new URL(value, ORIGIN);
  if (url.origin !== ORIGIN || url.username || url.password ||
      ![CATEGORY_PATH, CATEGORY_PATH + '.json'].includes(url.pathname)) {
    throw new Error('Đường dẫn phân trang UIT Forum không hợp lệ.');
  }
  url.pathname = CATEGORY_PATH + '.json';
  url.hash = '';
  return url.href;
}

async function fetchPublicJson(url) {
  const response = await axios.get(url, {
    timeout: 30000, maxRedirects: 0, maxContentLength: 5_000_000,
    headers: { Accept: 'application/json' },
  });
  if (!response.data || typeof response.data !== 'object' || Array.isArray(response.data)) {
    throw new Error('UIT Forum không trả dữ liệu JSON công khai.');
  }
  return response.data;
}

function parseTopic(data, id) {
  if (data.id !== id || data.category_id !== CATEGORY_ID ||
      data.visible === false || data.archetype === 'private_message') {
    throw new Error('Chủ đề UIT không thuộc chuyên mục công khai được cấu hình.');
  }
  const post = data.post_stream?.posts?.find(item => item.post_number === 1);
  if (!post || post.hidden || post.deleted_at || typeof post.cooked !== 'string') {
    throw new Error('Không đọc được bài mở đầu công khai của chủ đề UIT.');
  }
  const $ = cheerio.load(post.cooked);
  $('script, style, iframe, aside, .quote, .onebox').remove();
  const text = plain($.root().text());
  if (text.length < 30) throw new Error('Nội dung bài UIT trống hoặc quá ngắn.');
  if (!isScholarshipCandidate(data.title) || !/học bổng|scholarship|fellowship/i.test(text)) return null;
  return {
    title: plain(data.title).slice(0, 255),
    // The topic ID is stable when its slug/title changes.
    detailUrl: `${ORIGIN}/t/${id}`,
    html: post.cooked,
    deadline: null,
  };
}

async function collectUitScholarships(config, { fetchJson = fetchPublicJson, pause = delay } = {}) {
  if (config.baseUrl !== ORIGIN) throw new Error('Nguồn UIT Forum không hợp lệ.');
  const maxItems = config.maxItems ?? 100;
  const maxPages = config.maxPages ?? 8;
  if (!Number.isInteger(maxItems) || maxItems < 1 || maxItems > 500 ||
      !Number.isInteger(maxPages) || maxPages < 1 || maxPages > 30) {
    throw new Error('Giới hạn crawl UIT Forum không hợp lệ.');
  }
  const items = [];
  const visitedPages = new Set();
  const visitedTopics = new Set();
  let next = listingUrl(config.sourceUrl);
  let found = 0, failed = 0, skipped = 0;
  for (let page = 0; next && page < maxPages && items.length < maxItems; page++) {
    if (visitedPages.has(next)) break;
    visitedPages.add(next);
    let listing;
    try {
      listing = await fetchJson(next);
      if (!Array.isArray(listing.topic_list?.topics)) throw new Error('Danh sách chủ đề UIT không hợp lệ.');
    } catch (error) {
      if (page === 0) throw error;
      failed++;
      break;
    }
    for (const topic of listing.topic_list.topics) {
      if (items.length >= maxItems) break;
      if (!Number.isSafeInteger(topic.id) || topic.id <= 0 || visitedTopics.has(topic.id)) continue;
      visitedTopics.add(topic.id);
      if (topic.category_id !== CATEGORY_ID || topic.visible === false || topic.archived ||
          topic.archetype === 'private_message' || !isScholarshipCandidate(topic.title)) {
        skipped++;
        continue;
      }
      found++;
      await pause(config.requestDelayMs ?? 1000);
      try {
        const item = parseTopic(await fetchJson(`${ORIGIN}/t/${topic.id}.json`), topic.id);
        if (item) items.push(item); else skipped++;
      } catch {
        failed++;
      }
    }
    if (!listing.topic_list.more_topics_url) break;
    try { next = listingUrl(listing.topic_list.more_topics_url); }
    catch { failed++; break; }
    if (items.length < maxItems && page + 1 < maxPages) await pause(config.requestDelayMs ?? 1000);
  }
  return { items, found, failed, skipped };
}

module.exports = { collectUitScholarships, isScholarshipCandidate, listingUrl, parseTopic };
