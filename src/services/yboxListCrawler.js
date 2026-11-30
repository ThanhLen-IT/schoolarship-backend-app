const cheerio = require("cheerio");
const delay = (ms) => new Promise(resolve => setTimeout(resolve, ms));

function toAbsoluteUrl(href, base) {
  if (typeof href !== "string" || !href.trim() || href.startsWith("#")) {
    return null;
  }
  try {
    const target = new URL(href, base);
    const source = new URL(base);
    // Only crawl public HTTP(S) links on the same source host.
    // Untrusted listing links must never send Puppeteer into an arbitrary origin.
    const normalizedHost = (host) => host.replace(/^www\./i, "").toLowerCase();
    if (!["https:", "http:"].includes(target.protocol) ||
        normalizedHost(target.hostname) !== normalizedHost(source.hostname)) {
      return null;
    }
    target.hash = "";
    return target.href;
  } catch {
    return null;
  }
}

const clean = (text) => text.replace(/\s+/g, " ").trim();

function parseList(html, config, currentUrl) {
  const $ = cheerio.load(html);
  const { item, title, link, deadline } = config.selectors;
  const base = currentUrl || config.baseUrl;
  const rows = [];
  const rawUrls = [];

  const nodes = $(item);
  nodes.each((_, el) => {
    // Only the source's scholarship community; ads/recruitment also appear on YBOX.
    const communityLabel = clean($(el).find("a.community").first().text()).toLowerCase();
    const $link = $(el).is(link) ? $(el) : $(el).find(link).first();
    const detailUrl = toAbsoluteUrl($link.attr("href"), base);
    if (detailUrl) rawUrls.push(detailUrl);
    if (!communityLabel.includes("học bổng") || !detailUrl ||
        !new URL(detailUrl).pathname.startsWith("/hoc-bong/")) return;

    const rawTitle = title ? $(el).find(title).first().text() : $link.text();
    const baseTitle = clean(rawTitle);
    if (!baseTitle || !detailUrl) return;

    // Bóc tách thêm deadline từ ngoài danh sách YBOX
    let parsedDeadlineStr = null;
    if (deadline) {
      const rawDeadline = $(el).find(deadline).first().text();
      if (rawDeadline) {
        const dateParts = clean(rawDeadline).split("/");
        if (dateParts.length === 3) {
          parsedDeadlineStr = `${dateParts[2]}-${dateParts[1]}-${dateParts[0]}`;
        }
      }
    }

    rows.push({
      title: baseTitle.slice(0, 255),
      detailUrl,
      deadline: parsedDeadlineStr,
    });
  });

  const totalText = config.pagination?.totalSelector
    ? $(config.pagination.totalSelector).first().text().trim() : "";
  const total = /^[\d.,\s]+$/.test(totalText)
    ? Number(totalText.replace(/[^\d]/g, "")) : null;
  return { rows, rawUrls, totalNodes: nodes.length, total };
}

// YBOX search lists append ten posts when the #tmp-check sentinel enters view.
// Count progress using listing URLs, so filtered ads or duplicate batches cannot
// fill the scholarship quota or keep an unbounded scroll loop alive.
async function collectYboxItems(page, config) {
  const maxItems = config.maxItems ?? 100;
  const pagination = config.pagination;
  const maxBatches = pagination?.maxBatches ?? 1;
  const maxIdleRounds = pagination?.maxIdleRounds ?? 2;
  for (const [name, value] of Object.entries({ maxItems, maxBatches, maxIdleRounds })) {
    if (!Number.isSafeInteger(value) || value < 1) throw new Error(`${name} phải là số nguyên dương.`);
  }
  if (pagination && pagination.type !== 'infinite-scroll') {
    throw new Error('Kiểu phân trang YBOX không được hỗ trợ.');
  }

  const seen = new Map();
  const listingUrls = new Set();
  let idleRounds = 0;
  const finish = (stopReason, warning = null) => ({
    items: [...seen.values()].slice(0, maxItems), stopReason, warning,
  });
  for (let batch = 1; batch <= maxBatches; batch++) {
    const parsed = parseList(await page.content(), config, page.url());
    for (const url of parsed.rawUrls) listingUrls.add(url);
    for (const row of parsed.rows) {
      if (!seen.has(row.detailUrl)) seen.set(row.detailUrl, row);
    }
    console.log(`🔎 [${config.key}] Lượt ${batch}: ${listingUrls.size} URL danh sách, ${seen.size}/${maxItems} bài học bổng.`);
    if (seen.size >= maxItems) return finish('limit');
    if (!pagination) return finish('single_page');
    if (parsed.total !== null && listingUrls.size >= parsed.total) return finish('exhausted');
    if (batch === maxBatches) {
      return finish('batch_limit', `Đã chạm giới hạn ${maxBatches} lượt đọc danh sách; thu được ${seen.size} bài.`);
    }

    try {
      await delay(pagination.requestDelayMs ?? 1500);
      await page.evaluate((selector) => {
        const trigger = document.querySelector(selector);
        if (!trigger) throw new Error('Không tìm thấy điểm tải thêm của YBOX.');
        trigger.scrollIntoView({ block: 'center', behavior: 'instant' });
        // Trigger another check even when the viewport was already at the end.
        window.dispatchEvent(new Event('scroll'));
      }, pagination.triggerSelector);
      const handle = await page.waitForFunction(({ item, link, previous, base }) => {
        const known = new Set(previous);
        const source = new URL(base);
        return [...document.querySelectorAll(item)].some(element => {
          const anchor = element.matches(link) ? element : element.querySelector(link);
          const href = anchor?.getAttribute('href');
          if (!href || href.startsWith('#')) return false;
          try {
            const url = new URL(href, source);
            url.hash = '';
            return ['https:', 'http:'].includes(url.protocol) &&
              url.hostname.replace(/^www\./i, '') === source.hostname.replace(/^www\./i, '') &&
              !known.has(url.href);
          } catch { return false; }
        });
      }, { timeout: pagination.waitTimeoutMs ?? 10000, polling: 250 }, {
        item: config.selectors.item, link: config.selectors.link,
        previous: [...listingUrls], base: page.url(),
      });
      await handle.dispose();
      idleRounds = 0;
    } catch (error) {
      if (error.name !== 'TimeoutError') {
        return finish('error', `Lỗi tải thêm danh sách YBOX: ${error.message}`);
      }
      if (++idleRounds >= maxIdleRounds) {
        return finish('stalled', `YBOX không trả thêm URL sau ${maxIdleRounds} lần chờ; đã thu ${seen.size} bài, chưa xác nhận hết danh sách.`);
      }
    }
  }
}

module.exports = { collectYboxItems, parseList };
