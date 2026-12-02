const pool = require('../config/db');
const { uploadDir } = require('../middlewares/uploadMiddleware');
const { invalidateCache } = require('./mentorRankingController');

const id = (value) =>
  Number.isSafeInteger(Number(value)) && Number(value) > 0
    ? Number(value)
    : null;
const optionalNote = (value) =>
  value == null || value === ''
    ? null
    : typeof value === 'string' && value.trim().length <= 2000
      ? value.trim() || null
      : undefined;
function fail(status, message) {
  throw Object.assign(new Error(message), { status });
}
function error(req, res, err) {
  if (!err.status) req.logError?.(err);
  return res.status(err.status || (err.code === '23505' ? 409 : 500)).json({
    success: false,
    message: err.status
      ? err.message
      : err.code === '23505'
        ? 'Đã có minh chứng đang chờ duyệt.'
        : 'Không thể xử lý kết quả học bổng.',
  });
}

exports.submit = async (req, res) => {
  const application = id(req.params.id),
    outcome = req.body?.outcome,
    note = optionalNote(req.body?.note);
  if (
    !application ||
    !['awarded', 'not_awarded'].includes(outcome) ||
    note === undefined ||
    !req.file
  )
    return res
      .status(400)
      .json({
        success: false,
        message:
          'Cần hồ sơ, kết quả và minh chứng PDF hợp lệ; ghi chú tối đa 2000 ký tự.',
      });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Same lock order as account closure; prevent submissions after anonymization.
    const user = await client.query(
      'SELECT id FROM users WHERE id=$1 AND is_active=TRUE FOR UPDATE',
      [req.user.id],
    );
    if (!user.rows.length) fail(403, 'Tài khoản không khả dụng.');
    const result = await client.query(
      'SELECT * FROM mentee_applications WHERE id=$1 AND mentee_id=$2 FOR UPDATE',
      [application, req.user.id],
    );
    const app = result.rows[0];
    if (!app) fail(404, 'Không tìm thấy hồ sơ của bạn.');
    if (
      app.status !== 'completed' ||
      app.scholarship_outcome !== 'pending' ||
      !app.scholarship_id
    )
      fail(
        409,
        'Chỉ gửi kết quả cho hồ sơ đã hoàn thành và chưa được xác nhận.',
      );
    const pending = await client.query(
      "SELECT id FROM mentoring_outcome_submissions WHERE application_id=$1 AND status='pending'",
      [application],
    );
    if (pending.rows.length) fail(409, 'Đã có minh chứng đang chờ duyệt.');
    const created = await client.query(
      `INSERT INTO mentoring_outcome_submissions
      (application_id,submitted_by,outcome,evidence_file_url,note) VALUES($1,$2,$3,$4,$5)
      RETURNING id,application_id,outcome,note,status,created_at`,
      [
        application,
        req.user.id,
        outcome,
        '/private-outcomes/' + req.file.filename,
        note,
      ],
    );
    await client.query('COMMIT');
    return res
      .status(201)
      .json({
        success: true,
        message: 'Đã gửi minh chứng, chờ admin xác nhận.',
        data: created.rows[0],
      });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return error(req, res, err);
  } finally {
    client?.release();
  }
};

exports.list = async (req, res) => {
  const status = req.query.status || 'pending',
    page = Number(req.query.page || 1),
    limit = Number(req.query.limit || 20);
  if (
    !['pending', 'approved', 'rejected', 'all'].includes(status) ||
    !id(page) ||
    page > 100000 ||
    !id(limit) ||
    limit > 100
  )
    return res
      .status(400)
      .json({
        success: false,
        message: 'Bộ lọc hoặc phân trang không hợp lệ.',
      });
  try {
    const where = status === 'all' ? '' : 'WHERE os.status=$1';
    const params = status === 'all' ? [] : [status];
    const total = await pool.query(
      `SELECT COUNT(*)::int AS total FROM mentoring_outcome_submissions os ${where}`,
      params,
    );
    const rows = await pool.query(
      `SELECT os.id,os.application_id,os.outcome,os.note,os.status,os.review_note,
      os.created_at,os.reviewed_at,os.reviewed_by, ma.status AS application_status,ma.scholarship_id,
      ma.scholarship_outcome,ma.mentoring_completed_at,s.title AS scholarship_title,
      u.full_name AS mentee_name,u.username AS mentee_username,m.full_name AS mentor_name,m.username AS mentor_username,
      reviewer.full_name AS reviewer_name
      FROM mentoring_outcome_submissions os JOIN mentee_applications ma ON ma.id=os.application_id
      JOIN users u ON u.id=ma.mentee_id JOIN users m ON m.id=ma.mentor_id
      LEFT JOIN users reviewer ON reviewer.id=os.reviewed_by
      LEFT JOIN scholarships s ON s.id=ma.scholarship_id ${where}
      ORDER BY os.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, (page - 1) * limit],
    );
    res.json({
      success: true,
      page,
      limit,
      total: total.rows[0].total,
      totalPages: Math.ceil(total.rows[0].total / limit),
      data: rows.rows,
    });
  } catch (err) {
    return error(req, res, err);
  }
};

exports.evidence = async (req, res) => {
  if (!id(req.params.id))
    return res
      .status(400)
      .json({ success: false, message: 'ID không hợp lệ.' });
  try {
    // Only submitting mentee and admin may read scholarship outcome evidence.
    const result = await pool.query(
      `SELECT os.evidence_file_url FROM mentoring_outcome_submissions os
      WHERE os.id=$1 AND (os.submitted_by=$2 OR $3::boolean)`,
      [Number(req.params.id), req.user.id, req.user.role === 'admin'],
    );
    const file = result.rows[0]?.evidence_file_url?.replace(
      /^\/private-outcomes\//,
      '',
    );
    if (!file || !/^evidence-\d+-\d+-[a-f0-9]+\.pdf$/.test(file))
      return res
        .status(404)
        .json({ success: false, message: 'Không tìm thấy minh chứng.' });
    res.set('Cache-Control', 'no-store');
    res.set('X-Content-Type-Options', 'nosniff');
    res.type('application/pdf');
    return res.sendFile(file, { root: uploadDir, dotfiles: 'deny' });
  } catch (err) {
    return error(req, res, err);
  }
};

async function review(req, res, submissionId, applicationId = null) {
  const decision = req.body?.decision,
    note = optionalNote(req.body?.note);
  if (
    !submissionId ||
    !['approved', 'rejected'].includes(decision) ||
    note === undefined ||
    (decision === 'rejected' && !note)
  )
    return res
      .status(400)
      .json({
        success: false,
        message:
          'Cần ID minh chứng, decision approved/rejected; khi từ chối phải ghi lý do (tối đa 2000 ký tự).',
      });
  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const reference = await client.query(
      'SELECT application_id FROM mentoring_outcome_submissions WHERE id=$1',
      [submissionId],
    );
    const appId = reference.rows[0]?.application_id;
    if (!appId || (applicationId && appId !== applicationId))
      fail(404, 'Không tìm thấy minh chứng của hồ sơ.');
    // Application lock serializes resubmission, competing reviews and final outcome.
    const app = (
      await client.query(
        'SELECT * FROM mentee_applications WHERE id=$1 FOR UPDATE',
        [appId],
      )
    ).rows[0];
    const submission = (
      await client.query(
        'SELECT * FROM mentoring_outcome_submissions WHERE id=$1 FOR UPDATE',
        [submissionId],
      )
    ).rows[0];
    if (
      submission.status !== 'pending' ||
      app.status !== 'completed' ||
      app.scholarship_outcome !== 'pending' ||
      !submission.evidence_file_url
    )
      fail(409, 'Minh chứng đã được xử lý hoặc hồ sơ không còn đủ điều kiện.');
    // No self-approval even when an admin also participates as a mentee.
    if (app.mentee_id === req.user.id || app.mentor_id === req.user.id)
      fail(403, 'Không thể tự xét duyệt hồ sơ mentoring của mình.');
    await client.query(
      `UPDATE mentoring_outcome_submissions SET status=$2,reviewed_by=$3,
      review_note=$4,reviewed_at=NOW() WHERE id=$1`,
      [submissionId, decision, req.user.id, note],
    );
    if (decision === 'approved')
      await client.query(
        `UPDATE mentee_applications SET scholarship_outcome=$2,
      outcome_verified_by=$3,outcome_verified_at=NOW(),outcome_note=$4 WHERE id=$1`,
        [appId, submission.outcome, req.user.id, note],
      );
    await client.query(
      `INSERT INTO notifications(user_id,title,content,type,reference_id)
      VALUES($1,'Kết quả học bổng',$2,'mentoring',$3)`,
      [
        app.mentee_id,
        decision === 'approved'
          ? 'Admin đã xác nhận kết quả học bổng của bạn.'
          : 'Minh chứng bị từ chối: ' + note,
        appId,
      ],
    );
    await client.query('COMMIT');
    invalidateCache();
    return res.json({
      success: true,
      message:
        decision === 'approved'
          ? 'Đã xác nhận kết quả học bổng.'
          : 'Đã từ chối, mentee có thể gửi lại minh chứng.',
      data: { id: submissionId, status: decision },
    });
  } catch (err) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    return error(req, res, err);
  } finally {
    client?.release();
  }
}
exports.review = (req, res) => review(req, res, id(req.params.id));
exports.reviewLegacy = (req, res) => {
  const application = id(req.params.id);
  if (!application)
    return res
      .status(400)
      .json({ success: false, message: 'ID hồ sơ không hợp lệ.' });
  return review(req, res, id(req.body?.submission_id), application);
};
