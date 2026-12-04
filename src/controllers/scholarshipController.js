const {normalizeHomeSlot,respondHomeError}=require('../utils/homeFeatured');
const {TODAY_SQL}=require('../utils/scholarshipLifecycle');
const {canonical}=require('../utils/scholarshipTaxonomy');
const pool = require("../config/db");
const { normalizeOfficialUrl } = require("../utils/officialUrl");
const { normalizeScholarshipCycle } = require('../utils/scholarshipCycle');
const { findDuplicates, respondDuplicate } = require('../services/scholarshipDuplicateService');
const { toPublicScholarship } = require("../utils/publicScholarship");
const { normalizeStudyLevels: normalizeCanonicalStudyLevels, sanitizeScholarshipHtml } = require("../utils/scholarshipContent");
const { approvePendingScholarship, rejectPendingScholarship } = require("../services/scholarshipApprovalService");

// ======================================================
// CẤU HÌNH
// ======================================================

const { buildFilters, getSortQuery, normalizeText, isValidDate } = require('../utils/scholarshipQuery');

// Giới hạn phân trang
function getPagination(query) {
  const rawPage = Number.parseInt(query.page, 10);
  const rawLimit = Number.parseInt(query.limit, 10);

  const page = Number.isInteger(rawPage) && rawPage > 0 ? rawPage : 1;

  const limit =
    Number.isInteger(rawLimit) && rawLimit > 0 ? Math.min(rawLimit, 100) : 10;

  return {
    page,
    limit,
    offset: (page - 1) * limit,
  };
}

// Chuẩn hóa mảng study_levels
function normalizeStudyLevels(value) {
  return normalizeCanonicalStudyLevels(value);
}

// Chuẩn hóa mảng majors
function normalizeMajors(value) {
  return require('../utils/scholarshipMajors').normalizeMajors(value);
}

// Kiểm tra ID
function isValidId(id) {
  return /^\d+$/.test(String(id)) && Number.isSafeInteger(Number(id)) && Number(id) > 0;
}

// Distinguish missing scholarships (404) from invalid lifecycle transitions (409).
async function statusChangeConflict(id, res, action) {
  const result = await pool.query(
    'SELECT id, status FROM scholarships WHERE id = $1',
    [id],
  );
  if (result.rows.length === 0) {
    return res.status(404).json({
      success: false,
      message: 'Không tìm thấy học bổng.',
    });
  }
  return res.status(409).json({
    success: false,
    message: `Không thể ${action} học bổng ở trạng thái "${result.rows[0].status}".`,
  });
}

// ======================================================
// TẠO ĐIỀU KIỆN LỌC DÙNG CHUNG
// ======================================================

// ======================================================
// 1. MOBILE APP - LẤY DANH SÁCH HỌC BỔNG ĐÃ CÔNG KHAI
// GET /api/scholarships
// ======================================================

exports.getFeaturedScholarships = async (req, res) => {
  try {
    const result=await pool.query(`SELECT * FROM scholarships WHERE home_featured_order IS NOT NULL
      AND status='published' AND deadline>=${TODAY_SQL} ORDER BY home_featured_order,id LIMIT 5`);
    res.set('Cache-Control','no-store');
    res.json({success:true,data:result.rows.map(toPublicScholarship)});
  } catch(error) {
    req.logError?.(error);
    res.status(500).json({success:false,message:'Không thể tải học bổng nổi bật.'});
  }
};

exports.getScholarships = async (req, res) => {
  try {
    const { page, limit, offset } = getPagination(req.query);

    const { whereClause, params } = buildFilters(req.query, true);

    const sortQuery = getSortQuery(req.query.sort);

    // Lấy danh sách học bổng
    const dataParams = [...params];

    dataParams.push(limit);
    const limitParam = `$${dataParams.length}`;

    dataParams.push(offset);
    const offsetParam = `$${dataParams.length}`;

    const dataQuery = `
            SELECT *
            FROM scholarships
            ${whereClause}
            ORDER BY ${sortQuery}
            LIMIT ${limitParam}
            OFFSET ${offsetParam}
        `;

    // Đếm tổng số học bổng thỏa điều kiện
    const countQuery = `
            SELECT COUNT(*) AS total
            FROM scholarships
            ${whereClause}
        `;

    const [dataResult, countResult] = await Promise.all([
      pool.query(dataQuery, dataParams),
      pool.query(countQuery, params),
    ]);

    const total = Number(countResult.rows[0].total);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data: dataResult.rows.map(toPublicScholarship),
    });
  } catch (err) {
    req.logError?.(err);
    if (err.status === 400 || err.message?.includes("không hợp lệ")) {
      return res.status(400).json({ success: false, message: err.message });
    }

    return res.status(500).json({
      success: false,
      message: "Không thể lấy danh sách học bổng.",
    });
  }
};

// ======================================================
// 2. MOBILE APP - XEM CHI TIẾT HỌC BỔNG ĐÃ CÔNG KHAI
// GET /api/scholarships/:id
// ======================================================

exports.getScholarshipById = async (req, res) => {
  const { id } = req.params;

  if (!isValidId(id)) {
    return res.status(400).json({
      success: false,
      message: "ID học bổng không hợp lệ.",
    });
  }

  try {
    const result = await pool.query(
      `SELECT *
             FROM scholarships
             WHERE id = $1 AND status = 'published'`,
      [id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Không tìm thấy học bổng đã công khai này.",
      });
    }

    return res.status(200).json({
      success: true,
      data: toPublicScholarship(result.rows[0]),
    });
  } catch (err) {
    req.logError?.(err);

    return res.status(500).json({
      success: false,
      message: "Không thể lấy chi tiết học bổng.",
    });
  }
};

// ======================================================
// 3. ADMIN - LẤY DANH SÁCH HỌC BỔNG
// GET /api/admin/scholarships
// ======================================================

exports.getAdminScholarshipSources = async (req, res) => {
  try {
    const result = await pool.query(`SELECT BTRIM(source_name) AS source_name, COUNT(*)::int AS count
      FROM scholarships WHERE NULLIF(BTRIM(source_name), '') IS NOT NULL
      GROUP BY BTRIM(source_name) ORDER BY BTRIM(source_name)`);
    res.json({ success: true, data: result.rows });
  } catch (error) {
    req.logError?.(error);
    res.status(500).json({ success: false, message: 'Không thể lấy danh sách nguồn học bổng.' });
  }
};

exports.getAdminScholarships = async (req, res) => {
  try {
    const { page, limit, offset } = getPagination(req.query);

    const { whereClause, params } = buildFilters(req.query, false);

    const sortQuery = getSortQuery(req.query.sort);

    const dataParams = [...params];

    dataParams.push(limit);
    const limitParam = `$${dataParams.length}`;

    dataParams.push(offset);
    const offsetParam = `$${dataParams.length}`;

    const dataQuery = `
            SELECT *
            FROM scholarships
            ${whereClause}
            ORDER BY ${sortQuery}
            LIMIT ${limitParam}
            OFFSET ${offsetParam}
        `;

    const countQuery = `
            SELECT COUNT(*) AS total
            FROM scholarships
            ${whereClause}
        `;

    const [dataResult, countResult] = await Promise.all([
      pool.query(dataQuery, dataParams),
      pool.query(countQuery, params),
    ]);

    const total = Number(countResult.rows[0].total);

    return res.status(200).json({
      success: true,
      page,
      limit,
      total,
      totalPages: Math.ceil(total / limit),
      data: dataResult.rows.map(row => ({...row, ...require('../utils/scholarshipLifecycle').lifecycle(row)})),
    });
  } catch (err) {
    req.logError?.(err);

    if (err.message.includes("không hợp lệ")) {
      return res.status(400).json({
        success: false,
        message: err.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Không thể lấy danh sách học bổng.",
    });
  }
};

// ======================================================
// 4. ADMIN - XEM CHI TIẾT MỌI HỌC BỔNG
// GET /api/admin/scholarships/:id
// ======================================================

exports.getAdminScholarshipById = async (req, res) => {
  const { id } = req.params;

  if (!isValidId(id)) {
    return res.status(400).json({
      success: false,
      message: "ID học bổng không hợp lệ.",
    });
  }

  try {
    const result = await pool.query(
      `SELECT *
             FROM scholarships
             WHERE id = $1`,
      [id],
    );

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Không tìm thấy học bổng.",
      });
    }

    return res.status(200).json({
      success: true,
      data: { ...result.rows[0], ...require('../utils/scholarshipLifecycle').lifecycle(result.rows[0]) },
    });
  } catch (err) {
    req.logError?.(err);

    return res.status(500).json({
      success: false,
      message: "Không thể lấy chi tiết học bổng.",
    });
  }
};

// ======================================================
// 5. ADMIN - TẠO HỌC BỔNG
// POST /api/admin/scholarships
// Mặc định tạo ở trạng thái pending
// ======================================================

exports.createScholarship = async (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'application_link')) {
    return res.status(400).json({ success: false, message: 'Dùng official_url cho trang chính thức học bổng; application_link đã được thay thế.' });
  }
  const {
    title,
    organization,
    country,
    continent,
    type,
    deadline,
    description,
    requirements,
    benefits,
    official_url,
    scholarship_cycle,
    image_url,
    study_levels,
    majors,
    source_url,
    source_name,
    content_html,
  } = req.body;

  if (!normalizeText(title)) {
    return res.status(400).json({
      success: false,
      message: "Tên học bổng không được để trống.",
    });
  }

  if (!isValidDate(deadline)) {
    return res.status(400).json({
      success: false,
      message: "Hạn nộp phải có định dạng YYYY-MM-DD hợp lệ.",
    });
  }

  if (String(title).trim().length > 255) {
    return res.status(400).json({
      success: false,
      message: "Tên học bổng không được vượt quá 255 ký tự.",
    });
  }

  if (organization && String(organization).trim().length > 255) {
    return res.status(400).json({
      success: false,
      message: "Tên tổ chức không được vượt quá 255 ký tự.",
    });
  }

  try {
    if (req.body.home_featured_order !== undefined && normalizeHomeSlot(req.body.home_featured_order) !== null)
      throw Object.assign(new Error('Duyệt học bổng trước khi chọn vị trí banner Home.'), {status:400});
    const normalizedStudyLevels =
      study_levels === undefined
        ? ["unknown"]
        : normalizeStudyLevels(study_levels);

    const normalizedMajors =
      majors === undefined ? null : normalizeMajors(majors);

    const result = await pool.query(
      `INSERT INTO scholarships (
                title,
                organization,
                country,
                continent,
                type,
                deadline,
                description,
                requirements,
                benefits,
                official_url,
                image_url,
                study_levels,
                majors,
                source_url,
                source_name,
                content_html,
                scholarship_cycle,
                program_type,
                status,
                created_at,
                updated_at
            )
            VALUES (
                $1, $2, $3, $4, $5, $6, $7, $8, $9,
                $10, $11, $12, $13, $14, $15, $16, $17, $18,
                'pending', CURRENT_TIMESTAMP, CURRENT_TIMESTAMP
            )
            RETURNING *`,
      [
        String(title).trim(),
        normalizeText(organization),
        canonical("country",country),
        canonical("continent",continent),
        canonical("type",type,{strict:true}),
        deadline || null,
        normalizeText(description),
        normalizeText(requirements),
        normalizeText(benefits),
        normalizeOfficialUrl(official_url),
        normalizeText(image_url),
        normalizedStudyLevels,
        normalizedMajors,
        normalizeText(source_url),
        normalizeText(source_name),
        sanitizeScholarshipHtml(content_html, source_url),
        normalizeScholarshipCycle(scholarship_cycle),
        canonical("program_type",req.body.program_type,{strict:true}),
      ],
    );

    return res.status(201).json({
      success: true,
      message: "Tạo học bổng thành công. Học bổng đang chờ duyệt.",
      data: result.rows[0],
    });
  } catch (err) {
    req.logError?.(err);
    if (respondHomeError(res, err)) return;
    if (await respondDuplicate(res, pool, err, { id: req.params?.id, officialUrl: req.body?.official_url, cycle: req.body?.scholarship_cycle })) return;

    if (err.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "Học bổng có source_url này đã tồn tại.",
      });
    }

    if (
      err.status === 400 ||
      ['INVALID_OFFICIAL_URL', 'INVALID_SCHOLARSHIP_CYCLE'].includes(err.code) ||
      err.message.includes("study_levels") ||
      err.message.includes("majors") ||
      err.message.includes("Bậc học") ||
      err.message.includes("Phải chọn") ||
      err.message.includes("content_html")
    ) {
      return res.status(400).json({
        success: false,
        message: err.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Không thể tạo học bổng.",
    });
  }
};

// ======================================================
// 6. ADMIN - CẬP NHẬT HỌC BỔNG
// PUT /api/admin/scholarships/:id
// ======================================================

exports.updateScholarship = async (req, res) => {
  if (Object.prototype.hasOwnProperty.call(req.body || {}, 'application_link')) {
    return res.status(400).json({ success: false, message: 'Dùng official_url cho trang chính thức học bổng; application_link đã được thay thế.' });
  }
  const { id } = req.params;

  if (!isValidId(id)) {
    return res.status(400).json({
      success: false,
      message: "ID học bổng không hợp lệ.",
    });
  }

  const body = req.body || {};

  // Chỉ cho phép cập nhật các trường này.
  // Không cho cập nhật status, reviewed_by, reviewed_at
  // thông qua API chỉnh sửa thông thường.
  const fieldMap = {
    title: "title",
    organization: "organization",
    country: "country",
    continent: "continent",
    type: "type",
    program_type: "program_type",
    home_featured_order: "home_featured_order",
    deadline: "deadline",
    description: "description",
    requirements: "requirements",
    benefits: "benefits",
    official_url: "official_url",
    scholarship_cycle: 'scholarship_cycle',
    image_url: "image_url",
    study_levels: "study_levels",
    majors: "majors",
    source_url: "source_url",
    source_name: "source_name",
    content_html: "content_html",
  };

  const updates = [];
  const params = [];

  try {
    let contentBaseUrl = body.source_url || null;
    if (Object.prototype.hasOwnProperty.call(body, "content_html") && !contentBaseUrl) {
      const existing = await pool.query(
        "SELECT source_url FROM scholarships WHERE id = $1",
        [id]
      );
      if (!existing.rows.length) {
        return res.status(404).json({
          success: false, message: "Không tìm thấy học bổng."
        });
      }
      contentBaseUrl = existing.rows[0].source_url;
    }
    for (const [key, column] of Object.entries(fieldMap)) {
      if (!Object.prototype.hasOwnProperty.call(body, key)) {
        continue;
      }

      let value = body[key];

      if (key === 'home_featured_order') {
        value=normalizeHomeSlot(value);
      } else if (['country','continent','type','program_type'].includes(key)) {
        value=canonical(key,value,{strict:['type','program_type'].includes(key)});
      } else if (key === "title") {
        value = normalizeText(value);

        if (!value) {
          return res.status(400).json({
            success: false,
            message: "Tên học bổng không được để trống.",
          });
        }

        if (value.length > 255) {
          return res.status(400).json({
            success: false,
            message: "Tên học bổng không được vượt quá 255 ký tự.",
          });
        }
      } else if (key === "organization") {
        value = normalizeText(value);

        if (value && value.length > 255) {
          return res.status(400).json({
            success: false,
            message: "Tên tổ chức không được vượt quá 255 ký tự.",
          });
        }
      } else if (key === "deadline") {
        if (!isValidDate(value)) {
          return res.status(400).json({
            success: false,
            message: "Hạn nộp phải có định dạng YYYY-MM-DD hợp lệ.",
          });
        }

        value = value || null;
      } else if (key === "official_url") {
        value = normalizeOfficialUrl(value);
      } else if (key === 'scholarship_cycle') {
        value = normalizeScholarshipCycle(value);
      } else if (key === "study_levels") {
        value = normalizeStudyLevels(value);
      } else if (key === "majors") {
        value = normalizeMajors(value);
      } else if (key === "content_html") {
        value = sanitizeScholarshipHtml(value, contentBaseUrl);
      } else {
        value = normalizeText(value);
      }

      params.push(value);
      updates.push(`${column} = $${params.length}`);
    }

    if (updates.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Bạn chưa cung cấp trường cần cập nhật.",
      });
    }

    // Luôn cập nhật thời gian chỉnh sửa
    updates.push("updated_at = CURRENT_TIMESTAMP");

    params.push(id);

    const query = `
            UPDATE scholarships
            SET ${updates.join(", ")}
            WHERE id = $${params.length}
            RETURNING *
        `;

    const result = await pool.query(query, params);

    if (result.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Không tìm thấy học bổng.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Cập nhật học bổng thành công.",
      data: result.rows[0],
    });
  } catch (err) {
    req.logError?.(err);
    if (respondHomeError(res, err)) return;
    if (await respondDuplicate(res, pool, err, { id: req.params?.id, officialUrl: req.body?.official_url, cycle: req.body?.scholarship_cycle })) return;

    if (err.code === "23505") {
      return res.status(409).json({
        success: false,
        message: "source_url này đã được sử dụng bởi học bổng khác.",
      });
    }

    if (
      err.status === 400 ||
      ['INVALID_OFFICIAL_URL', 'INVALID_SCHOLARSHIP_CYCLE'].includes(err.code) ||
      err.message.includes("study_levels") ||
      err.message.includes("majors") ||
      err.message.includes("Bậc học") ||
      err.message.includes("Phải chọn") ||
      err.message.includes("content_html")
    ) {
      return res.status(400).json({
        success: false,
        message: err.message,
      });
    }

    return res.status(500).json({
      success: false,
      message: "Không thể cập nhật học bổng.",
    });
  }
};

// ======================================================
// 7. ADMIN - DUYỆT HỌC BỔNG
// PATCH /api/admin/scholarships/:id/approve
// ======================================================

exports.approveScholarship = async (req, res) => {
  const { id } = req.params;
  if (!isValidId(id)) {
    return res.status(400).json({ success: false, message: "ID học bổng không hợp lệ." });
  }

  try {
    const result = await approvePendingScholarship(id, req.user.id);
    if (!result) return await statusChangeConflict(id, res, "duyệt");

    return res.status(200).json({
      success: true,
      message: "Đã duyệt và công khai học bổng.",
      data: result,
    });
  } catch (err) {
    req.logError?.(err);
    if (respondHomeError(res, err)) return;
    if (await respondDuplicate(res, pool, err, { id: req.params?.id, officialUrl: req.body?.official_url, cycle: req.body?.scholarship_cycle })) return;
    return res.status(500).json({
      success: false, message: "Không thể duyệt học bổng."
    });
  }
};

// ======================================================
// 8. ADMIN - TỪ CHỐI HỌC BỔNG
// PATCH /api/admin/scholarships/:id/reject
// ======================================================

exports.rejectScholarship = async (req, res) => {
  const { id } = req.params;
  const rejectionReason = normalizeText((req.body || {}).rejection_reason);

  if (!isValidId(id)) {
    return res.status(400).json({
      success: false,
      message: "ID học bổng không hợp lệ.",
    });
  }

  if (!rejectionReason) {
    return res.status(400).json({
      success: false,
      message: "Vui lòng nhập lý do từ chối học bổng.",
    });
  }

  try {
    const result = await rejectPendingScholarship(id, req.user.id, rejectionReason);

    if (result.rows.length === 0) {
      return await statusChangeConflict(id, res, "từ chối");
    }

    return res.status(200).json({
      success: true,
      message: "Đã từ chối học bổng.",
      data: result.rows[0],
    });
  } catch (err) {
    req.logError?.(err);

    return res.status(500).json({
      success: false,
      message: "Không thể từ chối học bổng.",
    });
  }
};

// ======================================================
// 9. ADMIN - LƯU TRỮ HỌC BỔNG
// PATCH /api/admin/scholarships/:id/archive
// ======================================================

exports.archiveScholarship = async (req, res) => {
  const { id } = req.params;

  if (!isValidId(id)) {
    return res.status(400).json({
      success: false,
      message: "ID học bổng không hợp lệ.",
    });
  }

  try {
    const result = await pool.query(
      `UPDATE scholarships
             SET
                status = 'archived',
                updated_at = CURRENT_TIMESTAMP
             WHERE id = $1 AND status = 'published'
             RETURNING *`,
      [id],
    );

    if (result.rows.length === 0) {
      return await statusChangeConflict(id, res, "lưu trữ");
    }

    return res.status(200).json({
      success: true,
      message: "Đã lưu trữ học bổng.",
      data: result.rows[0],
    });
  } catch (err) {
    req.logError?.(err);

    return res.status(500).json({
      success: false,
      message: "Không thể lưu trữ học bổng.",
    });
  }
};

// ======================================================
// 10. ADMIN - XÓA HỌC BỔNG
// DELETE /api/admin/scholarships/:id
// ======================================================

exports.deleteScholarship = (req,res) => require('./scholarshipCleanupController').deleteOne(req,res);

// Admin-only check for the unsaved official URL and confirmed edition.
exports.checkDuplicates = async (req, res) => {
  const body = req.body || {};
  const id = body.exclude_id == null ? null : Number(body.exclude_id);
  if (id !== null && (!Number.isSafeInteger(id) || id < 1 || id > 2147483647)) {
    return res.status(400).json({ success: false, message: 'ID loại trừ không hợp lệ.' });
  }
  try {
    if (!normalizeOfficialUrl(body.official_url)) return res.status(422).json({success:false,
      code:'SCHOLARSHIP_OFFICIAL_URL_REQUIRED',message:'Cần link trang chính thức để kiểm tra trùng; chưa thể kết luận khi thiếu link.'});
    const data = await findDuplicates(pool, { officialUrl: body.official_url, cycle: body.scholarship_cycle, id });
    res.json({ success: true, data });
  } catch (error) {
    const invalid = ['INVALID_OFFICIAL_URL', 'INVALID_SCHOLARSHIP_CYCLE'].includes(error.code);
    res.status(invalid ? 400 : 500).json({ success: false, message: invalid ? error.message : 'Không thể kiểm tra trùng học bổng.' });
  }
};
