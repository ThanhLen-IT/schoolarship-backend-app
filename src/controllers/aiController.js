const pool = require('../config/db');
const { normalizeStudyLevels } = require('../utils/scholarshipContent');
const { generateScholarshipRecommendations } = require('../services/aiService');

exports.recommendScholarships = async (req, res) => {
  const input = req.method === 'GET' ? req.query : req.body;
  const limit = input?.limit === undefined ? 5 : Number(input.limit);
  if (!Number.isSafeInteger(limit) || limit < 1 || limit > 10)
    return res.status(400).json({ success: false, message: 'limit phải là số nguyên từ 1 đến 10.' });
  try {
    const user = (await pool.query('SELECT id,major,skills,bio FROM users WHERE id=$1', [req.user.id])).rows[0];
    if (!user) return res.status(404).json({ success: false, message: 'Không tìm thấy tài khoản.' });
    const profile = { major: user.major || null, skills: user.skills || [], study_level: null, target_country: null, gpa: null };
    for (const field of ['major', 'target_country']) {
      if (input?.[field] !== undefined) {
        if (typeof input[field] !== 'string' || input[field].trim().length > 150)
          return res.status(400).json({ success: false, message: field + ' không hợp lệ.' });
        profile[field] = input[field].trim() || null;
      }
    }
    if (input?.study_level !== undefined) {
      let levels;
      try { levels = normalizeStudyLevels(input.study_level); } catch {
        return res.status(400).json({ success: false, message: 'Bậc học không hợp lệ.' });
      }
      if (levels.length !== 1) return res.status(400).json({ success: false, message: 'Chỉ chọn một bậc học.' });
      profile.study_level = levels[0] === 'unknown' || levels[0] === 'all' ? null : levels[0];
    }
    if (input?.skills !== undefined) {
      const skills = typeof input.skills === 'string' ? input.skills.split(',').map(s => s.trim()).filter(Boolean) : input.skills;
      if (!Array.isArray(skills) || skills.length > 30 || skills.some(s => typeof s !== 'string' || s.length > 80))
        return res.status(400).json({ success: false, message: 'Kỹ năng không hợp lệ.' });
      profile.skills = skills;
    }
    if (input?.gpa !== undefined && input.gpa !== null) {
      const gpa = Number(input.gpa);
      if (!['number', 'string'].includes(typeof input.gpa) || !Number.isFinite(gpa) || gpa < 0 || gpa > 10 || String(input.gpa).trim() === '')
        return res.status(400).json({ success: false, message: 'GPA phải nằm trong khoảng 0–10.' });
      profile.gpa = gpa;
    }
    const schools = await pool.query(`SELECT id,title,country,study_levels,deadline,description,requirements,majors,official_url,status
      FROM scholarships WHERE status='published' AND (deadline IS NULL OR deadline::date >= (NOW() AT TIME ZONE 'Asia/Ho_Chi_Minh')::date)
      ORDER BY created_at DESC,id DESC LIMIT 200`);
    const result = await generateScholarshipRecommendations(profile, schools.rows, limit, { userId: req.user.id });
    res.json({ success: true, engine: result.engine, model: result.model, fallback_reason: result.fallback_reason,
      profile_used: profile, total: result.data.length, data: result.data });
  } catch (error) {
    req.logError?.(error);
    res.status(500).json({ success: false, message: 'Không thể tạo gợi ý học bổng.' });
  }
};
