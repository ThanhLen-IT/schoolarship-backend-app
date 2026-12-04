const pool = require("../config/db");
const { normalizeUsername, checkOptionalText, validateProfileInput } = require("../utils/userProfileValidation");
const bcrypt = require("bcryptjs");
const jwt = require("jsonwebtoken");
const { randomBytes, createHash } = require("crypto");
const {
  isPasswordResetEmailConfigured,
  sendPasswordResetEmail,
} = require("../services/passwordResetEmailService");
require("dotenv").config();

exports.register = async (req, res) => {
  const { email, password, full_name, university, username, major } = req.body || {};

  if (typeof email !== "string" || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email.trim()) ||
      typeof password !== "string" || Buffer.byteLength(password, "utf8") < 8 ||
      Buffer.byteLength(password, "utf8") > 72) {
    return res.status(400).json({
      success: false, message: "Email không hợp lệ hoặc mật khẩu phải có từ 8 đến 72 byte."
    });
  }

  let fields, contact;
  try {
    contact = validateProfileInput({phone:req.body.phone ?? null,birth_date:req.body.birth_date ?? null});
    fields = {
      email: email.trim().toLowerCase(),
      full_name: checkOptionalText(full_name, "Họ tên", 100, false),
      university: university === undefined ? null : checkOptionalText(university, "Trường đại học", 150),
      major: major === undefined ? null : checkOptionalText(major, "Ngành học", 150),
      username: normalizeUsername(username)
    };
  } catch (err) {
    return res.status(400).json({ success: false, message: err.message });
  }

  try {
    // Avoid repeating an expensive bcrypt operation for an existing identity.
    // Unique indexes remain authoritative when simultaneous registrations race.
    const existing = await pool.query(
      "SELECT email,username FROM users WHERE LOWER(email)=LOWER($1) OR ($2::text IS NOT NULL AND username=$2) LIMIT 2",
      [fields.email,fields.username]
    );
    if (existing.rows.length) {
      const emailTaken = existing.rows.some(row => row.email.toLowerCase() === fields.email);
      return res.status(409).json({success:false,message:emailTaken ? "Email này đã được đăng ký!" : "Username này đã được sử dụng!"});
    }
    const passwordHash = await bcrypt.hash(password, 12);
    const inserted = await pool.query(
      `INSERT INTO users (email, password_hash, full_name, university, major, username, phone, birth_date, role)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 'user')
       RETURNING id, email, username, full_name, university, major, phone, birth_date, role, is_mentor, created_at`,
      [fields.email, passwordHash, fields.full_name, fields.university, fields.major, fields.username, contact.phone, contact.birth_date]
    );
    const user = inserted.rows[0];
    const token = jwt.sign(
      { id: user.id, email: user.email, role: user.role, is_mentor: user.is_mentor, v: user.token_version || 0 },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || "7d" }
    );
    return res.status(201).json({
      success: true, message: "Đăng ký tài khoản thành công!", data: { user, token }
    });
  } catch (err) {
    if (err.code === "23505") {
      return res.status(409).json({
        success: false,
        message: String(err.constraint || "").includes("username")
          ? "Username này đã được sử dụng!" : "Email này đã được đăng ký!"
      });
    }
    req.logError?.(err);
    return res.status(500).json({ success: false, message: "Lỗi hệ thống máy chủ" });
  }
};

exports.login = async (req, res) => {
  const { email, username, identifier, password } = req.body || {};
  const loginName = email ?? username ?? identifier;

  if (typeof loginName !== 'string' || !loginName.trim() || typeof password !== 'string' || !password) {
    return res.status(400).json({
      success: false,
      message: "Vui lòng nhập email/username và mật khẩu!",
    });
  }

  try {
    const input = loginName.trim();
    const handle = input.replace(/^@/, '').toLowerCase();
    const result = await pool.query(
      "SELECT * FROM users WHERE LOWER(email) = LOWER($1) OR username = $2 LIMIT 1",
      [input, handle]
    );
    if (result.rows.length === 0) {
      return res.status(401).json({
        success: false,
        message: "Email/username hoặc mật khẩu không chính xác!",
      });
    }

    const user = result.rows[0];

    const isMatch = await bcrypt.compare(password, user.password_hash);
    if (!isMatch) {
      return res.status(401).json({
        success: false,
        message: "Email/username hoặc mật khẩu không chính xác!",
      });
    }

    if (!user.is_active) {
      return res.status(403).json({
        success: false,
        message: "Tài khoản đã bị vô hiệu hóa.",
      });
    }

    const token = jwt.sign(
      {
        id: user.id,
        v: user.token_version || 0,
        email: user.email,
        role: user.role,
        is_mentor: user.is_mentor,
      },
      process.env.JWT_SECRET,
      { expiresIn: process.env.JWT_EXPIRES_IN || "7d" },
    );

    delete user.token_version;
    delete user.password_hash;
    delete user.reset_password_token;
    delete user.reset_password_expires;

    res.status(200).json({
      success: true,
      message: "Đăng nhập thành công!",
      data: {
        user,
        token,
      },
    });
  } catch (err) {
    req.logError?.(err);
    res.status(500).json({ success: false, message: "Lỗi hệ thống máy chủ" });
  }
};

// A password reset must be authorized by a single-use token delivered to email.
// Never accept a new password directly from the unauthenticated request endpoint.
exports.forgotPassword = async (req, res) => {
  const email = req.body?.email;

  if (typeof email !== "string" || !email.trim()) {
    return res.status(400).json({
      success: false,
      message: "Vui lòng cung cấp email hợp lệ!",
    });
  }

  if (!isPasswordResetEmailConfigured(req.passwordResetAudience)) {
    return res.status(503).json({
      success: false,
      message: "Chức năng khôi phục mật khẩu chưa được cấu hình.",
    });
  }

  const successResponse = () =>
    res.status(200).json({
      success: true,
      message: "Nếu email đã đăng ký, chúng tôi sẽ gửi hướng dẫn đặt lại mật khẩu.",
    });

  try {
    const result = await pool.query(
      `SELECT id, email,
              (reset_password_token IS NOT NULL
               AND reset_password_expires > NOW() + INTERVAL '14 minutes') AS recently_requested
       FROM users
       WHERE email = $1 AND is_active = TRUE
         AND ($2::boolean = FALSE OR role = 'admin')
       LIMIT 1`,
      [email.trim().toLowerCase(), req.passwordResetAudience === 'admin'],
    );

    if (result.rows.length === 0 || result.rows[0].recently_requested) {
      return successResponse();
    }

    const user = result.rows[0];
    const token = randomBytes(32).toString("hex");
    const tokenHash = createHash("sha256").update(token).digest("hex");

    await pool.query(
      `UPDATE users
       SET reset_password_token = $1,
           reset_password_expires = NOW() + INTERVAL '15 minutes',
           updated_at = NOW()
       WHERE id = $2`,
      [tokenHash, user.id],
    );

    try {
      await sendPasswordResetEmail(user.email, token, { audience: req.passwordResetAudience });
    } catch (sendError) {
      // Clear only our token, avoiding deletion of a newer concurrent request.
      await pool.query(
        `UPDATE users
         SET reset_password_token = NULL, reset_password_expires = NULL
         WHERE id = $1 AND reset_password_token = $2`,
        [user.id, tokenHash],
      );
      req.logError?.(sendError, 'password_reset_email');
    }

    return successResponse();
  } catch (err) {
    req.logError?.(err);
    return res.status(500).json({
      success: false,
      message: "Lỗi hệ thống máy chủ",
    });
  }
};

// Use the emailed token (not just an email address) to set a new password.
exports.resetPassword = async (req, res) => {
  const { token, new_password } = req.body || {};

  if (
    typeof token !== "string" ||
    !/^[a-f0-9]{64}$/.test(token) ||
    typeof new_password !== "string" ||
    Buffer.byteLength(new_password, "utf8") < 8 ||
    Buffer.byteLength(new_password, "utf8") > 72
  ) {
    return res.status(400).json({
      success: false,
      message: "Token không hợp lệ hoặc mật khẩu phải dài từ 8 đến 72 byte.",
    });
  }

  try {
    const tokenHash = createHash("sha256").update(token).digest("hex");
    const passwordHash = await bcrypt.hash(new_password, 12);
    const result = await pool.query(
      `UPDATE users
       SET password_hash = $1,
           reset_password_token = NULL,
           reset_password_expires = NULL,
           updated_at = NOW()
       WHERE reset_password_token = $2
         AND reset_password_expires > NOW()
         AND is_active = TRUE
       RETURNING id`,
      [passwordHash, tokenHash],
    );

    if (result.rows.length === 0) {
      return res.status(400).json({
        success: false,
        message: "Liên kết đặt lại mật khẩu không hợp lệ hoặc đã hết hạn.",
      });
    }

    return res.status(200).json({
      success: true,
      message: "Đặt lại mật khẩu thành công! Vui lòng đăng nhập lại.",
    });
  } catch (err) {
    req.logError?.(err);
    return res.status(500).json({
      success: false,
      message: "Lỗi hệ thống máy chủ",
    });
  }
};

exports.getMe = async (req, res) => {
  try {
    const user = await pool.query(
      `SELECT
                id,
                email,
                full_name,
                username,
                university,
                major,
                skills,
                phone, birth_date, experience_role, experience_organization,
                avatar_url,
                bio,
                role,
                is_mentor,
                is_active,
                xp_points,
                streak_count,
                (SELECT COUNT(*)::int FROM user_follows f JOIN users a ON a.id=f.follower_id WHERE f.followed_id=users.id AND a.is_active) AS follower_count,
                (SELECT COUNT(*)::int FROM user_follows f JOIN users a ON a.id=f.followed_id WHERE f.follower_id=users.id AND a.is_active) AS following_count,
                (SELECT COUNT(*)::int FROM posts p WHERE p.author_id=users.id AND p.moderation_status='published') AS post_count,
                created_at
             FROM users
             WHERE id = $1`,
      [req.user.id],
    );

    if (user.rows.length === 0) {
      return res.status(404).json({
        success: false,
        message: "Không tìm thấy người dùng",
      });
    }

    const currentUser = user.rows[0];

    if (!currentUser.is_active) {
      return res.status(403).json({
        success: false,
        message: "Tài khoản đã bị vô hiệu hóa.",
      });
    }

    res.status(200).json({
      success: true,
      data: currentUser,
    });
  } catch (err) {
    req.logError?.(err);

    res.status(500).json({
      success: false,
      message: "Lỗi hệ thống máy chủ",
    });
  }
};

exports.changePassword = async (req, res) => {
  const { current_password: current, new_password: next } = req.body || {};
  if (typeof current !== 'string' || !current || typeof next !== 'string' ||
      Buffer.byteLength(next, 'utf8') < 8 || Buffer.byteLength(next, 'utf8') > 72 || next === current) {
    return res.status(400).json({ success: false, message: 'Nhập mật khẩu hiện tại và mật khẩu mới khác mật khẩu cũ (8–72 byte).' });
  }
  try {
    const row = (await pool.query('SELECT password_hash FROM users WHERE id=$1 AND is_active=TRUE', [req.user.id])).rows[0];
    if (!row || !await bcrypt.compare(current, row.password_hash)) {
      return res.status(400).json({ success: false, message: 'Mật khẩu hiện tại không đúng.' });
    }
    const hash = await bcrypt.hash(next, 12);
    const saved = await pool.query(`UPDATE users SET password_hash=$1, updated_at=NOW()
      WHERE id=$2 AND password_hash=$3 RETURNING id`, [hash, req.user.id, row.password_hash]);
    if (!saved.rows.length) return res.status(409).json({ success: false, message: 'Tài khoản vừa thay đổi. Vui lòng đăng nhập lại.' });
    return res.json({ success: true, message: 'Đã đổi mật khẩu và kết thúc các phiên đăng nhập cũ. Vui lòng đăng nhập lại.' });
  } catch (error) {
    req.logError?.(error);
    return res.status(500).json({ success: false, message: 'Không thể đổi mật khẩu.' });
  }
};
