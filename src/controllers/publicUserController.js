const pool = require('../config/db');
const { normalizeUsername } = require('../utils/userProfileValidation');

// Public profile fields only. Never return email, password hashes or reset tokens.
const fields = 'id, username, full_name, avatar_url, university, major, bio, skills, role, is_mentor, experience_role, experience_organization';

exports.search = async (req, res) => {
  const { q = '', page = '1', limit = '20' } = req.query;
  const pageNumber = Number(page), pageSize = Number(limit);
  if (typeof q !== 'string' || q.length > 100 ||
      !Number.isSafeInteger(pageNumber) || pageNumber < 1 || pageNumber > 100000 ||
      !Number.isSafeInteger(pageSize) || pageSize < 1 || pageSize > 20) {
    return res.status(400).json({ success: false, message: 'Từ khóa hoặc phân trang không hợp lệ.' });
  }
  const query = q.trim().replace(/^@/, '');
  const handleOnly = q.trim().startsWith('@');
  const params = [query.replace(/[\\%_]/g, '\\$&') + '%'];
  const filter = " FROM users WHERE is_active = TRUE AND username IS NOT NULL AND (username ILIKE $1" +
    (handleOnly ? ')' : ' OR full_name ILIKE $1)');
  if (query.length < 2) {
    return res.json({ success: true, page: pageNumber, limit: pageSize, total: 0, totalPages: 0, data: [] });
  }
  try {
    const count = await pool.query('SELECT COUNT(*)::int AS total' + filter, params);
    const result = await pool.query('SELECT ' + fields + filter +
      ' ORDER BY username, id LIMIT $2 OFFSET $3', [...params, pageSize, (pageNumber - 1) * pageSize]);
    const total = count.rows[0].total;
    return res.json({ success: true, page: pageNumber, limit: pageSize, total,
      totalPages: Math.ceil(total / pageSize), data: result.rows });
  } catch (error) {
    req.logError?.(error);
    return res.status(500).json({ success: false, message: 'Không thể tìm người dùng.' });
  }
};

async function profile(req, res, column, value) {
  try {
    const result = await pool.query('SELECT ' + fields + ' FROM users WHERE ' + column +
      ' = $1 AND is_active = TRUE', [value]);
    if (!result.rows.length) return res.status(404).json({ success: false, message: 'Không tìm thấy người dùng.' });
    const state = await pool.query(`SELECT
      (SELECT COUNT(*)::int FROM user_follows f JOIN users u ON u.id=f.follower_id WHERE f.followed_id=$1 AND u.is_active) AS follower_count,
      (SELECT COUNT(*)::int FROM user_follows f JOIN users u ON u.id=f.followed_id WHERE f.follower_id=$1 AND u.is_active) AS following_count,
      (SELECT COUNT(*)::int FROM posts p LEFT JOIN scholarships s ON s.id=p.scholarship_id WHERE p.author_id=$1 AND p.moderation_status='published' AND (p.scholarship_id IS NULL OR s.status='published')) AS post_count,
      EXISTS(SELECT 1 FROM user_follows WHERE follower_id=$2 AND followed_id=$1) AS is_following`, [result.rows[0].id, req.user.id]);
    res.set('Cache-Control','private, no-store');
    return res.json({ success: true, data: {...result.rows[0],...state.rows[0]} });
  } catch (error) {
    req.logError?.(error);
    return res.status(500).json({ success: false, message: 'Không thể tải hồ sơ.' });
  }
}
exports.byUsername = (req, res) => {
  let username;
  try { username = normalizeUsername(req.params.username); }
  catch (error) { return res.status(400).json({ success: false, message: error.message }); }
  return profile(req, res, 'username', username);
};
exports.byId = (req, res) => {
  const id = Number(req.params.id);
  if (!Number.isSafeInteger(id) || id < 1) return res.status(400).json({ success: false, message: 'ID không hợp lệ.' });
  return profile(req, res, 'id', id);
};
