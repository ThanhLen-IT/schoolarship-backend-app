# AI hỗ trợ kiểm duyệt học bổng

Chức năng nằm trong Backend và Web Admin. Không phải AI gợi ý học bổng cho sinh viên.

## Cấu hình

Chạy migration trên DB tương thích trước khi bật. Trong private .env của backend:

~~~dotenv
SCHOLARSHIP_AI_ENABLED=true
GEMINI_API_KEY=YOUR_PRIVATE_KEY
GEMINI_MODEL=YOUR_AVAILABLE_STRUCTURED_OUTPUT_MODEL
~~~

Chọn model Gemini thực sự hỗ trợ generateContent và structured JSON output với tài khoản đang dùng; không ghi cứng tên model chưa kiểm tra. Khởi động lại backend. Khi tắt AI, chức năng quản lý học bổng thông thường vẫn dùng được.

## Luồng thực hiện

1. Crawler đưa nội dung bài vào DB ở trạng thái pending; admin chọn bài hoặc tập bài theo bộ lọc để phân tích.
2. Backend chuẩn hóa HTML/văn bản/liên kết nguồn, gọi Gemini API qua dịch vụ scholarshipAiProvider, yêu cầu JSON có cấu trúc.
3. Backend kiểm tra schema, trường được phép, ngày, danh mục, dẫn chứng và URL; kết quả lưu vào hàng đợi/bản đề xuất trong PostgreSQL.
4. Web Admin hiển thị giá trị trước/sau, dẫn chứng, trường thiếu hoặc không hợp lệ. Admin chọn trường áp dụng và kiểm tra nội dung.
5. Backend kiểm tra phiên bản dữ liệu, chống áp dụng kết quả đã cũ, ghi thay đổi trong transaction. Admin duyệt bài riêng sau khi đối chiếu.

Code chính: src/utils/scholarshipAiOutput.js, src/services/scholarshipAiProvider.js, src/services/scholarshipAiReviewService.js, src/controllers/scholarshipAiController.js. Các route admin nằm trong src/routes/.

## Giới hạn và kiểm tra

- Không gửi hồ sơ người dùng sang Gemini, không đưa API key cho client.
- AI không tự công khai/xóa học bổng, không tự xác minh nguồn thật.
- Chỉ đề xuất URL có căn cứ trong nội dung/link nguồn; link form không thay thế trang thông báo chính thức.
- Phân biệt mức tài trợ và loại chương trình; không tự gán toàn phần khi thiếu dữ liệu. Châu lục có thể suy từ quốc gia có căn cứ; admin xác nhận.
- Phân tích theo lô vẫn xử lý từng bài qua hàng đợi, không ghép hàng trăm bài thành một prompt. Lỗi hoặc thiếu dữ liệu không được coi là đã xử lý thành công.
- Kiểm thử bằng npm test; kiểm tra một bài thật từ Web Admin khi đã cấu hình API key và model. Chỉ ghi nhận kết quả thực tế, không coi fixture/mock là bằng chứng đã gọi Gemini thật.
