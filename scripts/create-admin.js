require('dotenv').config({ quiet: true });
const bcrypt = require('bcryptjs');
const { normalizeUsername } = require('../src/utils/userProfileValidation');

function adminFields(env) {
  const email = (env.ADMIN_EMAIL || '').trim().toLowerCase();
  const fullName = (env.ADMIN_NAME || 'Global Success Admin').trim();
  const password = env.ADMIN_PASSWORD || '';
  if (email.length > 255 || !/^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(email))
    throw new Error('ADMIN_EMAIL không hợp lệ.');
  if (!fullName || fullName.length > 100)
    throw new Error('ADMIN_NAME phải có từ 1 đến 100 ký tự.');
  const bytes = Buffer.byteLength(password, 'utf8');
  if (bytes < 12 || bytes > 72)
    throw new Error('Đặt ADMIN_PASSWORD từ 12 đến 72 byte UTF-8.');
  let username;
  try {
    username = normalizeUsername(env.ADMIN_USERNAME);
  } catch {
    throw new Error(
      'Cần ADMIN_USERNAME dài 3–30 ký tự, gồm chữ, số hoặc dấu gạch dưới; có thể nhập @ ở đầu.',
    );
  }
  return { email, fullName, password, username };
}

function publicAdmin(user) {
  return {
    id: user.id,
    email: user.email,
    username: user.username,
    role: user.role,
    is_active: user.is_active,
  };
}

async function createAdmin(client, input) {
  const fields = adminFields({
    ADMIN_EMAIL: input.email,
    ADMIN_NAME: input.fullName,
    ADMIN_PASSWORD: input.password,
    ADMIN_USERNAME: input.username,
  });
  try {
    const existing = await client.query(
      'SELECT id,email,username,role,is_active,password_hash FROM users WHERE lower(email)=$1',
      [fields.email],
    );
    const user = existing.rows[0];
    if (
      user &&
      (existing.rows.length !== 1 || user.role !== 'admin' || !user.is_active)
    )
      throw new Error(
        'Email đã thuộc tài khoản khác hoặc bị vô hiệu hóa. Script không đổi quyền hay mật khẩu tài khoản cũ.',
      );
    if (user?.username) {
      if (user.username !== fields.username)
        throw new Error(
          'Admin đã có username khác. Dùng Tài khoản của tôi để đổi; script giữ nguyên tài khoản.',
        );
      return { created: false, usernameAdded: false, user: publicAdmin(user) };
    }
    const taken = await client.query('SELECT id FROM users WHERE username=$1', [
      fields.username,
    ]);
    if (taken.rows.some((row) => Number(row.id) !== Number(user?.id)))
      throw new Error(
        'Username này đã được sử dụng. Chọn ADMIN_USERNAME khác.',
      );
    if (user) {
      if (!(await bcrypt.compare(fields.password, user.password_hash)))
        throw new Error(
          'Nhập đúng mật khẩu hiện tại để bổ sung username cho admin cũ.',
        );
      const updated = await client.query(
        `UPDATE users SET username=$2,updated_at=NOW()
        WHERE id=$1 AND username IS NULL AND password_hash=$3 AND role='admin' AND is_active=TRUE
        RETURNING id,email,username,role,is_active`,
        [user.id, fields.username, user.password_hash],
      );
      if (!updated.rows.length)
        throw new Error(
          'Tài khoản vừa thay đổi. Kiểm tra lại trước khi chạy script.',
        );
      return {
        created: false,
        usernameAdded: true,
        user: publicAdmin(updated.rows[0]),
      };
    }
    const hash = await bcrypt.hash(fields.password, 12);
    const result = await client.query(
      `INSERT INTO users(email,password_hash,full_name,username,role,is_active,is_mentor)
       VALUES($1,$2,$3,$4,'admin',true,false) RETURNING id,email,username,role,is_active`,
      [fields.email, hash, fields.fullName, fields.username],
    );
    return {
      created: true,
      usernameAdded: false,
      user: publicAdmin(result.rows[0]),
    };
  } catch (error) {
    if (error.code === '23505')
      throw new Error(
        'Email hoặc username vừa được sử dụng. Kiểm tra lại; script không ghi đè tài khoản.',
      );
    throw error;
  }
}

async function main() {
  if (process.argv.length > 2)
    throw new Error(
      'Nhập ADMIN_EMAIL, ADMIN_USERNAME và ADMIN_PASSWORD qua biến môi trường, không qua tham số lệnh.',
    );
  const fields = adminFields(process.env);
  if (!process.env.DB_NAME) throw new Error('Thiếu DB_NAME trong cấu hình.');
  const { Client } = require('pg');
  const client = new Client({
    host: process.env.DB_HOST,
    port: process.env.DB_PORT,
    database: process.env.DB_NAME,
    user: process.env.DB_USER,
    password: process.env.DB_PASSWORD,
  });
  try {
    await client.connect();
    const actual = (await client.query('SELECT current_database() AS name'))
      .rows[0].name;
    if (actual !== process.env.DB_NAME)
      throw new Error('Database thực tế không khớp DB_NAME.');
    console.log('Database đích: ' + actual);
    const result = await createAdmin(client, fields);
    console.log(
      result.created
        ? 'Đã tạo admin: ' + result.user.email
        : result.usernameAdded
          ? 'Đã bổ sung username cho admin; giữ nguyên mật khẩu: ' +
            result.user.email
          : 'Admin đã tồn tại; giữ nguyên tài khoản và mật khẩu: ' +
            result.user.email,
    );
    console.log('Username: @' + result.user.username);
  } finally {
    await client.end().catch(() => {});
  }
}

if (require.main === module)
  main().catch((error) => {
    console.error(
      'Không thể tạo admin: ' +
        (error.code ? 'DB error ' + error.code : error.message),
    );
    process.exitCode = 1;
  });
module.exports = { adminFields, createAdmin };
