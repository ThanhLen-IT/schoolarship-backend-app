# API bổ sung cho Android

## Triển khai

Sao lưu DB bằng `npm run backup:db`. Áp dụng `npm run migrate:mobile` trước khi khởi động code mới. Migration `20261204_mobile_api_completion.sql` chỉ bổ sung cột/bảng/index, chạy lại được và giữ dữ liệu hiện tại. Không chạy `init:fresh` trên DB đang sử dụng.

## API

Các API ghi, hồ sơ và danh sách cá nhân yêu cầu Bearer token của tài khoản đang hoạt động. ID sai hoặc phân trang sai trả 400; tài nguyên không thuộc người thao tác trả 404; chuyển trạng thái sai trả 409.

| Chức năng | API | Dữ liệu |
|---|---|---|
| Đăng ký liên hệ | POST /api/auth/register | Thêm phone, birth_date (YYYY-MM-DD), tùy chọn |
| Hồ sơ | PUT /api/users/profile | Thêm phone, birth_date, experience_role, experience_organization; null/chuỗi rỗng xóa giá trị tùy chọn |
| Hồ sơ riêng | GET /api/auth/me | Trả liên hệ, ngày sinh và kinh nghiệm; hồ sơ công khai không trả phone/birth_date |
| Sửa bài của mình | PATCH /api/posts/:id | title và content; giữ ảnh cũ, đưa về pending, xóa kết quả kiểm duyệt cũ và tạo lại mentions; không gửi thông báo trước duyệt |
| Xóa bài của mình | DELETE /api/posts/:id | Xóa bài cùng likes, comments, bookmarks liên quan theo khóa ngoại |
| Sửa bình luận của mình | PATCH /api/posts/:id/comments/:commentId | content (1–3000 ký tự) |
| Xóa bình luận của mình | DELETE /api/posts/:id/comments/:commentId | Giữ placeholder để không xóa câu trả lời của người khác; comment_count chỉ đếm bình luận chưa xóa |
| Theo dõi | PUT /api/users/:id/follow | Idempotent; không tự theo dõi |
| Bỏ theo dõi | DELETE /api/users/:id/follow | Idempotent |
| Danh sách theo dõi | GET /api/users/:id/connections/followers hoặc following | page/limit; không lộ email hoặc tài khoản bị khóa |
| Trạng thái theo dõi | GET /api/users/:id/public | is_following, follower_count, following_count, post_count |
| Lưu/bỏ lưu bài | PUT hoặc DELETE /api/posts/:id/bookmark | Chỉ lưu bài công khai, tác giả hoạt động và học bổng liên kết công khai |
| Bài đã lưu | GET /api/posts/bookmarks | page/limit; tự ẩn bài pending/hidden và tác giả bị khóa |
| Trạng thái feed | GET /api/posts và /api/posts/:id | Có Bearer token sẽ trả is_saved/is_liked của người xem; không token vẫn đọc công khai |
| Dịch vụ mentor của mình | GET /api/mentors/services/mine | Danh sách hồ sơ đã duyệt, phí và liên kết; không trả file minh chứng |
| Sửa dịch vụ mentor | PATCH /api/mentors/services/:id | hourly_rate, calendly_link, qr_payment_url; chỉ chủ hồ sơ đã duyệt, không sửa scholarship_id/status |
| Hủy yêu cầu đang chờ | PATCH /api/mentoring/applications/:id/progress | action=cancel; chỉ mentee và chỉ từ pending; không ghi nhận hoàn thành/kết quả |
| Bình luận học bổng | GET hoặc POST /api/scholarships/:id/comments | GET công khai, POST cần token; chỉ học bổng published, content 1–3000 |
| Sửa/xóa bình luận học bổng | PATCH hoặc DELETE /api/scholarships/:id/comments/:commentId | Chỉ người viết; kiểm tra cả scholarship_id và commentId |

Phí vẫn theo đơn vị hiện có của hệ thống; API này không tạo giao dịch thanh toán. Sửa bài hiện chỉ sửa văn bản, không thay ảnh. Ảnh của bài đã xóa không còn truy cập được qua endpoint ảnh, nhưng tệp có thể còn trên ổ đĩa để quản trị dọn sau.

## Ghép giao diện

Android dùng lại các nút/layout gốc: Theo dõi trong hồ sơ công khai, bookmark trong thẻ cộng đồng, tab bài đã lưu, bottom sheet bình luận cho học bổng, ngày sinh/điện thoại ở đăng ký và kinh nghiệm trong hộp thoại sửa hồ sơ. Không thêm màn hình mới.

Theo lựa chọn của người dùng, chưa thêm UI cho: sửa/xóa bài và bình luận, sửa dịch vụ mentor, hủy yêu cầu pending, danh sách followers/following, sửa điện thoại/ngày sinh sau đăng ký. API và phương thức Retrofit sẵn sàng cho lần duyệt UI sau. Việc hủy dùng phương thức progress đã có.
