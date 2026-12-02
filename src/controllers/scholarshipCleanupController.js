const { randomUUID } = require('node:crypto');
const pool = require('../config/db');
const BASE = `s.status='pending' AND s.ingestion_origin='crawler'
  AND s.published_at IS NULL AND s.reviewed_by IS NULL AND s.reviewed_at IS NULL`;
const RELATED = `EXISTS(SELECT 1 FROM mentee_applications ma WHERE ma.scholarship_id=s.id)
  OR EXISTS(SELECT 1 FROM mentor_verifications mv WHERE mv.scholarship_id=s.id)
  OR EXISTS(SELECT 1 FROM saved_scholarships ss WHERE ss.scholarship_id=s.id)
  OR EXISTS(SELECT 1 FROM posts p WHERE p.scholarship_id=s.id)
  OR EXISTS(SELECT 1 FROM app_events e WHERE e.scholarship_id=s.id)`;
const ACTIVE = `EXISTS(SELECT 1 FROM scholarship_ai_reviews ai WHERE ai.scholarship_id=s.id AND ai.status='running')`;
const FLAGS = `SELECT s.id,(${RELATED}) AS related,(${ACTIVE}) AS active FROM scholarships s`;
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function handle(req, res, error) {
  if (!error.status) req.logError?.(error);
  const retry = ['40P01', '40001', '23503'].includes(error.code);
  res
    .status(error.status || (retry ? 409 : 500))
    .json({
      success: false,
      message: error.status
        ? error.message
        : retry
          ? 'Dữ liệu vừa thay đổi. Xem lại danh sách trước khi xóa.'
          : 'Không thể dọn học bổng.',
    });
}
function sourceName(body) {
  const value = body?.source_name;
  if (value == null || value === '') return null;
  if (typeof value !== 'string' || value.trim().length > 150)
    fail(400, 'Nguồn học bổng không hợp lệ.');
  return value.trim() || null;
}
exports.preview = async (req, res) => {
  let client;
  try {
    const source = sourceName(req.body);
    client = await pool.connect();
    await client.query('BEGIN');
    const rows = await client.query(
      `${FLAGS} WHERE ${BASE} AND ($1::text IS NULL OR BTRIM(s.source_name)=$1) ORDER BY s.id LIMIT 20001`,
      [source],
    );
    if (rows.rows.length > 20000)
      fail(400, 'Có quá nhiều bài. Chọn từng nguồn để dọn.');
    const eligible = rows.rows.filter((r) => !r.related && !r.active);
    const legacy = await client.query(
      "SELECT COUNT(*)::int AS total FROM scholarships WHERE status='pending' AND ingestion_origin='legacy' AND ($1::text IS NULL OR BTRIM(source_name)=$1)",
      [source],
    );
    const previewId = randomUUID();
    const saved = await client.query(
      `INSERT INTO scholarship_cleanup_previews(id,requested_by,source_name,candidate_ids)
      VALUES($1,$2,$3,$4::integer[]) RETURNING expires_at`,
      [previewId, req.user.id, source, eligible.map((r) => r.id)],
    );
    await client.query('COMMIT');
    res.json({
      success: true,
      data: {
        preview_id: previewId,
        source_name: source,
        total: rows.rows.length,
        eligible_count: eligible.length,
        related_count: rows.rows.filter((r) => r.related).length,
        active_ai_count: rows.rows.filter((r) => r.active && !r.related).length,
        legacy_pending_count: legacy.rows[0].total,
        expires_at: saved.rows[0].expires_at,
      },
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    handle(req, res, error);
  } finally {
    client?.release();
  }
};

// Parent locks serialize approval and new FK references. Skip locked AI rows rather
// than waiting for an AI-apply transaction that may be waiting for the same parent.
async function deletableIds(client, ids) {
  const locked = await client.query(
    'SELECT id FROM scholarship_ai_reviews WHERE scholarship_id=ANY($1::integer[]) ORDER BY id FOR UPDATE SKIP LOCKED',
    [ids],
  );
  const all = await client.query(
    'SELECT id,scholarship_id FROM scholarship_ai_reviews WHERE scholarship_id=ANY($1::integer[])',
    [ids],
  );
  const owned = new Set(locked.rows.map((r) => String(r.id)));
  const busy = new Set(
    all.rows
      .filter((r) => !owned.has(String(r.id)))
      .map((r) => r.scholarship_id),
  );
  const flags = await client.query(`${FLAGS} WHERE s.id=ANY($1::integer[])`, [
    ids,
  ]);
  return flags.rows
    .filter((r) => !r.related && !r.active && !busy.has(r.id))
    .map((r) => r.id);
}
exports.execute = async (req, res) => {
  let client;
  try {
    const previewId = req.body?.preview_id;
    if (
      typeof previewId !== 'string' ||
      !/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(
        previewId,
      ) ||
      !Number.isSafeInteger(req.body?.confirm_count)
    )
      fail(400, 'Cần bản xem trước và xác nhận đúng số bài.');
    client = await pool.connect();
    await client.query('BEGIN');
    const preview = (
      await client.query(
        `SELECT *,expires_at<=NOW() AS expired FROM scholarship_cleanup_previews
      WHERE id=$1 AND requested_by=$2 FOR UPDATE`,
        [previewId, req.user.id],
      )
    ).rows[0];
    if (!preview) fail(404, 'Không tìm thấy bản xem trước của bạn.');
    if (req.body.confirm_count !== preview.candidate_ids.length)
      fail(409, 'Số bài xác nhận không khớp. Hãy xem trước lại.');
    if (preview.executed_at) {
      await client.query('COMMIT');
      return res.json({ success: true, data: preview.result });
    }
    if (preview.expired)
      fail(409, 'Bản xem trước đã hết hạn. Hãy xem trước lại.');
    const current = await client.query(
      `SELECT s.id FROM scholarships s WHERE s.id=ANY($1::integer[])
      AND ${BASE} AND ($2::text IS NULL OR BTRIM(s.source_name)=$2) ORDER BY s.id FOR UPDATE`,
      [preview.candidate_ids, preview.source_name],
    );
    const ids = await deletableIds(
      client,
      current.rows.map((r) => r.id),
    );
    const deleted = await client.query(
      `DELETE FROM scholarships s WHERE s.id=ANY($1::integer[]) AND ${BASE}
      AND NOT (${RELATED}) AND NOT (${ACTIVE}) RETURNING s.id`,
      [ids],
    );
    const result = {
      deleted_count: deleted.rows.length,
      skipped_count: preview.candidate_ids.length - deleted.rows.length,
      source_name: preview.source_name,
      deleted_ids: deleted.rows.map((r) => r.id),
    };
    await client.query(
      'UPDATE scholarship_cleanup_previews SET executed_at=NOW(),result=$2::jsonb WHERE id=$1',
      [previewId, JSON.stringify(result)],
    );
    await client.query('COMMIT');
    res.json({
      success: true,
      message: 'Đã dọn bài crawl chưa duyệt.',
      data: result,
    });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    handle(req, res, error);
  } finally {
    client?.release();
  }
};
exports.deleteOne = async (req, res) => {
  let client;
  try {
    const id = Number(req.params.id);
    if (!Number.isSafeInteger(id) || id < 1)
      fail(400, 'ID học bổng không hợp lệ.');
    client = await pool.connect();
    await client.query('BEGIN');
    const row = (
      await client.query(
        'SELECT id,status,published_at FROM scholarships WHERE id=$1 FOR UPDATE',
        [id],
      )
    ).rows[0];
    if (!row) fail(404, 'Không tìm thấy học bổng.');
    if (!['pending', 'rejected'].includes(row.status) || row.published_at)
      fail(409, 'Học bổng đã công khai cần được lưu trữ để giữ lịch sử.');
    if (!(await deletableIds(client, [id])).length)
      fail(
        409,
        'Bài đang có dữ liệu liên quan hoặc AI đang xử lý. Không thể xóa.',
      );
    await client.query('DELETE FROM scholarships WHERE id=$1', [id]);
    await client.query('COMMIT');
    res.json({ success: true, message: 'Đã xóa học bổng.', deletedId: id });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    handle(req, res, error);
  } finally {
    client?.release();
  }
};
