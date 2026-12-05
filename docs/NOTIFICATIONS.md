# Thông báo trong app

## Sự kiện

- Mentee gửi hồ sơ: mentor nhận thông báo, bấm mở đúng hồ sơ.
- Mentor chấp nhận/từ chối, bắt đầu hỗ trợ: mentee nhận trạng thái cụ thể.
- Mentee hoàn thành/hủy: mentor nhận thông báo trạng thái.
- Hồ sơ xét duyệt mentor: người nộp nhận kết quả duyệt/từ chối, có lý do nếu admin cung cấp.
- Kiểm duyệt bài cộng đồng, nhắc tên, chat, phản hồi hỗ trợ, xác nhận kết quả học bổng: giữ luồng thông báo hiện có.
- Nhắc hạn: chỉ cho tài khoản đã bật nhận nhắc và đã lưu bài published, có hạn nộp còn trong 7 ngày. Không gửi cho người dùng bị khóa.

Bài học bổng crawl không có người dùng đứng tên gửi bài, nên xét duyệt bài crawl chỉ ghi audit quản trị, không gửi đại trà cho sinh viên. Thông báo kết quả hồ sơ Mentor khác với xét duyệt bài học bổng.

## Nhắc hạn

Trong màn Thông báo Android, bấm **Nhắc hạn**, chọn bật/tắt rồi Lưu. Mặc định tắt, lưu theo tài khoản ở server. API có xác thực:

- GET /api/notifications/preferences trả data.deadline_reminders.
- PUT /api/notifications/preferences nhận {"deadline_reminders":true|false}; luôn sửa tài khoản trong JWT, không nhận user_id.

Backend quét khi khởi động và mỗi phút, xử lý tối đa 500 lời nhắc/lượt. Ngày tính theo Asia/Ho_Chi_Minh. Nhắc một lần trong cửa sổ 7..2 ngày và một lần trước hạn 1 ngày. Nếu bật muộn hoặc EC2 tắt qua mốc 7 ngày thì gửi số ngày thực tế còn lại; không gửi dồn các mốc đã qua, không nhắc ngày cuối hoặc sau hạn. Không có email tự động.

Lịch sử dedup theo user + học bổng + deadline + mốc; cùng một câu SQL ghi thông báo và lịch sử, không ghi nửa chừng. Khởi động lại/migration lại/bỏ lưu rồi lưu lại không gửi trùng cùng mốc; đổi deadline tạo lịch mới. Bỏ lưu hoặc tắt tùy chọn ngừng nhắc về sau; thông báo lịch sử vẫn giữ. Thông báo mới dùng luồng notification_events/Socket.IO đã có. Khi app mất mạng, thông báo vẫn được lưu để xem lại. Hiển thị ngoài app phụ thuộc người dùng bật dịch vụ nền sẵn có và giới hạn Android; không dùng Firebase.

## Triển khai

Cập nhật backend trước; backup DB, dừng scholarship-api.service, chạy npm run migrate:mobile, khởi động service và kiểm tra /health/ready. Migration 20261205_notification_completion.sql chỉ thêm bảng tùy chọn/lịch sử và cập nhật hàm trigger; không xóa dữ liệu, không gửi hồi tố kết quả duyệt cũ. Sau đó cập nhật Android. Không cần cấu hình mail.

Kiểm tra: npm test; Android testDebugUnitTest assembleDebug lintDebug. Cần kiểm tra thêm trên thiết bị thật với EC2 sau triển khai.
