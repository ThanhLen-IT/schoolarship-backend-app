# Ba P2 sau rà soát đồ án

## 1. Mentor đúng học bổng đang chọn

Luồng P1 đã bổ sung `scholarship_id` từ Android đến API chi tiết mentor. Danh sách, phí, đánh giá và số lượt đánh giá được lấy theo xác minh của học bổng được chọn, không dùng xác minh mới nhất của học bổng khác. Mentor trả cả username, không trả email qua API công khai.

Test P2 tạo cùng một mentor có mức phí 100 và 200 ở hai học bổng, hai đánh giá trung bình 4 ở học bổng A và một đánh giá 1 ở B. API phải trả đúng từng nhóm; học bổng chưa có xác minh được duyệt trả 404. Giữ các kiểm tra Top 8 và luồng đăng ký của P1.

## 2. Thiếu link chính thức không được công khai

- Crawler/admin vẫn có thể tạo bài chờ duyệt chưa có `official_url`; không tự đoán link.
- Trước khi công khai, cần lưu link **trang thông báo chính thức của trường/đơn vị cấp**. Link form, mạng xã hội và bài tổng hợp YBOX không thay thế trang này. Link nguồn vẫn nằm riêng ở `source_url`.
- Cả API duyệt thông thường và API duyệt của crawler dùng cùng kiểm tra; gửi link chỉ trong body yêu cầu duyệt không thay thế việc lưu/sửa bài.
- Thiếu link trả `422 SCHOLARSHIP_OFFICIAL_URL_REQUIRED`; link không hợp lệ trả 400. API kiểm tra trùng cũng trả 422 nếu chưa có link, thay vì trả mảng rỗng gây hiểu nhầm là không trùng.
- Migration `20261203_publication_official_url.sql` chặn ghi mới ở trạng thái published hoặc xóa link khỏi bài published tại database, kể cả ghi SQL trực tiếp. Không xóa dữ liệu hoặc tự điền link cho bài đã có trước migration. Bài cũ thiếu link vẫn được giữ và được webadmin cảnh báo để bổ sung.
- Quy tắc chống trùng cũ tiếp tục áp dụng: URL chính thức đã chuẩn hóa + đợt/năm được xác nhận. Hai kỳ khác nhau có thể cùng URL. Không suy đoán năm từ deadline, không dùng tiêu đề làm khóa duy nhất.
- Khác URL vẫn có thể là cùng một chương trình; admin cần đối chiếu nguồn. Có URL hợp lệ không tự chứng minh đó là đơn vị cấp học bổng.
- Webadmin chỉ rõ bài thiếu link, chặn nút duyệt khi trống và yêu cầu link khi sửa bài đã công khai. Kết quả kiểm tra trùng cũ không tiếp tục hiện sau khi đổi URL/đợt.

## 3. Giới hạn đăng ký tài khoản

`POST /api/auth/register`: tối đa **10 lần gọi mỗi IP trong cửa sổ 15 phút**, gồm cả yêu cầu thành công và thất bại. Vượt mức trả HTTP 429, `Retry-After`, `retry_after_seconds` và lời nhắc thời gian chờ. Giới hạn chạy trước controller, truy vấn đăng ký và bcrypt.

Email/username đã tồn tại được kiểm tra trước bcrypt; trường hợp trùng trả 409 và không băm lại. Unique indexes vẫn xử lý cuộc đua giữa hai đăng ký đồng thời. Chuẩn hóa email/username, kiểm tra mật khẩu và quyền user mặc định giữ nguyên.

Backend chỉ tin proxy loopback như cấu hình hiện có; không tin tùy ý `X-Forwarded-For` từ Internet. Giới hạn nằm trong tiến trình API. Nếu chạy nhiều API instance, cần giới hạn chung ở reverse proxy hoặc kho dùng chung. Tạo dataset demo nhiều tài khoản bằng script seed đã được kiểm soát, không tắt giới hạn đăng ký công khai.

## Cập nhật

Sau khi merge PR backend #25 và webadmin #9: backup DB, cập nhật code, chạy `npm run migrate:mobile`, khởi động lại backend rồi cập nhật webadmin. Không tạo lại DB và không thay dữ liệu EC2 chỉ bằng việc merge. Android không có thay đổi mới ở đợt P2; dùng luồng P1 đã truyền scholarship_id.

## Kiểm tra

Backend: `node --test --test-concurrency=2`, gồm kiểm tra HTTP/PostgreSQL, dữ liệu cũ khi migration chạy lại, hai nguồn trùng một chương trình, hai kỳ tuyển, thông tin mentor theo học bổng và giới hạn đăng ký trước bcrypt. Các fixture học bổng công khai có URL riêng để tuân thủ quy tắc mới.

Webadmin: `npm run test:publication:dom`, `npm run test:scholarships:dom`, `npm run test:mentoring:dom`, `npm run lint`, `npm run build`.

Không gọi Gemini, gửi email hoặc sửa DB EC2 trong các kiểm tra này.
