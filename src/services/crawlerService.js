// src/services/crawlerService.js
require("dotenv").config();
const puppeteer = require("puppeteer");
const pool = require("../config/db");
const { normalizeStudyLevels, sanitizeScholarshipHtml } = require("../utils/scholarshipContent");
const { isYboxSource, extractYboxArticle } = require("../utils/yboxContent");
const { collectUitScholarships } = require("./uitForumCrawler");
const { waitForYboxList } = require("./yboxPageReadiness");
const { collectYboxItems } = require("./yboxListCrawler");

const delay = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

// Headless is the safe default for EC2/server use; set HEADLESS=false for local debugging.
const HEADLESS = process.env.HEADLESS !== "false";

/* ──────────────────────────────────────────────
   1. Kiểm tra config trước khi mở trình duyệt
   ────────────────────────────────────────────── */
function validateConfig(config) {
  for (const field of ["key", "sourceName", "sourceUrl", "baseUrl"]) {
    if (!config[field]) throw new Error(`Config thiếu trường "${field}"`);
  }
  const sel = config.selectors || {};
  if (config.adapter === "uit-forum") return;
  if (!sel.item || !sel.link) {
    throw new Error(
      `Config "${config.key}" thiếu selectors.item hoặc selectors.link`,
    );
  }
}

/* ──────────────────────────────────────────────
   2. Thực thi các bước thao tác khai báo trong config
   ────────────────────────────────────────────── */
async function runSteps(page, steps = [], config, httpStatus) {
  for (const step of steps) {
    if (step.label) console.log(`👉 ${step.label}`);

    switch (step.type) {
      case "click":
        await page.waitForSelector(step.selector, {
          visible: true,
          timeout: 15000,
        });
        await page.click(step.selector);
        break;
      case "clickHidden":
        await page.evaluate((sel) => {
          const el = document.querySelector(sel);
          if (el && !el.checked) el.click();
        }, step.selector);
        break;
      case "waitForYboxList":
        await waitForYboxList(page, config, {timeout: step.timeout || 15000, httpStatus});
        break;
      case "waitForSelector":
        await page.waitForSelector(step.selector, {
          timeout: step.timeout || 15000,
        });
        break;
      case "wait":
        await delay(step.ms);
        break;
      default:
        throw new Error(`Loại step không hỗ trợ: "${step.type}"`);
    }
    if (step.waitAfter) await delay(step.waitAfter);
  }
}

/* ──────────────────────────────────────────────
   3. Bóc tách HTML danh sách
   ────────────────────────────────────────────── */
/* ──────────────────────────────────────────────
   5. Truy cập chi tiết & Bóc tách nội dung HTML
   ────────────────────────────────────────────── */
async function getDetailHtml(page, detailUrl, selector) {
  console.log(`  ➡️ Đang tải chi tiết: ${detailUrl}`);
  try {
    const response = await page.goto(detailUrl, {waitUntil: "domcontentloaded", timeout: 30000});
    if (response && response.status() >= 400) throw new Error(`HTTP ${response.status()}`);
  } catch(error) {
    if(error.name !== "TimeoutError") throw error;
    const loaded=new URL(page.url()), target=new URL(detailUrl);
    if(loaded.origin!==target.origin || loaded.pathname!==target.pathname) throw error;
  }
  await page.waitForSelector(selector, {timeout:15000});
  const html=await page.evaluate(sel=>document.querySelector(sel)?.outerHTML || "",selector);
  const content=isYboxSource(detailUrl)?extractYboxArticle(html):html;
  if(!content.trim())throw new Error("Nội dung chi tiết trống.");
  return content;
}

function detached(error) {
  return /detached\s+frame|frame\s+was\s+detached|target\s+closed|session\s+closed|page\s+crashed/i.test(error.message || "");
}
async function newCrawlerPage(browser) {
  const page=await browser.newPage();
  await page.setRequestInterception(true);
  page.on("request", request=>{
    const skip=["image","media","font"].includes(request.resourceType());
    (skip?request.abort():request.continue()).catch(()=>{});
  });
  // Puppeteer emits 'error' when its renderer crashes. Keep the next article off this tab.
  page.on("error", ()=>{page.crawlerCrashed=true;});
  return page;
}

/* ──────────────────────────────────────────────
   6. Hàm chính
   ────────────────────────────────────────────── */
async function crawlScholarships(config) {
  validateConfig(config);

  const logInsert = await pool.query(
    `INSERT INTO scholarship_crawl_logs (source_name, source_url, status)
         VALUES ($1, $2, 'running') RETURNING id`,
    [config.sourceName, config.sourceUrl],
  );
  const logId = logInsert.rows[0].id;

  let found = 0,
    saved = 0,
    failed = 0;
  let browser = null;
  let skipped = 0;
  let listWarning = null;

  const d = config.defaults || {};
  // Ép kiểu mảng cho study_levels, cú pháp postgres là mảng text
  const studyLevelsArr = normalizeStudyLevels(d.study_levels ?? d.study_level ?? ["unknown"]);

  async function saveItem(item) {
    try {
      const result = await pool.query(
        `INSERT INTO scholarships (
                      title, source_url, country, continent, status, source_name, deadline,
                      study_levels, original_content_html, content_html, ingestion_origin
                   )
                   VALUES ($1, $2, $3, $4, 'pending', $5, $6, $7, $8, $9, 'crawler')
                   ON CONFLICT (source_url) DO NOTHING
                   RETURNING id`,
        [
          item.title,
          item.detailUrl,
          d.country ?? null,
          d.continent ?? null,
          config.sourceName,
          item.deadline ?? null, // Lưu ngày
          studyLevelsArr, // PostgreSQL text[]
          item.html ?? null, // Preserve original source content for Admin review
          sanitizeScholarshipHtml(item.html, item.detailUrl), // Safe editable HTML
        ],
      );
      if (result.rowCount > 0) saved++;
      else skipped++;
    } catch (err) {
      failed++;
      console.error(`❌ Lỗi lưu "${item.title}":`, err.message);
    }
  }

  async function checkpoint() {
    await pool.query(
      `UPDATE scholarship_crawl_logs SET found_count = $1, saved_count = $2,
       failed_count = $3, skipped_count = $4 WHERE id = $5`,
      [found, saved, failed, skipped, logId],
    );
  }

  try {
    console.log(`\n🚀 [${config.key}] Mở ${config.sourceName}...`);
    let items;
    if (config.adapter === "uit-forum") {
      const result = await collectUitScholarships(config);
      ({ items, found, failed, skipped } = result);
    } else {
      browser = await puppeteer.launch({
        headless: HEADLESS,
        defaultViewport: null,
        args: ["--no-sandbox", "--disable-setuid-sandbox", "--start-maximized"],
      });

      // 1. Quét danh sách
      let page = await newCrawlerPage(browser);
      const response = await page.goto(config.sourceUrl, {
        waitUntil: "domcontentloaded", timeout: 60000,
      });
      const httpStatus=response?.status() ?? null;
      if(httpStatus!==null && httpStatus>=400)throw new Error(`YBOX HTTP ${httpStatus}: ${config.sourceUrl}`);
      await delay(config.initialWait ?? 3000);

      await runSteps(page, config.steps, config, httpStatus);

      const listing = await collectYboxItems(page, config);
      items = listing.items;
      found = items.length;
      listWarning = listing.warning;
      if (listWarning) {
        failed++;
        console.warn(`⚠️ [${config.key}] ${listWarning}`);
      }

      // Existing source URLs do not need another detail request on larger crawls.
      if (items.length) {
        const existing = await pool.query(
          'SELECT source_url FROM scholarships WHERE source_url = ANY($1::text[])',
          [items.map(item => item.detailUrl)],
        );
        const existingUrls = new Set(existing.rows.map(row => row.source_url));
        items = items.filter(item => !existingUrls.has(item.detailUrl));
        skipped += found - items.length;
      }

      await checkpoint();
      // Keep one tab and save each successful detail before navigating away.
      for (const item of items) {
        let detailFailed = false;
        if (config.selectors.detailContent) {
          for(let attempt=1;attempt<=2;attempt++) {
            // A failed recovery stops this source; do not burn through all URLs on a dead browser.
            if(!page || page.crawlerCrashed || page.isClosed?.()) {
              if(page)await page.close().catch(()=>{});
              page=await newCrawlerPage(browser);
            }
            try {
              item.html=await getDetailHtml(page,item.detailUrl,config.selectors.detailContent);
              break;
            }catch(error){
              console.error(`  ❌ Lỗi tải chi tiết (${attempt}/2) ${item.detailUrl}:`,error.message);
              const broken=detached(error)||page.crawlerCrashed;
              if(broken){await page.close().catch(()=>{});page=null;}
              if(attempt===2 || (!broken && error.name!=="TimeoutError")) {
                failed++;detailFailed=true;break;
              }
              // Retry on a clean tab, even when a navigation/selector timed out.
              if(page){await page.close().catch(()=>{});page=null;}
              await delay(1500);
            }
          }
        }

        if (!detailFailed) await saveItem(item);
        delete item.html; // Do not retain hundreds of article bodies in memory.
        await checkpoint();
        await delay(1500);
      }
      await browser.close();
      browser = null;
    }

    if (config.adapter === "uit-forum") {
      for (const item of items) {
        await saveItem(item);
        await checkpoint();
      }
    }

    await pool.query(
      `UPDATE scholarship_crawl_logs
             SET finished_at = CURRENT_TIMESTAMP, found_count = $1, saved_count = $2,
                 failed_count = $3, status = $5, error_message = $6, skipped_count = $7
             WHERE id = $4`,
      [found, saved, failed, logId, failed > 0 ? 'completed_with_errors' : 'completed', listWarning, skipped],
    );

    console.log(
      `✅ [${config.key}] Xong! Bóc tách ${found} - lưu mới ${saved} - lỗi ${failed}.`,
    );
    return { key: config.key, status: failed > 0 ? "completed_with_errors" : "completed", found, saved, failed, skipped, ...(listWarning ? { error: listWarning } : {}) };
  } catch (error) {
    await pool.query(
      `UPDATE scholarship_crawl_logs
             SET finished_at = CURRENT_TIMESTAMP, found_count = $1, saved_count = $2,
                 failed_count = $3, status = 'failed', error_message = $4, skipped_count = $6
             WHERE id = $5`,
      [found, saved, failed, error.message, logId, skipped],
    );
    console.error(`🔥 [${config.key}] LỖI:`, error.message);
    return {
      key: config.key,
      status: "failed",
      found,
      saved,
      failed,
      error: error.message,
    };
  } finally {
    if (browser) await browser.close().catch(() => {});
  }
}

module.exports = {
  crawlScholarships,
  crawlBasicScholarships: crawlScholarships,
  pool,
};
