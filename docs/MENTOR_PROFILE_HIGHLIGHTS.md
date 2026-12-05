# Học bổng nổi bật trên hồ sơ mentor

GET /api/mentors/:id/highlights (công khai) trả tối đa 3 tag cho mentor hoạt động, dịch vụ approved và học bổng published. Dùng đúng truy vấn và thuật toán bảng xếp hạng hiện tại để tính hạng; chỉ lấy người nằm trong danh sách Top 8 có điểm. Không dùng XP/huy hiệu mẫu, không xếp hạng toàn hệ thống.

Thứ tự: hạng nhỏ nhất, điểm cao nhất, ID học bổng tăng dần. Mỗi tag có scholarship_id, title, rank, ranking_score, ranking_status. Android đánh dấu hạng provisional là tạm tính; không có dữ liệu/không vào Top 8 thì ẩn tag. API không trả email, minh chứng hay số liệu cá nhân của các mentor khác. Một truy vấn LATERAL lấy các học bổng đã được mentor xác minh, không gọi HTTP theo từng bài.

Bản Android tương ứng bỏ thẻ Ranking/XP ở menu Profile. Chuông Home/Profile lấy unread_count từ API thông báo đã có, cập nhật khi vào màn và khi nhận realtime; cap nhãn 99+. Danh sách hiển thị tổng, số chưa đọc và trạng thái bằng chữ/màu/nền. Đọc một mục hoặc tất cả cập nhật hiển thị; API vẫn kiểm tra chủ sở hữu như trước.

Triển khai backend trước Android. Không cần migration DB cho thay đổi này. Kiểm tra npm test và Android testDebugUnitTest/assembleDebug/lintDebug; vẫn cần kiểm tra thiết bị thật sau triển khai.
