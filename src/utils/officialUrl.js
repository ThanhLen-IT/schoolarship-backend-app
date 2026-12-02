// Deterministic URL normalization only. Never fetch an untrusted destination.
function invalidUrl() {
  return Object.assign(new Error('official_url phải là trang thông tin chính thức học bổng, không phải bài tổng hợp YBOX, link form đăng ký, mạng xã hội hoặc link chuyển hướng chưa xác định.'), { code: 'INVALID_OFFICIAL_URL' });
}

function httpUrl(raw) {
  let url;
  try { url = new URL(raw); } catch { throw invalidUrl(); }
  if (!['https:', 'http:'].includes(url.protocol) || url.username || url.password) throw invalidUrl();
  return url;
}

function normalizeOfficialUrl(value) {
  if (value === null || value === undefined || value === '') return null;
  if (typeof value !== 'string' || value.length > 20000) throw invalidUrl();
  if (!value.trim()) return null;
  let url = httpUrl(value.trim());
  const visited = new Set();
  for (let hop = 0; hop < 5; hop++) {
    if (visited.has(url.href)) throw invalidUrl();
    visited.add(url.href);
    const host = url.hostname.toLowerCase().replace(/^www\./, '');
    let target;
    if (['facebook.com', 'l.facebook.com', 'lm.facebook.com'].includes(host) && url.pathname === '/l.php') {
      target = url.searchParams.get('u');
    } else if (['google.com', 'google.com.vn'].includes(host) && url.pathname === '/url') {
      target = url.searchParams.get('url') || url.searchParams.get('q');
    } else break;
    if (!target) throw invalidUrl();
    url = httpUrl(target);
    if (hop === 4) throw invalidUrl();
  }
  const host = url.hostname.toLowerCase().replace(/^www\./, '');
  const blocked = ['ybox.vn', 'facebook.com', 'instagram.com', 'linkedin.com', 't.co', 'x.com', 'twitter.com',
    'forms.gle', 'forms.office.com', 'forms.microsoft.com', 'typeform.com', 'jotform.com', 'surveymonkey.com'];
  if (blocked.some(domain => host === domain || host.endsWith('.' + domain)) ||
      (host === 'docs.google.com' && /^\/forms(?:\/|$)/i.test(url.pathname))) throw invalidUrl();
  for (const key of [...url.searchParams.keys()]) {
    if (/^utm_/i.test(key) || ['fbclid', 'gclid', 'dclid', 'msclkid', '_ga', '_gl'].includes(key.toLowerCase())) {
      url.searchParams.delete(key);
    }
  }
  if (url.href.length > 2000) throw invalidUrl();
  if (!/^#!?\//.test(url.hash)) url.hash = '';
  url.searchParams.sort();
  return url.href;
}

function officialLinkCandidates(links) {
  const candidates = [];
  for (const raw of links) {
    try {
      const url = normalizeOfficialUrl(raw);
      if (url) candidates.push({ url, evidence_url: raw });
    } catch { /* Invalid/form/social URLs are not candidates. */ }
  }
  return candidates;
}

module.exports = { normalizeOfficialUrl, officialLinkCandidates };
