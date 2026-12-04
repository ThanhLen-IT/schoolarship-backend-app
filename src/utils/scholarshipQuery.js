const {canonical,fold}=require('./scholarshipTaxonomy');
const { availabilityCondition } = require('./scholarshipLifecycle');
const ALLOWED_STATUSES = ["pending", "published", "rejected", "archived"];

const ALLOWED_STUDY_LEVELS = [
  "bachelor",
  "master",
  "doctoral",
  "all",
  "other",
  "unknown",
];

// Chuẩn hóa chuỗi
function normalizeText(value) {
  if (value === undefined || value === null) {
    return null;
  }

  const result = String(value).trim();
  return result === "" ? null : result;
}

// Kiểm tra ngày theo định dạng YYYY-MM-DD
function isValidDate(value) {
  if (value === null || value === undefined || value === "") {
    return true;
  }

  if (typeof value !== "string") {
    return false;
  }

  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) {
    return false;
  }

  const date = new Date(`${value}T00:00:00.000Z`);

  return (
    !Number.isNaN(date.getTime()) && date.toISOString().slice(0, 10) === value
  );
}

function buildFilters(queryParams, publicOnly = false) {
  const conditions = [];
  const params = [];

  function addCondition(sql, value) {
    params.push(value);
    conditions.push(sql.replace("?", `$${params.length}`));
  }

  // Mobile App chỉ được xem học bổng đã công khai
  if (publicOnly) {
    conditions.push(`status = 'published'`);
  } else if (queryParams.status) {
    const status = String(queryParams.status).trim();

    if (!ALLOWED_STATUSES.includes(status)) {
      throw new Error("Trạng thái học bổng không hợp lệ.");
    }

    addCondition("status = ?", status);
  }

  const availability = queryParams.availability || (publicOnly ? 'active' : 'all');
  const deadlineFilter = availabilityCondition(availability);
  if (deadlineFilter) conditions.push(deadlineFilter);

  // Tìm kiếm theo tên học bổng hoặc tổ chức
  const search = normalizeText(queryParams.search);

  if (search) {
    params.push(`%${fold(search)}%`);

    conditions.push(
      `(scholarship_fold(title) ILIKE $${params.length}
              OR scholarship_fold(organization) ILIKE $${params.length})`,
    );
  }

  // Admin filtering uses the same normalized source names as /sources.
  if (!publicOnly) {
    const source = normalizeText(queryParams.source_name);
    if (source) addCondition("BTRIM(source_name) = ?", source);
  }

  // Lọc theo châu lục
  const continent = normalizeText(queryParams.continent);

  if (continent) {
    addCondition("scholarship_fold(scholarship_filter_value('continent',continent)) = ?", fold(canonical('continent',continent)));
  }

  // Lọc theo quốc gia
  const country = normalizeText(queryParams.country);

  if (country) {
    addCondition("scholarship_fold(scholarship_filter_value('country',country)) = ?", fold(canonical('country',country)));
  }

  // Lọc theo loại học bổng
  const type = normalizeText(queryParams.type);

  if (type) {
    addCondition("CASE WHEN scholarship_filter_value('type',type) IN ('full','partial','tuition','other','unknown') THEN scholarship_filter_value('type',type) ELSE 'unknown' END = ?", canonical('type',type,{strict:true}));
  }

  const program = normalizeText(queryParams.program_type);
  if(program) addCondition("COALESCE(program_type,'unknown') = ?", canonical('program_type',program,{strict:true}));

  // Lọc theo bậc học
  const rawLevel = normalizeText(queryParams.study_level);
  const studyLevel = rawLevel ? require('./scholarshipContent').normalizeStudyLevels([rawLevel])[0] : null;

  if (studyLevel) {
    if (!ALLOWED_STUDY_LEVELS.includes(studyLevel.toLowerCase())) {
      throw new Error("Bậc học không hợp lệ.");
    }

    addCondition(
      `(? = ANY(COALESCE(study_levels, ARRAY[]::TEXT[])) OR 'all' = ANY(COALESCE(study_levels, ARRAY[]::TEXT[])))`,
      studyLevel.toLowerCase(),
    );
  }

  // Deadline interval for the mobile app. Date-only values avoid timezone ambiguity.
  const deadlineFrom = queryParams.deadline_from;
  const deadlineTo = queryParams.deadline_to;

  if (deadlineFrom !== undefined && deadlineFrom !== null && deadlineFrom !== "" &&
      !isValidDate(deadlineFrom)) {
    throw new Error("deadline_from không hợp lệ. Dùng YYYY-MM-DD.");
  }
  if (deadlineTo !== undefined && deadlineTo !== null && deadlineTo !== "" &&
      !isValidDate(deadlineTo)) {
    throw new Error("deadline_to không hợp lệ. Dùng YYYY-MM-DD.");
  }
  if (deadlineFrom && deadlineTo && deadlineFrom > deadlineTo) {
    throw new Error("Khoảng deadline không hợp lệ: deadline_from phải trước hoặc bằng deadline_to.");
  }
  if (deadlineFrom) addCondition("deadline >= ?", deadlineFrom);
  if (deadlineTo) addCondition("deadline <= ?", deadlineTo);

  // Lọc theo ngành học
  const major = normalizeText(queryParams.major);

  if (major) {
    addCondition(`EXISTS(SELECT 1 FROM unnest(COALESCE(majors, ARRAY[]::TEXT[])) m WHERE scholarship_fold(scholarship_filter_value('major',m)) IN (?, 'all_fields'))`, fold(require('./scholarshipMajors').canonicalMajor(major)));
  }

  if (!publicOnly && queryParams.home_featured) {
    if (!['true','false'].includes(queryParams.home_featured)) throw new Error('Bộ lọc banner không hợp lệ.');
    conditions.push('home_featured_order IS '+(queryParams.home_featured==='true'?'NOT ':'')+'NULL');
  }

  // Admin can focus on exceptions across the entire result set, not only a page.
  if (!publicOnly && queryParams.ai_filter) {
    const predicates = {
      active: "ai.status IN ('queued', 'running')",
      needs_review: "ai.status = 'completed' AND ai.result->>'needs_review' = 'true'",
      ready: "ai.status = 'completed' AND ai.result->>'needs_review' = 'false'",
      failed: "ai.status IN ('failed', 'stale')",
      applied: "ai.status = 'applied'",
    };
    if (queryParams.ai_filter === 'unprocessed') {
      conditions.push('NOT EXISTS (SELECT 1 FROM scholarship_ai_reviews ai WHERE ai.scholarship_id = scholarships.id)');
    } else if (Object.prototype.hasOwnProperty.call(predicates, queryParams.ai_filter)) {
      conditions.push(`EXISTS (SELECT 1 FROM scholarship_ai_reviews ai
        WHERE ai.scholarship_id = scholarships.id
        AND ai.id = (SELECT MAX(latest.id) FROM scholarship_ai_reviews latest WHERE latest.scholarship_id = scholarships.id)
        AND (${predicates[queryParams.ai_filter]}))`);
    } else {
      throw new Error('Bộ lọc AI không hợp lệ.');
    }
  }

  const whereClause =
    conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";

  return {
    whereClause,
    params,
  };
}

// Chỉ cho phép các kiểu sắp xếp được định nghĩa sẵn
function getSortQuery(sort) {
  switch (sort) {
    case "deadline_asc":
      return "deadline ASC NULLS LAST, created_at DESC, id DESC";

    case "deadline_desc":
      return "deadline DESC NULLS LAST, created_at DESC, id DESC";

    case "created_at_asc":
      return "created_at ASC, id ASC";

    case "title_asc":
      return "title ASC, id ASC";

    case "title_desc":
      return "title DESC, id DESC";

    default:
      return "created_at DESC, id DESC";
  }
}

module.exports = { buildFilters, getSortQuery, normalizeText, isValidDate };
