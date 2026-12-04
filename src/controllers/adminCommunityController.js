const pool = require('../config/db');

function fail(status, message) {
  throw Object.assign(new Error(message), { status, publicMessage: message });
}
function id(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n < 1) fail(400, 'ID không hợp lệ.');
  return n;
}
function paging(q) {
  const page = id(q.page ?? 1),
    limit = id(q.limit ?? 20);
  if (page > 100000 || limit > 100) fail(400, 'Phân trang không hợp lệ.');
  return { page, limit, offset: (page - 1) * limit };
}
function search(value = '') {
  if (typeof value !== 'string' || value.length > 150)
    fail(400, 'Từ khóa không hợp lệ.');
  return (
    '%' +
    value
      .trim()
      .replace(/^@/, '')
      .replace(/[\\%_]/g, '\\$&') +
    '%'
  );
}
function reason(body) {
  if (
    typeof body?.reason !== 'string' ||
    !body.reason.trim() ||
    body.reason.trim().length > 1000
  )
    fail(400, 'Cần ghi lý do 1–1000 ký tự.');
  return body.reason.trim();
}
async function transaction(fn) {
  const c = await pool.connect();
  try {
    await c.query('BEGIN');
    const data = await fn(c);
    await c.query('COMMIT');
    return data;
  } catch (e) {
    await c.query('ROLLBACK').catch(() => {});
    throw e;
  } finally {
    c.release();
  }
}
async function audit(c, admin, type, target, before, after, note) {
  await c.query(
    'INSERT INTO admin_moderation_audit(admin_id,target_type,target_id,before_status,after_status,reason) VALUES($1,$2,$3,$4,$5,$6)',
    [admin, type, target, before, after, note],
  );
}
async function list(res, table, fields, filter, params, p) {
  const count = await pool.query(
    'SELECT COUNT(*)::int AS total FROM ' + table + ' ' + filter,
    params,
  );
  const rows = await pool.query(
    'SELECT ' +
      fields +
      ' FROM ' +
      table +
      ' ' +
      filter +
      ' ORDER BY ' +
      (table.startsWith('posts') ? 'p.id' : 'id') +
      ' DESC LIMIT $' +
      (params.length + 1) +
      ' OFFSET $' +
      (params.length + 2),
    [...params, p.limit, p.offset],
  );
  res.set('Cache-Control', 'no-store');
  res.json({
    success: true,
    ...p,
    total: count.rows[0].total,
    totalPages: Math.ceil(count.rows[0].total / p.limit),
    data: rows.rows,
  });
}
exports.users = async (req, res) => {
  const p = paging(req.query),
    role = req.query.role ?? '',
    status = req.query.status ?? '';
  if (
    !['', 'user', 'mentor', 'admin'].includes(role) ||
    !['', 'active', 'suspended', 'closed'].includes(status)
  )
    fail(400, 'Bộ lọc không hợp lệ.');
  await list(
    res,
    'users',
    'id,email,username,full_name,role,is_active,is_mentor,closed_at,suspension_reason,created_at',
    `WHERE (full_name ILIKE $1 OR email ILIKE $1 OR username ILIKE $1) AND ($2='' OR role=$2)
   AND ($3='' OR ($3='closed' AND closed_at IS NOT NULL) OR ($3='active' AND is_active) OR ($3='suspended' AND NOT is_active AND closed_at IS NULL))`,
    [search(req.query.search), role, status],
    p,
  );
};
exports.setUserActive = async (req, res) => {
  const target = id(req.params.id),
    note = reason(req.body),
    active = req.body.is_active;
  if (
    typeof active !== 'boolean' ||
    typeof req.body.expected_active !== 'boolean'
  )
    fail(400, 'Trạng thái không hợp lệ.');
  const data = await transaction(async (c) => {
    const u = (
      await c.query(
        'SELECT id,role,is_active,closed_at FROM users WHERE id=$1 FOR UPDATE',
        [target],
      )
    ).rows[0];
    if (!u) fail(404, 'Không tìm thấy tài khoản.');
    if (target === Number(req.user.id) || u.role === 'admin')
      fail(409, 'Tài khoản quản trị được bảo vệ; không thể khóa tại màn này.');
    if (u.closed_at) fail(409, 'Tài khoản đã đóng không thể được mở lại.');
    if (u.is_active === active) return u;
    if (u.is_active !== req.body.expected_active)
      fail(409, 'Tài khoản vừa thay đổi. Hãy tải lại trước khi thao tác.');
    const saved = (
      await c.query(
        `UPDATE users SET is_active=$2,suspension_reason=$3,token_version=token_version+1,
    reset_password_token=NULL,reset_password_expires=NULL,updated_at=NOW() WHERE id=$1 RETURNING id,is_active,role`,
        [target, active, active ? null : note],
      )
    ).rows[0];
    await audit(
      c,
      req.user.id,
      'user',
      target,
      u.is_active ? 'active' : 'suspended',
      active ? 'active' : 'suspended',
      note,
    );
    return saved;
  });
  if (!active) require('../services/socketService').disconnectUser(target);
  res.json({ success: true, data });
};
exports.posts = async (req, res) => {
  const p = paging(req.query),
    status = req.query.status ?? '';
  if (!['', 'pending', 'published', 'hidden'].includes(status))
    fail(400, 'Trạng thái bài viết không hợp lệ.');
  await list(
    res,
    'posts p JOIN users u ON u.id=p.author_id',
    'p.id,p.author_id,p.title,p.content,p.image_url,p.scholarship_id,p.moderation_status,p.moderation_reason,p.moderated_at,p.created_at,u.full_name AS author_name,u.username AS author_username,u.is_active AS author_active',
    `WHERE ($1='' OR p.moderation_status=$1) AND (p.title ILIKE $2 OR p.content ILIKE $2 OR u.username ILIKE $2)`,
    [status, search(req.query.search)],
    p,
  );
};
exports.moderatePost = async (req, res) => {
  const target = id(req.params.id),
    status = req.body?.status,
    note = reason(req.body),
    expected = req.body?.expected_status;
  if (
    !['published', 'hidden'].includes(status) ||
    !['pending', 'published', 'hidden'].includes(expected)
  )
    fail(400, 'Quyết định không hợp lệ.');
  const data = await transaction(async (c) => {
    const p = (
      await c.query(
        'SELECT p.*,u.is_active AS author_active FROM posts p JOIN users u ON u.id=p.author_id WHERE p.id=$1 FOR UPDATE OF p',
        [target],
      )
    ).rows[0];
    if (!p) fail(404, 'Không tìm thấy bài viết.');
    if (p.moderation_status === status)
      return { id: target, moderation_status: status };
    if (p.moderation_status !== expected)
      fail(409, 'Bài viết vừa được xử lý. Hãy tải lại trước khi quyết định.');
    if (status === 'published' && !p.author_active)
      fail(
        409,
        'Tác giả đã bị khóa hoặc đóng tài khoản; chưa thể công khai bài.',
      );
    if (
      status === 'published' &&
      p.scholarship_id &&
      !(
        await c.query(
          "SELECT 1 FROM scholarships WHERE id=$1 AND status='published'",
          [p.scholarship_id],
        )
      ).rows.length
    )
      fail(409, 'Học bổng gắn với bài chưa công khai.');
    await c.query(
      'UPDATE posts SET moderation_status=$2,moderation_reason=$3,moderated_by=$4,moderated_at=NOW() WHERE id=$1',
      [target, status, note, req.user.id],
    );
    await audit(
      c,
      req.user.id,
      'post',
      target,
      p.moderation_status,
      status,
      note,
    );
    await c.query(
      `INSERT INTO notifications(user_id,title,content,type,reference_id)
   SELECT id,'Kết quả kiểm duyệt bài viết','Mở Bài viết của tôi để xem trạng thái và lý do.','community',$2 FROM users WHERE id=$1 AND is_active`,
      [p.author_id, target],
    );
    if (status === 'published' && p.moderation_status === 'pending')
      await c.query(
        `INSERT INTO notifications(user_id,title,content,type,reference_id)
   SELECT DISTINCT pm.user_id,'Bạn được nhắc tên trong bài viết','Mở bài viết để xem nội dung.','post_mention',pm.post_id
   FROM post_mentions pm JOIN users u ON u.id=pm.user_id WHERE pm.post_id=$1 AND pm.user_id<>$2 AND u.is_active`,
        [target, p.author_id],
      );
    return { id: target, moderation_status: status };
  });
  res.json({ success: true, data });
};
exports.audit = async (req, res) => {
  const p = paging(req.query),
    type = req.query.target_type ?? '',
    target = req.query.target_id == null ? null : id(req.query.target_id);
  if (!['', 'user', 'post'].includes(type))
    fail(400, 'Đối tượng không hợp lệ.');
  await list(
    res,
    'admin_moderation_audit',
    'id,admin_id,target_type,target_id,before_status,after_status,reason,created_at',
    "WHERE ($1='' OR target_type=$1) AND ($2::int IS NULL OR target_id=$2)",
    [type, target],
    p,
  );
};
