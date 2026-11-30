require("dotenv").config({ quiet: true });
const { Client } = require("pg");
const { applyMigrations } = require('./lib/migrations');
const client = new Client({
  host: process.env.DB_HOST,
  port: process.env.DB_PORT,
  database: process.env.DB_NAME,
  user: process.env.DB_USER,
  password: process.env.DB_PASSWORD,
});
(async () => {
  try {
    await client.connect();
    await applyMigrations(client, { onApplied: file => console.log('Đã áp dụng: ' + file) });
  } catch (error) {
    console.error(
      "Không thể cập nhật database. Kiểm tra kết nối, schema Database-v1.0 và quyền của DB user. Mã lỗi: " +
        (/^[A-Z0-9_]{1,20}$/.test(error.code || "") ? error.code : "UNKNOWN"),
    );
    process.exitCode = 1;
  } finally {
    await client.end().catch(() => {});
  }
})();
