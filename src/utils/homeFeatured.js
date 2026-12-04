function normalizeHomeSlot(value) {
  if (value === null || value === '') return null;
  if (!['number','string'].includes(typeof value) || !/^[1-5]$/.test(String(value)))
    throw Object.assign(new Error('home_featured_order phải là vị trí 1–5 hoặc null.'), {status:400});
  return Number(value);
}
function respondHomeError(res, error) {
  if (error.constraint === 'scholarships_home_featured_slot_unique') {
    res.status(409).json({success:false,code:'HOME_BANNER_SLOT_OCCUPIED',message:'Vị trí banner đã có học bổng khác. Lọc Banner Home để gỡ bài cũ hoặc chọn vị trí khác.'});
    return true;
  }
  if (['scholarships_home_featured_order_range','scholarships_home_featured_eligibility'].includes(error.constraint)) {
    res.status(400).json({success:false,code:'HOME_BANNER_INELIGIBLE',message:'Chọn vị trí 1–5 cho bài đã duyệt, có hạn nộp và còn hạn.'});
    return true;
  }
  return false;
}
module.exports={normalizeHomeSlot,respondHomeError};
