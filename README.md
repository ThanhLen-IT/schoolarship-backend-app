# Global Success — Backend API

Backend của ứng dụng hỗ trợ tìm kiếm học bổng và kết nối mentor–mentee (đồ án NT118).

## Công nghệ và repository

- Node.js, Express, PostgreSQL, Socket.IO; xác thực JWT và bcrypt.
- Crawler YBOX và UIT Forum; Gemini API hỗ trợ quản trị viên chuẩn hóa dữ liệu.
- [Android](https://github.com/ThanhLen-IT/schoolarship-android-app) — nhánh develop.
- [Web Admin](https://github.com/ThanhLen-IT/scholarship-webadmin-coreui) — nhánh main.

## Chức năng trong mã nguồn

- Đăng ký, đăng nhập bằng email/username, hồ sơ, avatar, đổi và đặt lại mật khẩu.
- Thu thập, tìm kiếm, lọc, lưu, kiểm duyệt và lưu trữ học bổng; banner Home do admin chọn. Học bổng hết hạn bị ẩn mặc định khỏi danh sách, không tự xóa.
- Xác minh mentor, xếp hạng tối đa 8 mentor có điểm theo từng học bổng, hồ sơ mentoring, CV, tiến độ, yêu cầu hỗ trợ, kết quả và đánh giá.
- Cộng đồng, theo dõi người dùng, lưu bài, bình luận, nhắc tên và kiểm duyệt bài.
- Chat, thông báo trong app, Socket.IO, nhắc hạn học bổng đã lưu; hỗ trợ khách hàng.
- Quản trị tài khoản, xét duyệt, quản lý crawler, AI, thống kê và giám sát.

AI chỉ hỗ trợ đề xuất cho admin, không tự duyệt hoặc tự xác minh học bổng. Việc tích hợp Firebase, xử lý thanh toán và AI gợi ý học bổng cho sinh viên không được trình bày như các chức năng đã hoàn thành.

## Cấu trúc

| Thư mục | Vai trò |
|---|---|
| src/ | Express app, routes, controllers, services, middleware, cấu hình và tiện ích |
| database/ | Schema nền và schema xuất từ hệ thống |
| migrations/ | Các bước cập nhật schema |
| scripts/ | Khởi tạo DB, tạo admin, migration, backup, dữ liệu kiểm thử và vận hành |
| tests/ | Kiểm thử và fixture không dùng dữ liệu production |

Điểm vào: src/app.js. Các route thực tế nằm trong src/routes/ và src/app.js; không sử dụng API contract giai đoạn 1 làm tài liệu hiện hành.

## Chạy từ mã nguồn

Yêu cầu môi trường dự án: Node.js 24, npm, PostgreSQL 18. Crawler trình duyệt còn cần Chromium và các thư viện hệ thống tương ứng trên Linux.

~~~bash
git clone -b main https://github.com/ThanhLen-IT/schoolarship-backend-app.git
cd schoolarship-backend-app
npm ci
cp .env.example .env
~~~

Tạo PostgreSQL role/database trống, điền .env và khởi tạo schema/admin theo [Vận hành và triển khai](docs/OPERATIONS.md). Sau đó:

~~~bash
npm start
~~~

~~~bash
curl --fail http://127.0.0.1:5000/health
curl --fail http://127.0.0.1:5000/health/ready
curl --fail http://127.0.0.1:5000/health/midterm
~~~

Health kiểm tra tiến trình; ready kiểm tra truy cập PostgreSQL; midterm kiểm tra một số bảng/cột nghiệp vụ, không thay thế kiểm thử toàn bộ chức năng.

## Kiểm thử

~~~bash
npm test
~~~

Các test dùng môi trường/fixture kiểm thử; không dùng kết quả test làm bằng chứng đã triển khai thành công trên EC2 hoặc đã gửi email/gọi Gemini thật.

## Tài liệu cần thiết

- [Vận hành và triển khai](docs/OPERATIONS.md): DB mới, cập nhật, HTTPS, email, log và giám sát.
- [Dữ liệu kiểm thử](docs/DEMO_DATASET.md): tạo dữ liệu tổng hợp trên DB riêng.
- [AI kiểm duyệt học bổng](docs/SCHOLARSHIP_AI_REVIEW.md): cấu hình, luồng xử lý và giới hạn.

Không đưa .env thực, khóa riêng, bản dump dữ liệu cá nhân hoặc thư mục uploads riêng tư lên GitHub.
