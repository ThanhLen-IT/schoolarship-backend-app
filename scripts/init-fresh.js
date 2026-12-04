require('dotenv').config({ quiet: true });
const fs = require('node:fs/promises');
const path = require('node:path');
const { adminFields, createAdmin } = require('./create-admin');
const { applyMigrations } = require('./lib/migrations');

function targetDatabase(args) {
  if (args.length !== 1 || !/^--database=[a-zA-Z][a-zA-Z0-9_]{0,62}$/.test(args[0])) {
    throw new Error('Chỉ định đúng DB mới: npm run init:fresh -- --database=scholarship_db_v2');
  }
  const name = args[0].slice('--database='.length);
  if (['postgres', 'template0', 'template1'].includes(name)) throw new Error('Không khởi tạo vào database hệ thống.');
  return name;
}

async function initializeFreshDatabase(client, { database, fields }) {
  // Validate credentials before any schema writes, even when used outside the CLI.
  const validated = adminFields({ ADMIN_EMAIL: fields.email, ADMIN_PASSWORD: fields.password, ADMIN_NAME: fields.fullName, ADMIN_USERNAME: fields.username });
  await client.query('BEGIN');
  try {
    const actual = (await client.query('SELECT current_database() AS name')).rows[0].name;
    if (actual !== database) throw new Error('Database thực tế không khớp database đã chỉ định.');
    await client.query("SELECT pg_advisory_xact_lock(hashtext('global-success-init-fresh'))");
    const existing = await client.query(`SELECT EXISTS (
      SELECT 1 FROM pg_class c JOIN pg_namespace n ON n.oid=c.relnamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
      UNION ALL
      SELECT 1 FROM pg_proc p JOIN pg_namespace n ON n.oid=p.pronamespace
      WHERE n.nspname !~ '^pg_' AND n.nspname <> 'information_schema'
    ) AS occupied`);
    if (existing.rows[0].occupied) throw new Error('DB đã có cấu trúc hoặc dữ liệu. Dừng; không xóa, truncate hay ghi đè. Tạo một database trống khác.');
    await client.query(await fs.readFile(path.join(__dirname, '../database/base-schema.sql'), 'utf8'));
    await client.query('SET LOCAL search_path TO public');
    await applyMigrations(client, { outerTransaction: true });
    const admin = await createAdmin(client, validated);
    const tables = (await client.query("SELECT tablename FROM pg_tables WHERE schemaname='public' ORDER BY tablename")).rows;
    for (const { tablename } of tables) {
      if(tablename==='scholarship_filter_aliases') continue; // Static reference dictionary, not business records.
      const quoted = '"' + tablename.replaceAll('"', '""') + '"';
      const count = Number((await client.query('SELECT COUNT(*) AS n FROM public.' + quoted)).rows[0].n);
      if (count !== (tablename === 'users' ? 1 : 0)) throw new Error('DB mới không đúng trạng thái: chỉ có một admin, các bảng khác trống.');
    }
    await client.query('COMMIT');
    return { database, adminEmail: admin.user.email, adminUsername: admin.user.username, tables: tables.length };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  }
}

async function main() {
  const database = targetDatabase(process.argv.slice(2));
  const fields = adminFields(process.env);
  const { Client } = require('pg');
  const client = new Client({ host: process.env.DB_HOST, port: process.env.DB_PORT,
    user: process.env.DB_USER, password: process.env.DB_PASSWORD, database });
  try {
    await client.connect();
    const result = await initializeFreshDatabase(client, { database, fields });
    console.log('Đã khởi tạo DB mới: ' + result.database);
    console.log('Admin: ' + result.adminEmail);
    console.log('Username: @' + result.adminUsername);
    console.log(result.tables + ' bảng; chỉ có 1 admin, tất cả dữ liệu nghiệp vụ trống.');
    console.log('Đổi DB_NAME trong .env và JWT_SECRET mới khi sẵn sàng chuyển backend.');
  } finally { await client.end().catch(() => {}); }
}

if (require.main === module) main().catch(error => {
  console.error('Không thể khởi tạo DB: ' + (error.code ? 'DB error ' + error.code : error.message));
  process.exitCode = 1;
});
module.exports = { targetDatabase, initializeFreshDatabase };
