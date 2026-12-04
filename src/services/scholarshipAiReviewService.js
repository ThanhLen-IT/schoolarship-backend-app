const { randomUUID } = require('node:crypto');
const { buildFilters, getSortQuery } = require('../utils/scholarshipQuery');
const { FIELDS, aiError, buildSource, sourceHash, processAiOutput } = require('../utils/scholarshipAiOutput');
const { getAiConfig, generateReview } = require('./scholarshipAiProvider');
const { duplicateError } = require('./scholarshipDuplicateService');
const { resolveCountry } = require('../utils/scholarshipClassification');

const REVIEW_COLUMNS = 'id, scholarship_id, status, result, error_code, provider, model, created_at, finished_at, applied_fields, source_hash';

function createAiReviewService({ db, config = getAiConfig, generate = generateReview }) {
  async function status() {
    const cfg = config();
    const counts = await db.query('SELECT status, COUNT(*)::int AS count FROM scholarship_ai_reviews GROUP BY status');
    return { configured: cfg.configured, enabled: cfg.enabled, provider: 'gemini', model: cfg.model,
      counts: Object.fromEntries(counts.rows.map(row => [row.status, row.count])) };
  }

  async function enqueue(ids, connection = db) {
    const cfg = config();
    if (!cfg.configured) throw aiError('AI_NOT_CONFIGURED', 'Chưa bật AI hoặc chưa cấu hình GEMINI_API_KEY và GEMINI_MODEL trên backend.', 503);
    const active = await connection.query("SELECT COUNT(*)::int AS count FROM scholarship_ai_reviews WHERE status IN ('queued', 'running')");
    if (active.rows[0].count >= 1000) throw aiError('AI_QUEUE_FULL', 'Hàng đợi đang đầy. Chờ các bài hiện tại xử lý xong.', 429);
    const reviews = [], skipped = [];
    let activeCount = active.rows[0].count;
    for (const { id, adminId } of ids) {
      const found = await connection.query('SELECT * FROM scholarships WHERE id = $1', [id]);
      const row = found.rows[0];
      if (!row || row.status !== 'pending') {
        skipped.push({ scholarship_id: id, reason: row ? 'Chỉ phân tích học bổng đang chờ duyệt.' : 'Không tìm thấy học bổng.' });
        continue;
      }
      let source;
      try { source = buildSource(row); }
      catch (error) { skipped.push({ scholarship_id: id, reason: error.publicMessage }); continue; }
      const hash = sourceHash(row);
      const existing = await connection.query(
        `SELECT ${REVIEW_COLUMNS} FROM scholarship_ai_reviews WHERE scholarship_id = $1 ORDER BY id DESC LIMIT 1`,
        [id],
      );
      const previous = existing.rows[0];
      if (previous && (['queued', 'running'].includes(previous.status) ||
          (previous.status === 'completed' && previous.source_hash === hash && previous.model === cfg.model))) {
        reviews.push(previous); continue;
      }
      if (activeCount >= 1000) {
        skipped.push({ scholarship_id: id, reason: 'Hàng đợi đang đầy. Chờ các bài hiện tại xử lý xong.' });
        continue;
      }
      const snapshot = { source, original: Object.fromEntries(FIELDS.map(field => [field, row[field] ?? null])) };
      const inserted = await connection.query(
        `INSERT INTO scholarship_ai_reviews (scholarship_id, requested_by, source_hash, source_snapshot, model)
         SELECT id, $2, $3, $4::jsonb, $5 FROM scholarships WHERE id=$1 AND status='pending' FOR KEY SHARE
         ON CONFLICT DO NOTHING RETURNING ${REVIEW_COLUMNS}`,
        [id, adminId, hash, JSON.stringify(snapshot), cfg.model],
      );
      if (inserted.rows.length) { reviews.push(inserted.rows[0]); activeCount++; }
      else {
        const concurrent = await connection.query(`SELECT ${REVIEW_COLUMNS} FROM scholarship_ai_reviews WHERE scholarship_id = $1 ORDER BY id DESC LIMIT 1`, [id]);
        if (concurrent.rows.length) reviews.push(concurrent.rows[0]);
      }
    }
    return { reviews, skipped };
  }

  async function enqueueFiltered({ filters = {}, limit = 200, adminId }) {
    const allowed = ['search', 'status', 'continent', 'country', 'type', 'program_type', 'study_level',
      'deadline_from', 'deadline_to', 'major', 'source_name', 'ai_filter', 'sort', 'availability'];
    if (!Number.isSafeInteger(limit) || limit < 1 || limit > 500 ||
        !filters || typeof filters !== 'object' || Array.isArray(filters) ||
        Object.entries(filters).some(([key, value]) => !allowed.includes(key) || typeof value !== 'string') ||
        (filters.status && filters.status !== 'pending')) {
      throw aiError('AI_INVALID_FILTERS', 'Bộ lọc không hợp lệ; chỉ phân tích bài chờ duyệt, tối đa 500 bài/lượt.');
    }
    let selection;
    try {
      selection = buildFilters({ ...filters, status: 'pending', ai_filter: filters.ai_filter || 'unprocessed' });
    } catch (error) {
      throw aiError('AI_INVALID_FILTERS', error.message);
    }
    return trackedBatch({ filters, selection, limit, adminId });
  }

  async function trackedBatch({ filters = {}, selection, limit, adminId, ids }) {
    const client = await db.connect();
    try {
      await client.query('BEGIN');
      const selected = ids || (await client.query(`SELECT id FROM scholarships ${selection.whereClause}
        ORDER BY ${getSortQuery(filters.sort)} LIMIT $${selection.params.length + 1}`,
      [...selection.params, limit])).rows.map(row => row.id);
      const result = await enqueue(selected.map(id => ({ id, adminId })), client);
      const batchId = randomUUID();
      await client.query(`INSERT INTO scholarship_ai_batches(id,requested_by,filters,item_limit,matched,skipped)
        VALUES($1,$2,$3::jsonb,$4,$5,$6::jsonb)`,
      [batchId, adminId, JSON.stringify(filters), limit, selected.length, JSON.stringify(result.skipped)]);
      if (result.reviews.length) await client.query(`INSERT INTO scholarship_ai_batch_items(batch_id,review_id)
        SELECT $1, unnest($2::bigint[]) ON CONFLICT DO NOTHING`, [batchId, result.reviews.map(row => row.id)]);
      await client.query('COMMIT');
      return { ...result, batch_id: batchId, matched: selected.length, limit };
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      throw error;
    } finally { client.release(); }
  }

  async function enqueueTracked(ids, adminId) {
    return trackedBatch({ ids, adminId, limit: Math.max(1, ids.length), filters: { selection: 'ids' } });
  }

  async function batches(adminId) {
    const rows = await db.query(`SELECT b.id,b.filters,b.item_limit,b.matched,b.skipped,b.created_at,
      COUNT(r.id)::int AS total,
      COUNT(r.id) FILTER(WHERE r.status='queued')::int AS queued,
      COUNT(r.id) FILTER(WHERE r.status='running')::int AS running,
      COUNT(r.id) FILTER(WHERE r.status IN ('completed','applied'))::int AS completed,
      COUNT(r.id) FILTER(WHERE r.status IN ('failed','stale'))::int AS failed
      FROM scholarship_ai_batches b LEFT JOIN scholarship_ai_batch_items i ON i.batch_id=b.id
      LEFT JOIN scholarship_ai_reviews r ON r.id=i.review_id WHERE b.requested_by=$1
      GROUP BY b.id ORDER BY b.created_at DESC,b.id DESC LIMIT 20`, [adminId]);
    return rows.rows.map(row => ({ ...row, skipped_count: row.skipped.length,
      progress: row.total ? Math.round(100*(row.completed+row.failed)/row.total) : 100 }));
  }

  async function latest(ids) {
    if (!ids.length) return [];
    const rows = await db.query(
      `SELECT DISTINCT ON (scholarship_id) ${REVIEW_COLUMNS} FROM scholarship_ai_reviews
       WHERE scholarship_id = ANY($1::int[]) ORDER BY scholarship_id, id DESC`, [ids],
    );
    const originals = await db.query('SELECT * FROM scholarships WHERE id = ANY($1::int[])', [ids]);
    const hashes = new Map(originals.rows.map(row => [String(row.id), sourceHash(row)]));
    return rows.rows.map(row => ({ ...row, status: row.status === 'completed' &&
      row.source_hash !== hashes.get(String(row.scholarship_id)) ? 'stale' : row.status }));
  }

  async function runNext() {
    const cfg = config();
    if (!cfg.configured) return false;
    // Interrupted requests are not retried automatically: they may already have been billed.
    await db.query("UPDATE scholarship_ai_reviews SET status = 'failed', error_code = 'AI_INTERRUPTED', finished_at = NOW(), lease_until = NULL WHERE status = 'running' AND lease_until < NOW()");
    const claimed = await db.query(
      `UPDATE scholarship_ai_reviews SET status = 'running', lease_until = NOW() + INTERVAL '2 minutes'
       WHERE id = (SELECT id FROM scholarship_ai_reviews WHERE status = 'queued' ORDER BY id FOR UPDATE SKIP LOCKED LIMIT 1)
       RETURNING *`,
    );
    const review = claimed.rows[0];
    if (!review) return false;
    try {
      const before = await db.query('SELECT * FROM scholarships WHERE id = $1', [review.scholarship_id]);
      if (!before.rows.length || sourceHash(before.rows[0]) !== review.source_hash) {
        await db.query("UPDATE scholarship_ai_reviews SET status = 'stale', finished_at = NOW(), lease_until = NULL WHERE id = $1", [review.id]);
        return true;
      }
      const raw = await generate(review.source_snapshot.source, { config: { ...cfg, model: review.model } });
      const result = processAiOutput(raw, review.source_snapshot.source, review.source_snapshot.original);
      const after = await db.query('SELECT * FROM scholarships WHERE id = $1', [review.scholarship_id]);
      const state = after.rows.length && sourceHash(after.rows[0]) === review.source_hash ? 'completed' : 'stale';
      await db.query(
        'UPDATE scholarship_ai_reviews SET status = $2, result = $3::jsonb, finished_at = NOW(), lease_until = NULL WHERE id = $1',
        [review.id, state, JSON.stringify(result)],
      );
    } catch (error) {
      const safeCode = /^AI_[A-Z_]+$/.test(error.code || '') ? error.code : 'AI_PROCESSING_FAILED';
      await db.query("UPDATE scholarship_ai_reviews SET status = 'failed', error_code = $2, finished_at = NOW(), lease_until = NULL WHERE id = $1", [review.id, safeCode]);
    }
    return true;
  }

  async function apply({ scholarshipId, reviewId, fields, adminId }) {
    const client = await db.connect();
    let duplicateContext = { id: scholarshipId };
    try {
      await client.query('BEGIN');
      const found = await client.query('SELECT * FROM scholarship_ai_reviews WHERE id = $1 AND scholarship_id = $2 FOR UPDATE', [reviewId, scholarshipId]);
      const review = found.rows[0];
      if (!review) throw aiError('AI_REVIEW_NOT_FOUND', 'Không tìm thấy kết quả AI.', 404);
      if (review.status !== 'completed') throw aiError('AI_REVIEW_CONFLICT', 'Kết quả AI này chưa sẵn sàng hoặc đã được áp dụng.', 409);
      const current = await client.query('SELECT * FROM scholarships WHERE id = $1 FOR UPDATE', [scholarshipId]);
      const row = current.rows[0];
      if (!row || row.status !== 'pending' || sourceHash(row) !== review.source_hash) {
        throw aiError('AI_REVIEW_STALE', 'Học bổng đã thay đổi. Tải lại dữ liệu và phân tích AI lại trước khi áp dụng.', 409);
      }
      const changes = fields.map(field => review.result?.proposals?.find(p => p.field === field && p.applicable && p.changed));
      if (changes.some(p => !p || !FIELDS.includes(p.field))) {
        throw aiError('AI_FIELD_BLOCKED', 'Chỉ được áp dụng các đề xuất hợp lệ, có thay đổi và có dẫn chứng.');
      }
      const countryChanged = changes.some((p) => p.field === 'country');
      const companion = review.result?.proposals?.find(
        (p) =>
          p.field === 'continent' &&
          p.depends_on?.country_code &&
          p.applicable &&
          p.changed,
      );
      if (
        countryChanged &&
        companion &&
        !changes.some((p) => p.field === 'continent')
      ) {
        throw aiError(
          'AI_FIELD_DEPENDENCY',
          'Chọn cả đề xuất Châu lục tương ứng khi thay đổi Quốc gia đến học.',
        );
      }
      const linkedContinent = changes.find(
        (p) => p.field === 'continent' && p.depends_on?.country_code,
      );
      const finalCountry =
        changes.find((p) => p.field === 'country')?.value ?? row.country;
      if (
        linkedContinent &&
        resolveCountry(finalCountry)?.code !==
          linkedContinent.depends_on.country_code
      ) {
        throw aiError(
          'AI_FIELD_DEPENDENCY',
          'Chọn cả đề xuất Quốc gia đến học tương ứng khi áp dụng Châu lục suy ra.',
        );
      }
      duplicateContext = { id: scholarshipId,
        officialUrl: changes.find(p => p.field === 'official_url')?.value ?? row.official_url,
        cycle: changes.find(p => p.field === 'scholarship_cycle')?.value ?? row.scholarship_cycle };
      const params = changes.map(p => p.value);
      params.push(scholarshipId);
      const saved = await client.query(
        `UPDATE scholarships SET ${changes.map((p, i) => `${p.field} = $${i + 1}`).join(', ')}, updated_at = CURRENT_TIMESTAMP
         WHERE id = $${params.length} RETURNING *`, params,
      );
      await client.query(
        "UPDATE scholarship_ai_reviews SET status = 'applied', applied_by = $2, applied_fields = $3::jsonb WHERE id = $1",
        [review.id, adminId, JSON.stringify(fields)],
      );
      await client.query('COMMIT');
      return saved.rows[0];
    } catch (error) {
      await client.query('ROLLBACK').catch(() => {});
      const conflict = await duplicateError(client, error, duplicateContext);
      if (conflict) throw Object.assign(aiError('AI_' + conflict.code, conflict.publicMessage, 409), { duplicates: conflict.duplicates });
      throw error;
    } finally { client.release(); }
  }

  function startWorker() {
    if (!config().configured) return () => {};
    let stopped = false, timer, warned = false;
    async function tick() {
      try { await runNext(); warned = false; }
      catch {
        if (!warned) console.error('AI worker chưa truy cập được hàng đợi. Kiểm tra migration và kết nối DB.');
        warned = true;
      }
      if (!stopped) { timer = setTimeout(tick, 3000); timer.unref(); }
    }
    timer = setTimeout(tick, 1000); timer.unref();
    return () => { stopped = true; clearTimeout(timer); };
  }
  return { status, enqueue, enqueueFiltered, enqueueTracked, batches, latest, runNext, apply, startWorker };
}

module.exports = { createAiReviewService };
