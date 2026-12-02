# Dọn bài crawl chưa duyệt và học bổng hết hạn

## Triển khai

Cập nhật backend, sao lưu DB, chạy `npm run migrate:mobile`, khởi động lại dịch vụ rồi cập nhật webadmin/Android. Migration mới: `20261203_scholarship_cleanup.sql` và `20261203_publication_official_url.sql`. Quy tắc link chính thức và giới hạn đăng ký nằm trong `docs/P2_REVIEW_GUARDS.md`. Không tạo lại DB.

Migration thêm nguồn tạo `ingestion_origin`: `crawler`, `manual`, `legacy`. Các bản ghi đang có trước migration được đánh dấu `legacy` vì các cột cũ không đủ chứng minh bài được crawl hay nhập tay. Chúng được giữ khỏi thao tác dọn hàng loạt; admin vẫn có thể kiểm tra và xóa từng bài chưa công khai, không có liên kết. Bài crawler tạo sau khi cập nhật tự mang cờ `crawler`. Không suy đoán nguồn tạo chỉ từ tên YBOX/UIT hoặc `crawled_at` (cột này trước đây có giá trị mặc định cả khi nhập tay).

## Nút dọn bài

Trong Quản lý học bổng → **Dọn bài crawl chưa duyệt**:

1. Chọn một nguồn hoặc tất cả nguồn crawl.
2. Xem trước số lượng trên mọi trang, không phụ thuộc bộ lọc danh sách hay trang đang hiển thị.
3. Xác nhận xóa số bài đủ điều kiện. Bản xem trước có hiệu lực 10 phút và chỉ admin tạo bản đó được dùng.

Chỉ dọn bài `pending`, nguồn tạo `crawler`, chưa từng được công khai/xét duyệt, không có liên kết với mentor, mentoring, bài viết, lượt lưu hoặc lịch sử tương tác. Job AI đang chờ được xóa cùng bài; nếu AI đã chạy hoặc giao dịch AI đang giữ bản ghi thì giữ bài lại. Không gọi Gemini để dọn hàng đợi.

Backend khóa và kiểm tra lại trước khi xóa. Bài vừa được duyệt, thay đổi nguồn, phát sinh liên kết, hoặc có AI chạy sẽ được giữ. Bài mới crawl sau bước xem trước không nằm trong lần xóa đó. Gửi lại cùng yêu cầu trả cùng kết quả; không quét thêm bài mới. Bảng `scholarship_cleanup_previews` lưu người thực hiện, phạm vi, thời gian và kết quả để đối chiếu.

API admin:

- `POST /api/admin/scholarships/cleanup/preview` — `{ "source_name": "YBOX" }` hoặc `null` để chọn mọi nguồn.
- `POST /api/admin/scholarships/cleanup/execute` — `{ "preview_id": "UUID nhận ở trên", "confirm_count": 25 }`.

Xóa riêng cũng kiểm tra liên kết và AI. Bài đã công khai/đã lưu trữ không được xóa vĩnh viễn qua API này; dùng Lưu trữ khi cần gỡ khỏi app.

## Hết hạn và trạng thái kiểm duyệt

Hết hạn là thuộc tính tính từ `deadline`, độc lập `pending/published/rejected/archived`. Không tự lưu trữ hoặc đổi deadline. Kỳ mới phải có thông báo/đợt tuyển thật; không kéo dài kỳ cũ để tăng số bài.

- Ngày hạn nộp vẫn còn hiệu lực đến hết ngày đó theo `Asia/Ho_Chi_Minh`, vì schema hiện lưu ngày và chưa có giờ/múi giờ riêng của đơn vị cấp.
- API danh sách công khai mặc định ẩn bài đã hết hạn, giữ bài chưa công bố hạn với nhãn rõ ràng.
- Chi tiết và mục đã lưu vẫn trả bài hết hạn đã công khai, giữ nguyên ID và các quan hệ.
- `deadline_status`: `open`, `expired`, `unknown`; thêm `is_expired`, `can_apply_for_mentoring`. `deadline` trả dạng ngày `YYYY-MM-DD`.
- API chặn tạo hồ sơ mentoring mới cho học bổng hết hạn (`409 SCHOLARSHIP_EXPIRED`), kể cả client cũ. Tiến độ mentoring, chat, đánh giá và xác nhận kết quả của hồ sơ đang có vẫn dùng bình thường.
- Android hiển thị nhãn hạn ở danh sách/mục đã lưu/chi tiết; giữ link trang chính thức và xếp hạng cũ. Màn mentor hết hạn không hiện form đăng ký mới. Danh sách tải lại khi quay về app sau khi đổi ngày; chi tiết tải lại khi mở lại màn hình.

Tham số danh sách `/api/scholarships` và `/api/admin/scholarships`:

| availability | Ý nghĩa |
| --- | --- |
| active | Chưa hết hạn, gồm chưa công bố hạn (mặc định app) |
| open | Deadline từ hôm nay trở đi |
| expired | Deadline trước hôm nay |
| unknown | Chưa có deadline |
| all | Mọi hạn nộp (mặc định admin) |

Các bộ lọc quốc gia, bậc học, khoảng deadline và phân trang vẫn kết hợp bình thường. Các bộ lọc không làm thay đổi dữ liệu.

## Kiểm tra

- Backend: `node --test --test-concurrency=2`. Kiểm tra HTTP/SQL gồm dọn trên hơn một trang, chọn nguồn, quyền admin, bảo vệ bài nhập tay/legacy/đã duyệt/liên kết, AI chờ/chạy, bản xem trước cũ, gửi lặp, deadline biên ngày Việt Nam, mục đã lưu và tiến độ mentoring sau hết hạn.
- Webadmin: `npm run test:scholarships:dom`, `npm run test:mentoring:dom`, lint và build.
- Android: `./gradlew testDebugUnitTest assembleDebug lintDebug`; có kiểm tra lọc hết hạn, reset bộ lọc, bài đã lưu/chi tiết và chặn form mentoring mới.
