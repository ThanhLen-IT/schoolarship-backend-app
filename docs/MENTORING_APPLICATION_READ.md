# Đọc hồ sơ mentoring

Hai API dùng `Authorization: Bearer <access_token>`. Chỉ mentee hoặc mentor tham gia hồ sơ được đọc. Vai trò/quyền được lấy lại từ tài khoản hiện tại trong DB; JWT không tự cấp thêm quyền admin. Tài khoản bị khóa nhận 403, chưa đăng nhập nhận 401.

## Danh sách có phân trang

`GET /api/mentoring/applications/mine?page=1&limit=20`

| Tham số | Mặc định | Quy tắc |
| --- | --- | --- |
| page | 1 | Số nguyên dương |
| limit | 100 | 1–100; giữ 100 để tương thích ứng dụng cũ |
| status | all | pending, accepted, in_progress, completed, rejected, cancelled, all |
| viewer_role | all | mentor, mentee, all; lọc vai trò của người đang xem trong hồ sơ |
| scholarship_id | Không lọc | ID học bổng, số nguyên dương trong miền integer PostgreSQL |
| search | Không lọc | Tối đa 200 ký tự; tìm một phần tên học bổng, tên hoặc username hai bên; chấp nhận @username |

```json
{
  "success": true,
  "total": 125,
  "page": 1,
  "limit": 20,
  "totalPages": 7,
  "hasMore": true,
  "data": []
}
```

`data` trong ví dụ được rút gọn. `total` đếm hồ sơ thuộc người gọi sau khi lọc, trước phân trang. Sắp xếp `created_at DESC, id DESC` để những hồ sơ cùng thời gian vẫn có thứ tự xác định. Count và dữ liệu một request được đọc trong cùng snapshot; hai request khác nhau vẫn có thể thay đổi nếu có hồ sơ mới. Client nên tải lại từ trang 1 khi làm mới danh sách và tránh thêm trùng ID khi nối trang.

Không có kết quả: `total=0`, `totalPages=0`, `hasMore=false`, `data=[]`. Trang vượt cuối trả danh sách trống, giữ nguyên tổng số. Tham số không hợp lệ trả 400. Tìm kiếm dùng tham số SQL, `%` và `_` được xem là ký tự thường.

Ứng dụng cũ vẫn nhận mảng `data` và các trường cũ. Muốn hiển thị hơn 100 hồ sơ, Android cần gọi tiếp `page=2...` hoặc dùng tải thêm theo `hasMore`; backend không tự thay màn hình Android.

## Chi tiết một hồ sơ

`GET /api/mentoring/applications/:id`

Thành công trả `{ "success": true, "data": { ... } }`. Danh sách và chi tiết dùng cùng nhóm trường:

- ID hai bên, học bổng, trạng thái, giới thiệu, ngày tạo/bắt đầu/hoàn thành và kết quả học bổng đã xác minh.
- `viewer_role`, `has_cv`; tên, username và avatar hai bên.
- `scholarship_title`, `scholarship_deadline`, `scholarship_status`.
- Lần nộp kết quả mới nhất: `outcome_submission_id`, `outcome_submission_status`, `submitted_outcome`, `outcome_review_note`.
- Đánh giá mới nhất khớp đúng hồ sơ và hai bên: `review_id`, `review_rating`, `review_comment`. Dữ liệu lịch sử có nhiều đánh giá không làm lặp hồ sơ.

ID sai trả 400. Hồ sơ không tồn tại hoặc không thuộc người gọi đều trả cùng 404. Admin không tham gia hồ sơ cũng nhận 404 ở API này; luồng admin kiểm duyệt kết quả vẫn dùng API quản trị riêng.

Hồ sơ mentoring đã có vẫn xem được khi học bổng hết hạn hoặc lưu trữ. Nếu học bổng đã bị xóa, các trường học bổng có thể là null; hồ sơ vẫn xem được. Quy tắc tạo hồ sơ mới không thay đổi.

## Tệp và quyền riêng tư

Cả hai API trả `Cache-Control: private, no-store`, không trả đường dẫn CV/bằng chứng, email hay mật khẩu. Dùng API tải tệp có xác thực hiện có:

- `GET /api/mentoring/applications/:id/cv`: hai bên tham gia.
- `GET /api/mentoring/outcome-submissions/:id/evidence`: người nộp hoặc admin theo quyền hiện có; mentor không tự có quyền đọc bằng chứng riêng tư.

## Kiểm tra và cập nhật

`node --test tests/mentoringApplicationRead.test.js` chạy HTTP với middleware xác thực thật trên PostgreSQL nhúng PGlite, dùng schema-v2 đầy đủ. Kiểm tra 125 hồ sơ, hơn một trang, bộ lọc, hai vai trò, hồ sơ ngoài quyền, tài khoản khóa, dữ liệu lịch sử, nhiều đánh giá, không lộ đường dẫn và đầu vào không hợp lệ.

Đợt sửa này không thêm migration, không tạo lại DB, không thay đổi giao diện và không gọi Gemini thật. Sau khi PR được merge, cập nhật backend trên EC2 trong thư mục repo:

```bash
git switch main
git pull --ff-only origin main
npm ci
sudo systemctl restart scholarship-api.service
curl --fail -sS --retry 10 --retry-connrefused --retry-delay 1 \
  http://127.0.0.1:5000/health/ready
```

Không chạy `npm start` song song với service. Nếu DB chưa chạy các migration hiện có trên main, sao lưu và chạy quy trình migration của dự án trước khi sử dụng; không dùng `init:fresh` cho DB cần giữ dữ liệu. Hướng dẫn AI tại [AI_FUNDING_CONTINENT.md](AI_FUNDING_CONTINENT.md).
