# Ảnh bài cộng đồng

POST `/api/posts` giữ JSON cũ và thêm multipart: `title`, `content`, `image` (một ảnh JPEG/PNG/WebP, tối đa 5 MB). Client không cần nhập URL hay gọi upload riêng. Bài vẫn chờ admin duyệt; chỉ Public được hỗ trợ, không thêm chế độ riêng tư.

Ảnh được kiểm tra bằng decoder Sharp (giới hạn 20 triệu pixel), tự xoay theo EXIF, thu nhỏ giữ tỷ lệ trong 2048×2048, bỏ metadata rồi mã hóa WebP. Không nhận SVG/ảnh động, nội dung giả dạng hoặc tệp quá lớn. Tên UUID do server tạo, không dùng tên tệp từ client.

Lưu vào `media/posts` (không public static). DB giữ đường dẫn `/api/posts/images/<uuid>.webp` trong image_url. GET này kiểm tra trạng thái bài/tác giả/học bổng mỗi lần: ảnh pending/hidden chỉ tác giả hoặc admin có token được xem; ảnh của bài published hợp lệ mới đọc công khai. Không cache ảnh. Ảnh không được gắn thành công vào bài sẽ được dọn; ảnh bị ẩn còn được giữ để tác giả/admin xem, không xóa lịch sử.

Android dùng bộ chọn ảnh của máy, có quyền đọc URI, xem trước và giữ nháp khi lỗi. Nhấn giữ ảnh để đổi/bỏ. Bấm nội dung gõ ngay trên màn đăng bài, không chuyển sang TextComposer; gõ @username trực tiếp vẫn hoạt động. Public là nhãn cố định. Webadmin tải ảnh pending bằng bearer token rồi hiển thị blob, không gắn token lên URL.

Triển khai backend trước Android/webadmin. Không có migration hoặc reset DB. User chạy service cần quyền ghi media/posts. Sao lưu thêm thư mục media cùng DB, uploads và avatar. Không đưa ảnh runtime vào Git.

Test HTTP với PGlite/Sharp kiểm tra multipart, pending/public/hidden, quyền xem, ảnh lỗi/quá lớn, rollback/dọn tệp và JSON cũ. Chưa xác minh trên thiết bị thật/DB EC2.
