# Nguồn học bổng UIT Forum

Nguồn `uit-forum` đọc chuyên mục công khai:
https://forum.uit.edu.vn/c/ho-tro-doi-song/hoc-bong-giai-thuong-giao-luu/31

## Sử dụng

Sau khi cập nhật backend, chạy `npm run migrate:mobile` nếu máy chủ chưa có các migration hiện tại, rồi khởi động lại `scholarship-api.service`.
Webadmin lấy danh sách nguồn từ API nên tự hiển thị **UIT Forum** trong **Crawler học bổng → Chọn nguồn**.
Chọn nguồn đó hoặc **Tất cả nguồn đang bật**, rồi chạy crawler.
API tương đương: `POST /api/admin/crawler/run` với admin JWT và body `{"sourceKey":"uit-forum"}`.

Các bài mới ở trạng thái `pending`. Dùng AI đề xuất thông tin → đối chiếu điều kiện, bậc học, deadline → áp dụng → duyệt.
Không cần thay đổi Android hay cấu trúc DB để thêm nguồn này.

## Thu thập

- Dùng JSON công khai của Discourse: URL chuyên mục thêm `.json` và `/t/{topic_id}.json`.
- Theo `more_topics_url`, tối đa 8 trang và 100 bài ứng viên/lượt; nghỉ 1 giây giữa các yêu cầu.
  Chỉnh `maxPages`, `maxItems` trong `src/config/crawlerConfig.js` nếu cần. Không cam kết số bài còn hạn sau khi duyệt.
- Chỉ đọc bài mở đầu (`post_number=1`), không nhập trả lời, thảo luận hoặc danh sách sinh viên được đăng trong phản hồi.
- Lưu URL chuẩn theo ID chủ đề để tránh trùng khi tiêu đề/slug thay đổi; chạy lại không ghi đè bài đã nhập hoặc admin chỉnh sửa.
- Giữ HTML nguồn và tạo HTML sạch bằng bộ sanitizer dùng chung. Không tự tải file đính kèm.
- Không dùng tài khoản, cookie hay nội dung yêu cầu đăng nhập; lỗi 403/404 hoặc thiếu nội dung được ghi nhận, không vượt quyền truy cập.
- Chỉ theo phân trang đúng host/chuyên mục; không theo HTTP redirect. Lỗi từng bài hoặc trang sau vẫn giữ các bài đã lấy được và báo `completed_with_errors`.

## Phân loại và giới hạn

Bộ lọc ứng viên dựa trên tiêu đề có học bổng/scholarship/fellowship; bỏ danh mục, hỏi đáp, danh sách, kết quả và vay vốn rõ ràng.
Chi tiết bài phải có nội dung đề cập học bổng. Đây là bộ lọc sơ bộ, không thay bước kiểm duyệt.
Không loại chỉ vì nhãn tuyển dụng/internship: ví dụ bài **Marvell Vietnam Excellence Scholarship 2027** trên UIT có cả hai nhãn này nhưng thông báo học bổng thật.

Không mặc định tất cả bài là cử nhân hoặc học tại Việt Nam chỉ vì được đăng trên UIT.
`study_levels` ban đầu là `["unknown"]`, country/continent/deadline để trống để AI/admin xác nhận từ nội dung.
Điều kiện chỉ dành cho sinh viên UIT, giới tính, năm học, ngành hoặc hoàn cảnh phải giữ trong yêu cầu xét tuyển khi biên tập.
Bài có nội dung chủ yếu là ảnh hoặc file đính kèm có thể thiếu thông tin; cần admin đọc nguồn, không tự suy đoán hoặc đổi hạn nộp.

Kiểm tra: `node --test tests/uitForumCrawler.test.js tests/yboxContent.test.js` và `npm test`.
