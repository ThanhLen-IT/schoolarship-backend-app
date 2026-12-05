# Nội dung Home

## Banner do admin chọn

- `GET /api/scholarships/featured` công khai, tối đa 5 bài, theo `home_featured_order` tăng dần. Không tự chọn bài thay thế.
- Admin cập nhật `PUT /api/admin/scholarships/:id`, trường `home_featured_order`: số nguyên 1..5 hoặc null để gỡ.
- Mỗi vị trí chỉ một bài. Trùng vị trí trả 409 `HOME_BANNER_SLOT_OCCUPIED`, toàn bộ cập nhật bị hủy.
- Chỉ chọn bài published, có deadline và còn hạn theo ngày Việt Nam. Bài hết hạn không xuất hiện trong API ngay khi đọc, không phụ thuộc lịch chạy nền.
- Đổi trạng thái/hạn nộp làm bài không hợp lệ sẽ gỡ vị trí. Nếu chỉ thời gian trôi qua, vị trí cũ vẫn được giữ trong DB; admin lọc `home_featured=true` để gỡ rồi chọn bài khác.
- Lọc quản trị `home_featured=true|false`: đã/chưa được gán vị trí, kể cả bài đã hết hạn.

## Hai hàng bên dưới

Android lấy tối đa 5 học bổng công khai theo `sort=deadline_asc`, rồi thẻ Xem tất cả. Lấy `GET /api/mentors?featured=true&page=1&limit=5` cho hàng Mentor nổi bật, rồi thẻ Xem tất cả mentor. Vuốt tới cuối không tự chuyển màn.

Mentor phải đang hoạt động, đã xác minh, có dịch vụ approved thuộc học bổng published, có hạn nộp và còn hạn; có ít nhất 5 đánh giá từ hồ sơ mentoring completed đúng người tham gia. Sắp theo điểm trung bình giảm dần, số đánh giá giảm dần, ID tăng dần. Phản hồi có `featured_criteria` để Android nhận biết backend đã hỗ trợ tiêu chí. Điểm ở Home là toàn bộ đánh giá hợp lệ; bấm mở hồ sơ tổng quát với cùng phạm vi đánh giá. Quy tắc top 8 theo từng học bổng không đổi.

## Triển khai

Cập nhật backend trước, chạy:

```bash
npm run backup:db
sudo systemctl stop scholarship-api.service
npm run migrate:mobile
sudo systemctl start scholarship-api.service
curl --fail -sS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/health/ready
```

Chỉ tiếp tục bước sau khi lệnh trước thành công; nếu migration lỗi, đọc lỗi và khởi động lại service với bản code phù hợp. Migration `20261205_home_featured_scholarships.sql` thêm cột nullable và ràng buộc, không tạo lại DB, không tự gán banner. Sau đó cập nhật webadmin, vào học bổng đã duyệt → Xem / sửa → Banner trên Home → chọn vị trí → Lưu. Cuối cùng cập nhật Android.

Kiểm tra: `npm test` gồm PostgreSQL/PGlite thực thi migration, xung đột vị trí, quyền admin, hạn nộp, bộ lọc và tiêu chí mentor.
