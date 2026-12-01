const pool = require('../config/db');
const { generateScholarshipRecommendations } = require('../services/aiService');

exports.recommendScholarships = async (req, res) => {
  try {
    const userId = req.user.id;
    const limit = Math.min(10, Math.max(1, Number(req.body?.limit || req.query?.limit || 5)));

    const userRes = await pool.query('SELECT * FROM users WHERE id = $1', [userId]);
    if (!userRes.rows.length) {
      return res.status(404).json({ success: false, message: 'Không tìm thấy thông tin người dùng.' });
    }

    const rawUser = userRes.rows[0];
    const userProfile = {
      full_name: rawUser.full_name,
      university: rawUser.university || null,
      major: req.body?.major || rawUser.major || rawUser.field_of_study || null,
      gpa: req.body?.gpa || rawUser.gpa || null,
      study_level: req.body?.study_level || rawUser.study_level || null,
      skills: req.body?.skills || rawUser.skills || rawUser.bio || null,
      target_country: req.body?.target_country || rawUser.target_country || null
    };

    const schRes = await pool.query(
      "SELECT * FROM scholarships WHERE status = 'published' ORDER BY created_at DESC LIMIT 30"
    );

    const recommendations = await generateScholarshipRecommendations(
      userProfile,
      schRes.rows,
      limit
    );

    return res.json({
      success: true,
      engine: process.env.GEMINI_API_KEY ? 'gemini-ai' : 'smart-matching',
      profile_used: userProfile,
      total: recommendations.length,
      data: recommendations
    });
  } catch (error) {
    req.logError?.(error);
    return res.status(500).json({
      success: false,
      message: 'Lỗi hệ thống khi tạo gợi ý học bổng bằng AI.'
    });
  }
};