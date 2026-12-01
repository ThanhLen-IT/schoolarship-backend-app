# Hoàn thiện webadmin Global Success

Nhánh `feat/admin-console-completion` ở backend và webadmin bao gồm toàn bộ thay đổi
lọc nguồn/AI batch/YBOX/official_url trước đó. Không tạo lại database đang dùng.

## Cập nhật trên EC2

```bash
cd ~/apps/schoolarship-backend-app
git fetch origin
git switch feat/admin-console-completion
git pull --ff-only origin feat/admin-console-completion
npm run backup:db
sudo systemctl stop scholarship-api.service
npm run migrate:mobile
sudo systemctl start scholarship-api.service
curl -sS --retry 8 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/health/ready
```

Nếu migration báo lỗi, xử lý lỗi trước khi khởi động backend. Migration thêm cột/bảng,
index và trigger, không xóa học bổng/tài khoản. Khởi tạo DB trống mới bằng init:fresh
vẫn chỉ tạo admin; schema-v2.sql đã tích hợp đầy đủ thay đổi.

Trong `.env` backend, giữ cấu hình email đang hoạt động và thêm:

```dotenv
ADMIN_PASSWORD_RESET_URL="http://localhost:3000/#/authentication/reset-password"
# Không bắt buộc: chỉ điền khi đã có endpoint nhận JSON cảnh báo.
MONITORING_ALERT_WEBHOOK_URL=
MONITORING_DISK_PATH=/
```

URL trên dùng cho webadmin đang chạy trên máy cá nhân. Khi triển khai webadmin công
khai, thay origin bằng domain webadmin và giữ `/#/authentication/reset-password`.
**Phải có dấu ngoặc kép vì URL chứa `#`.** Không đổi PASSWORD_RESET_URL của Android.
Reset admin chỉ gửi cho tài khoản admin đang hoạt động, dùng chung dịch vụ SMTP/Resend.
Không thêm key email/Gemini vào biến VITE_*.

Trong thư mục webadmin trên Windows, dừng npm start cũ rồi chạy:

```powershell
git fetch origin
git switch feat/admin-console-completion
git pull --ff-only origin feat/admin-console-completion
npm start
```

Không thêm dependency. Giữ VITE_API_BASE_URL đang dùng. Nếu restart để nhận biến .env
mới, chạy sudo systemctl restart scholarship-api.service sau khi chỉnh.

## Tài khoản và phiên đăng nhập

- Tài khoản của tôi: tên, username; email/vai trò chỉ đọc. Avatar tải JPEG/PNG/WebP
  qua API ảnh hiện có, tối đa 5 MB, backend kiểm tra và chuyển ảnh sang WebP.
- Đổi mật khẩu cần mật khẩu hiện tại và xác nhận mật khẩu mới. Backend yêu cầu
  8–72 byte, cập nhật có kiểm tra phiên bản mật khẩu, thu hồi JWT cũ ở mọi thiết bị.
- Trigger token_version cũng thu hồi phiên cũ khi reset mật khẩu hoặc thay hash qua
  thao tác quản trị. JWT trước migration được xem là version 0; không buộc đăng xuất
  tất cả ngay khi deploy, chỉ khi mật khẩu thay đổi.
- Quên mật khẩu: email chung không tiết lộ tồn tại tài khoản; token ngẫu nhiên,
  hash trong DB, dùng một lần trong 15 phút. Link admin vào trình duyệt, link Android
  giữ nguyên. Token được bỏ khỏi URL trên trang reset, không đưa lên log UI.
- Có cooldown gửi lại và giới hạn theo IP/tài khoản trong tiến trình. Khi chạy nhiều
  API instance, đặt rate limit chung ở reverse proxy/Redis thay vì coi bộ nhớ cục bộ
  là giới hạn toàn hệ thống. Nginx loopback được tin để đọc IP client; không tin proxy
  bất kỳ từ Internet.
- Phiên hết hạn/không hoạt động có thông báo và về đăng nhập. 403 do quyền truy cập
  thông thường không tự xóa phiên. Không mở đăng ký admin công khai.

## Kiểm duyệt học bổng

- Crawler hiển thị tên riêng và quota của YBOX toàn cầu/cử nhân/thạc sĩ/tiến sĩ/trao đổi.
  Lượt hiện tại và lịch sử hiển thị tìm thấy/lưu mới/bỏ qua/lỗi; không suy ra skipped
  bằng phép trừ vì nguồn có thể bỏ qua bài không hợp lệ trước khi đếm found.
- Đổi dữ liệu nguồn/trường học bổng làm review completed thành stale tại DB. Migration
  đối chiếu hash để sửa các review cũ đã lệch; bộ lọc và AI batch dùng cùng trạng thái.
  Apply AI thành công vẫn chuyển review sang applied trong cùng transaction.
- Lô AI lưu ID, bộ lọc, người yêu cầu, review liên quan và lý do bỏ qua trong transaction.
  Xem 5 lô gần nhất của mình, queue/running/completed/failed, tiến độ và skipped.
  Tiến độ là số review đã xử lý, gồm cả lỗi; không phải tỷ lệ học bổng đã công khai.
- Xem trước HTML thay đổi ngay theo form, có khung điện thoại. Đây là xem trước nội
  dung, không mô phỏng chính xác toàn bộ giao diện Android. Iframe sandbox không cho
  chạy script/form, CSP chặn tài nguyên ngoài ảnh HTTP(S), liên kết không điều hướng.
- Đóng form/rời trang có cảnh báo nếu chưa lưu; reload/tab đóng dùng cảnh báo trình duyệt.
  Lưu rồi mở bài tiếp theo đi theo danh sách và bộ lọc đang chọn, có lấy trang kế tiếp
  trước khi lưu khi cần. Những thay đổi đồng thời của admin khác có thể đổi thứ tự
  danh sách; không khóa cả tập học bổng khi duyệt.
- Request có timeout (30 giây mặc định, 60 giây cho batch/avatar), bao gồm đọc body.
  Không tự retry thao tác ghi vì timeout không bảo đảm server đã rollback.

## Biểu đồ và giám sát

- Tổng quan: bài theo nguồn, trạng thái, bậc học; trạng thái AI mới nhất mỗi bài;
  kết quả crawler theo nguồn trong 7 ngày. Bài nhiều bậc được tính ở từng bậc.
- Giám sát: request/4xx/5xx và p95 ước tính; CPU, RAM khả dụng (Linux MemAvailable),
  ổ đĩa và RSS Node; biểu đồ tài nguyên trung bình từng giờ. Lần đầu CPU cần chờ mẫu.
- Chọn 24/72/168 giờ. Snapshot request theo tiến trình được upsert riêng rồi cộng
  histogram để không nhân đôi khi đọc lại hoặc mất dữ liệu đã ghi lúc restart.
  Lưu mỗi phút, giữ tối đa khoảng 7 ngày; có thể mất tối đa một phút chưa flush khi
  tiến trình bị dừng đột ngột. Log lỗi chỉ lưu mã request, route, method, status, thời gian;
  không lưu request body, mật khẩu hay key.
- Cảnh báo UI: tài nguyên từ 90%; 5xx từ 5% với ít nhất 20 request trong giờ hiện tại.
  Webhook HTTPS nhận JSON {text, alerts, at}, timeout 5 giây, không theo redirect;
  cooldown 30 phút từng loại sau khi gửi thành công. UI báo nếu lượt gửi gần nhất lỗi.
  Endpoint nhận phải hiểu payload này; không mặc định tương thích mọi dịch vụ chat.

## Phát hiện khi cả backend/EC2 ngừng hoạt động

Backend tự giám sát không thể gửi thông báo khi chính nó đã dừng. Có script watchdog
chạy trên **máy khác luôn bật**, hoặc dùng dịch vụ uptime bên ngoài.

```dotenv
MONITORING_HEALTH_URL=https://scholarship-uit.duckdns.org/health/ready
MONITORING_ALERT_WEBHOOK_URL=https://your-owned-alert-endpoint.example/hook
```

```bash
npm run monitor:health
# Chỉ bật gửi khi đã cấu hình đúng nơi nhận:
npm run monitor:health -- --notify
```

Chạy lặp bằng cron/systemd timer trên máy giám sát bên ngoài, ví dụ mỗi 5 phút.
Script kiểm tra JSON ready, timeout, gửi cảnh báo lỗi/phục hồi khi bật --notify và
lưu trạng thái/cooldown trong file riêng (MONITORING_WATCHDOG_STATE nếu muốn đổi chỗ).
Không chứa token đăng nhập. Chưa tự cài timer hoặc gửi cảnh báo ra ngoài khi triển khai code.

## Kiểm tra

Backend: npm test (PostgreSQL nhúng, email/AI/webhook mô phỏng); npm run db:schema.
Webadmin: npm run lint, npm run build, kiểm tra DOM cho router/form/preview/tài khoản/
khôi phục mật khẩu/timeout. Cần smoke test email thật với SMTP/Resend đã cấu hình
và kiểm tra biểu đồ trong trình duyệt sau khi triển khai; không tự gọi Gemini thật.
