const { normalizeOfficialUrl } = require('../utils/officialUrl');
const { normalizeScholarshipCycle } = require('../utils/scholarshipCycle');

async function findDuplicates(db, { officialUrl, cycle, id = null }) {
  const url = normalizeOfficialUrl(officialUrl);
  if (!url) return [];
  const edition = normalizeScholarshipCycle(cycle);
  return (await db.query(`SELECT id, title, status, official_url, scholarship_cycle,
    CASE WHEN scholarship_cycle IS NOT NULL AND scholarship_cycle=$2 THEN 'duplicate' ELSE 'review' END AS duplicate_kind
    FROM scholarships WHERE official_url_key=public.scholarship_url_key($1)
      AND ($3::int IS NULL OR id<>$3)
      AND ((scholarship_cycle IS NOT NULL AND scholarship_cycle=$2)
        OR (status IN ('pending','published') AND (scholarship_cycle IS NULL OR $2::text IS NULL)))
    ORDER BY id LIMIT 30`, [url, edition, id])).rows;
}

async function duplicateError(db, error, context = {}) {
  if (error.code === 'SCHOLARSHIP_OFFICIAL_URL_REQUIRED' || error.constraint === 'scholarship_official_url_required')
    return Object.assign(new Error('Cần bổ sung link trang thông báo chính thức của học bổng trước khi công khai; không dùng link form hoặc bài tổng hợp.'),
      {code:'SCHOLARSHIP_OFFICIAL_URL_REQUIRED',publicMessage:'Cần bổ sung link trang thông báo chính thức của học bổng trước khi công khai; không dùng link form hoặc bài tổng hợp.',status:422});
  if (error.code === 'INVALID_OFFICIAL_URL') return Object.assign(error,{publicMessage:error.message,status:400});
  const exact = error.code === '23505' && error.constraint === 'uq_scholarships_official_cycle';
  const review = error.constraint === 'scholarship_duplicate_review_required';
  if (!exact && !review) return null;
  let duplicates = [];
  try {
    if (context.id && (context.officialUrl === undefined || context.cycle === undefined)) {
      const row = (await db.query('SELECT official_url, scholarship_cycle FROM scholarships WHERE id=$1', [context.id])).rows[0];
      if (row) context = { ...context, officialUrl: context.officialUrl === undefined ? row.official_url : context.officialUrl,
        cycle: context.cycle === undefined ? row.scholarship_cycle : context.cycle };
    }
    duplicates = await findDuplicates(db, context);
  } catch { /* The database constraint still blocks the write if lookup fails. */ }
  const message = exact ? 'Đã có học bổng cùng trang chính thức và cùng đợt/năm. Không tạo hoặc ghi đè bản trùng.'
    : 'Cùng trang chính thức nhưng chưa rõ đợt/năm. Xác nhận đợt hoặc xử lý bài nghi trùng trước khi công khai.';
  const detail = duplicates.length ? ' Bài cần đối chiếu: ' + duplicates.map(row => '#' + row.id + ' — ' + row.title.slice(0, 80)).join('; ') : '';
  return Object.assign(new Error(message + detail), { code: exact ? 'SCHOLARSHIP_DUPLICATE' : 'SCHOLARSHIP_DUPLICATE_REVIEW',
    publicMessage: message + detail, status: 409, duplicates });
}

async function respondDuplicate(res, db, error, context) {
  const failure = await duplicateError(db, error, context);
  if (!failure) return false;
  res.status(failure.status || 409).json({ success: false, code: failure.code, message: failure.publicMessage, duplicates: failure.duplicates });
  return true;
}

module.exports = { findDuplicates, duplicateError, respondDuplicate };
