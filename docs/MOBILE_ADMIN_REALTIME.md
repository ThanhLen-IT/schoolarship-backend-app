# Hoàn thiện Android, quản trị và thông báo không dùng Firebase

## Phạm vi

Đã bỏ API và dịch vụ AI gợi ý học bổng cho sinh viên. Android chưa có màn gợi ý này nên không cần xóa màn. AI hỗ trợ admin chuẩn hóa/kiểm duyệt học bổng vẫn hoạt động.

Android → Cài đặt tài khoản → Đổi mật khẩu dùng `POST /api/auth/change-password` với `current_password`, `new_password`. Màn dùng lại giao diện mật khẩu hiện có, kiểm tra xác nhận, 8–72 byte UTF-8 và không lưu mật khẩu khi tái tạo Activity. Đổi thành công xóa phiên cục bộ và yêu cầu đăng nhập lại; backend thu hồi JWT cũ bằng token_version. Quên mật khẩu qua email vẫn là chức năng riêng.

## Quản lý người dùng

Webadmin → Quản lý người dùng: tìm tên/email/username, lọc vai trò và trạng thái, phân trang, khóa/mở khóa có lý do, xem lịch sử.

- `GET /api/admin/users?search=&role=&status=&page=1&limit=20` (status: active/suspended/closed).
- `PATCH /api/admin/users/:id/status`: `{ "is_active": false, "expected_active": true, "reason": "Lý do xử lý" }`.
- Mọi route chỉ dành cho admin. Không có endpoint đổi vai trò hay trả password_hash/reset token.
- Bảo vệ tài khoản admin khỏi thao tác khóa tại màn này; không mở lại tài khoản đã tự đóng.
- Khóa và mở khóa tăng token_version, xóa reset token cũ. JWT trước khi khóa không hoạt động trở lại sau mở khóa. Socket đang kết nối bị kết thúc ngay khi khóa.
- Giữ dữ liệu mentoring, tài chính và lịch sử. Nội dung của tài khoản không hoạt động không hiện qua các luồng công khai hiện có.

## Kiểm duyệt cộng đồng

Webadmin → Kiểm duyệt cộng đồng: xem nội dung dạng văn bản an toàn, tác giả, trạng thái, duyệt/ẩn/khôi phục có lý do và lịch sử. Không tải HTML hoặc ảnh ngoài để thực thi nội dung bài.

- `GET /api/admin/posts?status=pending&search=&page=1&limit=20`.
- `PATCH /api/admin/posts/:id/moderation`: `{ "status": "published", "expected_status": "pending", "reason": "Đã kiểm tra nội dung" }` (quyết định: published/hidden).
- `GET /api/admin/moderation/audit?target_type=post&target_id=123&page=1&limit=20` (user/post).
- Bài mới mặc định pending; bài đã có trước migration giữ trạng thái published. Không tự xóa hoặc duyệt hàng loạt bài cũ.
- Pending/hidden không xuất hiện ở feed, chi tiết, bình luận hay thao tác thích/bình luận công khai. Tác giả xem trạng thái và lý do qua `GET /api/posts/mine` và Android → Cộng đồng → Bài viết của tôi.
- Chỉ gửi nhắc tên khi bài pending được công khai. Duyệt lặp hoặc khôi phục bài đã ẩn không gửi lại nhắc tên. Quyết định, audit và thông báo trong cùng transaction; lỗi ghi thông báo hoàn tác quyết định.
- Phát hiện quyết định từ màn hình cũ bằng expected_status/expected_active, trả 409 để admin tải lại. Gửi lại quyết định đã áp dụng không tạo thêm audit/thông báo.

## Chat và thông báo

Không dùng Firebase, FCM, Google Play Services hoặc dịch vụ push bên thứ ba. Android dùng Socket.IO 2.1.1 tương thích backend 4.x. JWT đặt trong auth.token của handshake, không ở URL. Một kết nối cho mỗi tiến trình app, kiểm tra tài khoản/phiên ở server trước khi gửi dữ liệu.

- Chat đang mở nhận new_message và tải phần tin thiếu theo cursor. Reconnect đồng bộ tin thiếu, giữ UUID chống gửi trùng. Chỉ dùng REST định kỳ làm dự phòng khi socket mất kết nối, dừng khi màn đóng.
- Danh sách hội thoại và hộp thông báo cập nhật theo event; cập nhật đến trong lúc request đang chạy được gộp rồi tải lại.
- Mỗi INSERT notification tạo notification_events trong cùng giao dịch, bao gồm thông báo do trigger mentoring/xác minh. Worker chung trên backend lấy tối đa 50 sự kiện/lượt, chuyển đến phòng tài khoản hợp lệ, xử lý lỗi bằng rollback/thử lại. Không tạo lại nghiệp vụ để gửi thông báo.
- Inbox PostgreSQL là nguồn dữ liệu chính. Không có socket nhận vẫn giữ thông báo trong inbox; reconnect Android lấy tối đa 100 thông báo chưa đọc gần nhất và chống hiện lặp trên thiết bị theo tài khoản. Thông báo cũ hơn vẫn xem qua phân trang trong app. Worker có thể phát lại sau lỗi nên client chống trùng bằng ID.
- Đăng xuất/đổi mật khẩu/khóa tài khoản đóng socket, dừng dịch vụ nền và xóa thông báo hệ thống đang hiện, tránh hiển thị dữ liệu phiên cũ khi đổi tài khoản.

### Nhận tin khi chuyển app khác

Android → Thông báo → Nhận thông báo khi chạy nền. Người dùng chủ động bật; mặc định tắt. Android 13+ cần cấp quyền thông báo. Khi bật, một foreground service hiển thị thông báo kết nối thường trực có nút Tắt. Dùng loại specialUse với mô tả cụ thể trong Manifest cho Android 14+. Không dùng dataSync để né thời hạn chạy, không giữ wake lock liên tục hoặc tự khởi động lúc boot.

Đây là kết nối trực tiếp tới EC2. Không bảo đảm nhận ngay khi máy mất mạng, Doze/hãng máy chặn kết nối hoặc người dùng force stop. Khi mở lại app, kết nối và hộp thư được đồng bộ; nếu đã bật trước đó, dịch vụ có thể khởi động lại khi app đang hiển thị. Không gọi đây là push chạy được sau mọi trường hợp đóng/force stop. Cần kiểm tra trên thiết bị Android thật trước buổi demo; nếu đưa lên Google Play, khai báo foreground service specialUse cần được xem xét theo chính sách của cửa hàng.

## Triển khai

1. Backup DB, lấy backend mới, chạy `npm run migrate:mobile`, khởi động lại `scholarship-api.service`. Migration mới: `20261203_admin_community_realtime.sql`. Không tạo lại DB.
2. Cập nhật webadmin; cài APK Android mới từ develop. Không cần thêm API key cho chat/thông báo.
3. Bảo đảm Nginx trong server HTTPS đang proxy WebSocket cùng domain API:

```nginx
location /socket.io/ {
    proxy_pass http://127.0.0.1:5000;
    proxy_http_version 1.1;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    proxy_set_header Host $host;
    proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
    proxy_read_timeout 75s;
    proxy_send_timeout 75s;
}
```

Kiểm tra `sudo nginx -t` trước reload. Giữ HTTPS và xác thực chứng chỉ mặc định trên Android. Không mở PostgreSQL hay cổng Node công khai chỉ để dùng Socket.IO. Backend hiện chạy một instance; nếu mở rộng nhiều instance cần adapter Socket.IO dùng chung để chuyển sự kiện giữa các máy.

## Kiểm tra

- Backend: `node --test --test-concurrency=2`. Bao gồm HTTP/SQL/Socket.IO: phân quyền, khóa/mở khóa/JWT, dữ liệu cũ, duyệt/ẩn, nhắc tên sau duyệt, rollback, phân trang và sự kiện đúng người nhận.
- Webadmin: `npm run test:moderation:dom`, `test:publication:dom`, `test:scholarships:dom`, `test:mentoring:dom`, lint và build.
- Android: `testDebugUnitTest assembleDebug lintDebug`. Test đổi mật khẩu bằng HTTP fixture, xác nhận/độ dài, kết thúc phiên, điều hướng và chống lặp thông báo theo tài khoản.
- Demo hai thiết bị thật: đăng nhập mentor/mentee đã có quan hệ mentoring; bật nhận thông báo nền trên máy nhận, chuyển app khác và gửi tin. Kiểm tra nhấn thông báo vào hộp thư, ngắt/kết nối lại mạng, đăng xuất và khóa tài khoản từ admin.

Nguồn kỹ thuật: [Socket.IO Java compatibility](https://socketio.github.io/socket.io-client-java/installation.html), [Android foreground service types](https://developer.android.com/develop/background-work/services/fgs/service-types), [Android Doze](https://developer.android.com/training/monitoring-device-state/doze-standby).
