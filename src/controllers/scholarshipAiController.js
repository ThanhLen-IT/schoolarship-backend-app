const { createAiReviewService } = require('../services/scholarshipAiReviewService');
const { aiError, FIELDS } = require('../utils/scholarshipAiOutput');
const service = createAiReviewService({ db: require('../config/db') });

function parseIds(values, max = 100) {
  if (!Array.isArray(values) || values.length > max || values.some(id => !/^[1-9]\d*$/.test(String(id)) || !Number.isSafeInteger(Number(id)) || Number(id) > 2147483647)) {
    throw aiError('AI_INVALID_IDS', `Danh sách ID không hợp lệ (tối đa ${max} học bổng).`);
  }
  return [...new Set(values.map(Number))];
}

function fail(error, req, res) {
  req.logError?.(error);
  if (error.code === '42P01') return res.status(503).json({ success: false, message: 'Chưa cập nhật bảng AI. Chạy npm run migrate:mobile trên backend.' });
  const known = typeof error.code === 'string' && error.code.startsWith('AI_');
  return res.status(known ? error.status : 500).json({
    success: false, message: known ? error.publicMessage : 'Không thể xử lý kiểm duyệt AI.',
  });
}

exports.status = async (req, res) => {
  try { res.json({ success: true, data: await service.status() }); }
  catch (error) { fail(error, req, res); }
};
exports.list = async (req, res) => {
  try {
    const ids = parseIds(req.query.scholarship_ids ? String(req.query.scholarship_ids).split(',') : []);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: await service.latest(ids) });
  } catch (error) { fail(error, req, res); }
};
exports.enqueue = async (req, res) => {
  try {
    const ids = parseIds(req.params.id ? [req.params.id] : req.body?.scholarship_ids);
    if (!ids.length) throw aiError('AI_INVALID_IDS', 'Chọn ít nhất một học bổng.');
    const data = await service.enqueueTracked(ids, req.user.id);
    res.status(data.reviews.length ? 202 : 422).json({
      success: data.reviews.length > 0,
      message: data.reviews.length ? 'Đã đưa bài vào hàng đợi hoặc dùng lại kết quả AI đã có.' : 'Không có bài đủ điều kiện để phân tích AI.', data,
    });
  } catch (error) { fail(error, req, res); }
};
exports.enqueueFiltered = async (req, res) => {
  try {
    const data = await service.enqueueFiltered({
      filters: req.body?.filters, limit: req.body?.limit, adminId: req.user.id,
    });
    res.status(data.reviews.length ? 202 : 200).json({ success: true,
      message: data.matched ? 'Đã xử lý các bài khớp bộ lọc.' : 'Không có bài chờ duyệt khớp bộ lọc AI.', data });
  } catch (error) { fail(error, req, res); }
};
exports.latest = async (req, res) => {
  try {
    const [id] = parseIds([req.params.id]);
    res.set('Cache-Control', 'no-store');
    res.json({ success: true, data: (await service.latest([id]))[0] || null });
  } catch (error) { fail(error, req, res); }
};
exports.apply = async (req, res) => {
  try {
    const [id] = parseIds([req.params.id]);
    const { review_id: reviewId, fields } = req.body || {};
    if (!/^[1-9]\d*$/.test(String(reviewId)) || !Array.isArray(fields) || !fields.length ||
        fields.length > FIELDS.length || new Set(fields).size !== fields.length || fields.some(field => !FIELDS.includes(field))) {
      throw aiError('AI_INVALID_SELECTION', 'Chọn các trường AI hợp lệ cần áp dụng.');
    }
    res.json({ success: true, message: 'Đã áp dụng các trường được chọn. Học bổng vẫn chờ duyệt.',
      data: await service.apply({ scholarshipId: id, reviewId, fields, adminId: req.user.id }) });
  } catch (error) { fail(error, req, res); }
};
exports.startWorker = service.startWorker;

exports.batches = async (req,res) => {
  try { res.set('Cache-Control','no-store'); res.json({ success:true, data:await service.batches(req.user.id) }); }
  catch(error) { fail(error,req,res); }
};
