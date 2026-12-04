const pool = require('../config/db');

function idOrNull(value) {
  const valueNumber = Number(value);
  return Number.isSafeInteger(valueNumber) && valueNumber > 0 ? valueNumber : null;
}

function requiredText(value, maxLength) {
  if (typeof value !== 'string') return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= maxLength ? trimmed : null;
}

function validHttpUrl(value) {
  if (typeof value !== 'string' || value.length > 2048) return null;
  try {
    const url = new URL(value.trim());
    return ['https:', 'http:'].includes(url.protocol) ? url.href : null;
  } catch (_) {
    return null;
  }
}

function dbError(req, res, error) {
  req.logError?.(error);
  if (error.code === '42P01' || error.code === '42703') {
    return res.status(503).json({
      success: false,
      message: 'Database chưa chạy migration Mentor Ranking.'
    });
  }
  return res.status(500).json({ success: false, message: 'Lỗi máy chủ.' });
}

exports.createApplication = async (req, res) => {
  const menteeId = req.user.id;
  const mentorId = idOrNull(req.body?.mentor_id);
  const scholarshipId = idOrNull(req.body?.scholarship_id);
  const cvFileUrl = req.file ? '/private-cv/' + req.file.filename : validHttpUrl(req.body?.cv_file_url);
  const introduction = req.body?.introduction === undefined || req.body?.introduction === null
    ? null : requiredText(req.body.introduction, 3000);
  if (!mentorId || !scholarshipId || !cvFileUrl ||
      menteeId === mentorId ||
      (req.body.introduction != null && !introduction)) {
    return res.status(400).json({
      success: false,
      message: 'Cần mentor_id, scholarship_id, cv_file_url HTTP(S) và introduction hợp lệ.'
    });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    // Serialize application creation per mentee and prevent duplicate active applications.
    await client.query('SELECT id FROM users WHERE id = $1 FOR UPDATE', [menteeId]);

    const scholarship = await client.query(
      "SELECT id, deadline IS NOT NULL AND deadline < (CURRENT_TIMESTAMP AT TIME ZONE 'Asia/Ho_Chi_Minh')::date AS is_expired FROM scholarships WHERE id=$1 AND status='published' FOR SHARE",
      [scholarshipId]
    );
    if (!scholarship.rows.length || scholarship.rows[0].is_expired) {
      await client.query('ROLLBACK');
      return res.status(scholarship.rows.length ? 409 : 404).json({success:false,
        code: scholarship.rows.length ? 'SCHOLARSHIP_EXPIRED' : 'SCHOLARSHIP_NOT_FOUND',
        message: scholarship.rows.length ? 'Học bổng đã hết hạn; không thể đăng ký mentoring mới cho kỳ này.' : 'Không tìm thấy học bổng đã công khai.'});
    }
    const mentor = await client.query(
      'SELECT u.id FROM users u JOIN scholarships s ON s.id = $2 AND s.status = ' +
      "'published' WHERE u.id = $1 AND u.role = 'mentor' AND u.is_mentor = TRUE " +
      'AND u.is_active = TRUE AND EXISTS (' +
      'SELECT 1 FROM mentor_verifications mv WHERE mv.user_id = u.id ' +
      "AND mv.scholarship_id = s.id AND mv.status = 'approved')",
      [mentorId, scholarshipId]
    );
    if (!mentor.rows.length) {
      await client.query('ROLLBACK');
      return res.status(404).json({
        success: false, message: 'Không tìm thấy Mentor đã duyệt cho học bổng này.'
      });
    }

    const existing = await client.query(
      'SELECT id FROM mentee_applications WHERE mentee_id = $1 ' +
      'AND mentor_id = $2 AND scholarship_id = $3 ' +
      "AND status IN ('pending', 'accepted', 'in_progress') LIMIT 1",
      [menteeId, mentorId, scholarshipId]
    );
    if (existing.rows.length) {
      await client.query('ROLLBACK');
      return res.status(409).json({
        success: false, message: 'Bạn đã có hồ sơ mentoring chưa kết thúc.'
      });
    }

    const created = await client.query(
      'INSERT INTO mentee_applications ' +
      '(mentee_id, mentor_id, scholarship_id, cv_file_url, introduction) ' +
      'VALUES ($1, $2, $3, $4, $5) ' +
      'RETURNING id, mentee_id, mentor_id, scholarship_id, status, created_at',
      [menteeId, mentorId, scholarshipId, cvFileUrl, introduction]
    );
    await client.query('COMMIT');
    return res.status(201).json({
      success: true, message: 'Đã nộp hồ sơ mentoring.', data: created.rows[0]
    });
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (_) { /* connection closed */ }
    }
    return dbError(req, res, error);
  } finally {
    if (client) client.release();
  }
};

// Shared projection keeps list/detail fields consistent without exposing file-system paths.
const applicationFrom = `
  FROM mentee_applications ma
  LEFT JOIN scholarships s ON s.id = ma.scholarship_id
  JOIN users mentor ON mentor.id = ma.mentor_id
  JOIN users mentee ON mentee.id = ma.mentee_id
  LEFT JOIN LATERAL (
    SELECT id, status, outcome, review_note FROM mentoring_outcome_submissions
    WHERE application_id = ma.id ORDER BY id DESC LIMIT 1
  ) os ON TRUE
  LEFT JOIN LATERAL (
    SELECT id, rating, comment FROM mentor_reviews
    WHERE application_id = ma.id AND mentee_id = ma.mentee_id AND mentor_id = ma.mentor_id
    ORDER BY created_at DESC, id DESC LIMIT 1
  ) review ON TRUE
`;
const applicationSelect = `SELECT
  ma.id, ma.mentee_id, ma.mentor_id, ma.scholarship_id, ma.status,
  ma.mentoring_started_at, ma.mentoring_completed_at, ma.scholarship_outcome,
  ma.outcome_verified_at, ma.created_at, ma.introduction,
  CASE WHEN ma.mentor_id = $1 THEN 'mentor' ELSE 'mentee' END AS viewer_role,
  ma.cv_file_url IS NOT NULL AND btrim(ma.cv_file_url) <> '' AS has_cv,
  os.id AS outcome_submission_id, os.status AS outcome_submission_status,
  os.outcome AS submitted_outcome, os.review_note AS outcome_review_note,
  s.title AS scholarship_title, s.deadline AS scholarship_deadline,
  s.status AS scholarship_status,
  mentor.full_name AS mentor_name, mentor.username AS mentor_username,
  mentor.avatar_url AS mentor_avatar_url,
  mentee.full_name AS mentee_name, mentee.username AS mentee_username,
  mentee.avatar_url AS mentee_avatar_url,
  review.id AS review_id, review.rating AS review_rating, review.comment AS review_comment
`;

function readError(message) {
  return Object.assign(new Error(message), { status: 400 });
}
function queryNumber(value, fallback, maximum = Number.MAX_SAFE_INTEGER) {
  if (value === undefined) return fallback;
  if (typeof value !== 'string' || !/^[1-9]\d*$/.test(value))
    throw readError('page, limit và scholarship_id phải là số nguyên dương.');
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n > maximum)
    throw readError('Giá trị phân trang hoặc bộ lọc vượt giới hạn cho phép.');
  return n;
}
function applicationFilters(query, userId) {
  // No-parameter callers keep their original 100-row payload; all callers now get pagination metadata.
  const page = queryNumber(query.page, 1);
  const limit = queryNumber(query.limit, 100, 100);
  const offset = (page - 1) * limit;
  if (!Number.isSafeInteger(offset)) throw readError('Trang yêu cầu vượt giới hạn.');
  const clauses = ['(ma.mentee_id = $1 OR ma.mentor_id = $1)'];
  const params = [userId];
  const add = (sql, value) => {
    params.push(value);
    clauses.push(sql.replace('?', '$' + params.length));
  };
  if (query.status !== undefined && query.status !== 'all') {
    if (typeof query.status !== 'string' ||
        !['pending', 'accepted', 'in_progress', 'completed', 'rejected', 'cancelled'].includes(query.status))
      throw readError('Trạng thái hồ sơ mentoring không hợp lệ.');
    add('ma.status = ?', query.status);
  }
  if (query.viewer_role !== undefined && query.viewer_role !== 'all') {
    if (!['mentor', 'mentee'].includes(query.viewer_role))
      throw readError('viewer_role chỉ nhận mentor, mentee hoặc all.');
    clauses.push(query.viewer_role === 'mentor' ? 'ma.mentor_id = $1' : 'ma.mentee_id = $1');
  }
  if (query.scholarship_id !== undefined)
    add('ma.scholarship_id = ?', queryNumber(query.scholarship_id, undefined, 2147483647));
  if (query.search !== undefined) {
    if (typeof query.search !== 'string' || query.search.length > 200)
      throw readError('Từ khóa tìm kiếm tối đa 200 ký tự.');
    const search = query.search.trim().replace(/^@/, '');
    if (search) {
      params.push(search.toLowerCase());
      const p = '$' + params.length;
      clauses.push(`(strpos(lower(coalesce(s.title,'')), ${p}) > 0
        OR strpos(lower(mentor.full_name), ${p}) > 0
        OR strpos(lower(mentee.full_name), ${p}) > 0
        OR strpos(lower(coalesce(mentor.username,'')), ${p}) > 0
        OR strpos(lower(coalesce(mentee.username,'')), ${p}) > 0)`);
    }
  }
  return { page, limit, offset, where: 'WHERE ' + clauses.join(' AND '), params };
}

exports.getMyApplications = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  let client;
  try {
    const { page, limit, offset, where, params } = applicationFilters(req.query, req.user.id);
    client = await pool.connect();
    // A stable read snapshot keeps the count and page consistent if another request adds a record.
    await client.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
    const count = await client.query(`SELECT COUNT(*)::int AS total ${applicationFrom} ${where}`, params);
    const result = await client.query(
      `${applicationSelect} ${applicationFrom} ${where}
       ORDER BY ma.created_at DESC, ma.id DESC LIMIT $${params.length + 1} OFFSET $${params.length + 2}`,
      [...params, limit, offset],
    );
    await client.query('COMMIT');
    const total = Number(count.rows[0].total);
    const totalPages = Math.ceil(total / limit);
    return res.json({ success: true, total, page, limit, totalPages, hasMore: page < totalPages, data: result.rows });
  } catch (error) {
    if (client) await client.query('ROLLBACK').catch(() => {});
    if (error.status === 400) return res.status(400).json({ success: false, message: error.message });
    return dbError(req, res, error);
  } finally {
    client?.release();
  }
};

exports.getApplicationById = async (req, res) => {
  res.set('Cache-Control', 'private, no-store');
  let applicationId;
  try {
    applicationId = queryNumber(req.params.id, undefined, 2147483647);
  } catch (error) {
    return res.status(400).json({ success: false, message: 'ID hồ sơ không hợp lệ.' });
  }
  try {
    const result = await pool.query(
      `${applicationSelect} ${applicationFrom}
       WHERE ma.id = $2 AND (ma.mentee_id = $1 OR ma.mentor_id = $1)`,
      [req.user.id, applicationId],
    );
    if (!result.rows.length)
      return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ của bạn.' });
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    return dbError(req, res, error);
  }
};

// Only the approved mentor can accept/start/reject; the mentee confirms completion.
exports.updateApplicationProgress = async (req, res) => {
  const id = idOrNull(req.params.id);
  const action = req.body?.action;
  const rules = {
    cancel: { previous: 'pending', next: 'cancelled', actor: 'mentee_id' },
    accept: { previous: 'pending', next: 'accepted', actor: 'mentor_id' },
    reject: { previous: 'pending', next: 'rejected', actor: 'mentor_id' },
    start: { previous: 'accepted', next: 'in_progress', actor: 'mentor_id' },
    complete: { previous: 'in_progress', next: 'completed', actor: 'mentee_id' }
  };
  if (!id || !Object.prototype.hasOwnProperty.call(rules, action)) {
    return res.status(400).json({ success: false, message: 'ID hoặc action không hợp lệ.' });
  }
  const rule = rules[action];
  if (rule.actor === 'mentor_id' &&
      (req.user.role !== 'mentor' || req.user.is_mentor !== true)) {
    return res.status(403).json({ success: false, message: 'Chỉ Mentor đã duyệt mới được điều khiển tiến độ.' });
  }
  try {
    const changes = [
      "status = '" + rule.next + "'",
      ...(action === 'start' ? ['mentoring_started_at = NOW()'] : []),
      ...(action === 'complete' ? ['mentoring_completed_at = NOW()'] : [])
    ];
    const result = await pool.query(
      'UPDATE mentee_applications SET ' + changes.join(', ') +
      ' WHERE id = $1 AND ' + rule.actor + ' = $2 AND status = $3 ' +
      (rule.actor === 'mentor_id'
        ? " AND EXISTS (SELECT 1 FROM mentor_verifications mv WHERE mv.user_id = $2 " +
          "AND mv.scholarship_id = mentee_applications.scholarship_id AND mv.status = 'approved') "
        : '') +
      'RETURNING id, status, mentoring_started_at, mentoring_completed_at',
      [id, req.user.id, rule.previous]
    );
    if (!result.rows.length) {
      const visible = await pool.query(
        'SELECT status FROM mentee_applications WHERE id = $1 ' +
        'AND (mentee_id = $2 OR mentor_id = $2)',
        [id, req.user.id]
      );
      if (!visible.rows.length) return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ của bạn.' });
      return res.status(409).json({ success: false, message: 'Không thể chuyển trạng thái hoặc không đúng vai trò.' });
    }
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    return dbError(req, res, error);
  }
};

exports.recordOutcome = (req, res) => {
  if (
    !idOrNull(req.body?.submission_id) ||
    !['approved', 'rejected'].includes(req.body?.decision)
  )
    return res
      .status(400)
      .json({
        success: false,
        message: 'Cần minh chứng đã gửi và quyết định xét duyệt.',
      });
  return require('./mentoringOutcomeController').reviewLegacy(req, res);
};

exports.createResponseRequest = async (req, res) => {
  const id = idOrNull(req.params.id);
  const note = requiredText(req.body?.request_note, 2000);
  if (!id || !note) {
    return res.status(400).json({ success: false, message: 'Cần application_id và request_note (1–2000 ký tự).' });
  }

  let client;
  try {
    client = await pool.connect();
    await client.query('BEGIN');
    const app = await client.query(
      'SELECT id FROM mentee_applications ' +
      "WHERE id = $1 AND mentee_id = $2 AND status = 'in_progress' FOR UPDATE",
      [id, req.user.id]
    );
    if (!app.rows.length) {
      await client.query('ROLLBACK');
      return res.status(403).json({
        success: false, message: 'Chỉ mentee đang tham gia mentoring mới gửi được yêu cầu.'
      });
    }

    const recent = await client.query(
      'SELECT COUNT(*)::int AS total FROM mentoring_response_requests ' +
      "WHERE application_id = $1 AND requested_at > NOW() - INTERVAL '1 hour'",
      [id]
    );
    if (Number(recent.rows[0].total) >= 10) {
      await client.query('ROLLBACK');
      return res.status(429).json({ success: false, message: 'Giới hạn 10 yêu cầu mỗi giờ.' });
    }

    const inserted = await client.query(
      'INSERT INTO mentoring_response_requests ' +
      '(application_id, requested_by, request_note) VALUES ($1, $2, $3) ' +
      'RETURNING id, application_id, request_note, requested_at, responded_at',
      [id, req.user.id, note]
    );
    await client.query('COMMIT');
    return res.status(201).json({
      success: true, message: 'Đã gửi yêu cầu cần phản hồi.', data: inserted.rows[0]
    });
  } catch (error) {
    if (client) {
      try { await client.query('ROLLBACK'); } catch (_) { /* connection closed */ }
    }
    return dbError(req, res, error);
  } finally {
    if (client) client.release();
  }
};

exports.listResponseRequests = async (req, res) => {
  const id = idOrNull(req.params.id);
  if (!id) return res.status(400).json({ success: false, message: 'ID hồ sơ không hợp lệ.' });
  try {
    const visible = await pool.query(
      'SELECT id FROM mentee_applications WHERE id = $1 ' +
      'AND (mentee_id = $2 OR mentor_id = $2)',
      [id, req.user.id]
    );
    if (!visible.rows.length) return res.status(404).json({ success: false, message: 'Không tìm thấy hồ sơ của bạn.' });
    const result = await pool.query(
      'SELECT id, request_note, requested_at, responded_at, response_note ' +
      'FROM mentoring_response_requests WHERE application_id = $1 ORDER BY requested_at DESC, id DESC LIMIT 100',
      [id]
    );
    return res.json({ success: true, total: result.rows.length, data: result.rows });
  } catch (error) {
    return dbError(req, res, error);
  }
};

exports.respondToRequest = async (req, res) => {
  const id = idOrNull(req.params.id);
  const note = requiredText(req.body?.response_note, 2000);
  if (!id || !note) {
    return res.status(400).json({ success: false, message: 'Cần request_id và response_note (1–2000 ký tự).' });
  }
  if (req.user.role !== 'mentor' || req.user.is_mentor !== true) {
    return res.status(403).json({ success: false, message: 'Chỉ Mentor đã duyệt mới được phản hồi.' });
  }
  try {
    const result = await pool.query(
      'UPDATE mentoring_response_requests rr ' +
      'SET responded_by = $2, responded_at = GREATEST(NOW(), rr.requested_at), response_note = $3 ' +
      'FROM mentee_applications ma ' +
      'WHERE rr.id = $1 AND rr.application_id = ma.id AND ma.mentor_id = $2 ' +
      "AND ma.status IN ('in_progress', 'completed') " +
      "AND EXISTS (SELECT 1 FROM mentor_verifications mv WHERE mv.user_id = $2 " +
      "AND mv.scholarship_id = ma.scholarship_id AND mv.status = 'approved') " +
      'AND rr.responded_at IS NULL ' +
      'RETURNING rr.id, rr.application_id, rr.requested_at, rr.responded_at, rr.response_note',
      [id, req.user.id, note]
    );
    if (!result.rows.length) {
      return res.status(409).json({
        success: false, message: 'Yêu cầu không tồn tại, đã được phản hồi hoặc không thuộc Mentor.'
      });
    }
    return res.json({ success: true, data: result.rows[0] });
  } catch (error) {
    return dbError(req, res, error);
  }
};
