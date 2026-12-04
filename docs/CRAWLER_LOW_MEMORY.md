# Crawl trên EC2 ít RAM

Crawler YBOX dùng một tab, đọc lần lượt và lưu từng bài thành công vào DB trước khi đọc bài tiếp theo. Bộ đếm trong `scholarship_crawl_logs` được cập nhật sau mỗi bài; bài mới vẫn ở trạng thái `pending` để admin duyệt. Danh sách URL vẫn được thu thập trước khi bắt đầu đọc chi tiết.

Ảnh, video và font bị chặn trong trình duyệt crawler; HTML bài viết vẫn giữ URL ảnh gốc. JavaScript, CSS và API của trang tiếp tục được tải để phân trang hoạt động.

Mỗi bài có tối đa hai lần thử, chỉ thử lại khi timeout. Nếu điều hướng timeout nhưng đúng URL đã tải được nội dung `#post-content`, crawler sử dụng nội dung đó. Bài thiếu nội dung hoặc lỗi không được lưu trống; lượt crawl tiếp tục và báo `completed_with_errors`. Một lần thử vẫn có thể mất 30 giây điều hướng và 15 giây đợi nội dung: cơ chế thử lại tăng khả năng thu thập, không bảo đảm đợt chạy nhanh hơn.

Khi chạy lại, URL đã có trong DB được bỏ qua trước khi tải chi tiết. Ràng buộc `ON CONFLICT (source_url) DO NOTHING` tiếp tục chống trùng lúc ghi. Không có thao tác ghi đè hoặc xóa dữ liệu đã duyệt.

Không cần migration cho thay đổi này. Chỉ cập nhật và restart sau khi đợt crawl cũ hoàn tất, vì code cũ vẫn giữ nội dung đến cuối đợt. Nếu tiến trình phiên bản mới bị dừng, các bài đã ghi vẫn còn; những bài đang đọc chưa được lưu có thể thu thập lại ở lần sau. Đây chưa phải cơ chế tự khôi phục hàng đợi/log sau restart.

Giảm số bài mỗi đợt không loại bỏ mức RAM nền của Chromium. Với máy khoảng 1 GB đang dùng swap mạnh, tránh chạy AI và nhiều công việc khác cùng lúc; cân nhắc tăng RAM hoặc chạy crawler ở máy riêng.
