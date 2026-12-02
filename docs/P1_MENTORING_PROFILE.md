# Hoàn thiện luồng mentoring và hồ sơ (1A – 2A – 3A – 4A)

## Hành vi

- Android: một luồng đăng ký Mentee duy nhất: chọn học bổng công khai → chọn mentor đã được duyệt cho học bổng đó → gửi CV PDF và giới thiệu. Màn hình đăng ký cũ chuyển sang luồng này.
- Danh sách `/api/mentors?scholarship_id=...` gồm mọi mentor đã được duyệt, kể cả mentor chưa có điểm. Tìm theo tên, trường hoặc username; có phân trang. Top 8 vẫn chỉ chứa tối đa tám mentor có đủ dữ liệu thật để tính điểm.
- Hồ sơ và đánh giá mentor được tải theo học bổng đã chọn, tránh dùng mức phí/hồ sơ xác minh của học bổng khác.
- Sau khi mentee xác nhận hoàn thành mentoring, mentee gửi kết quả `awarded` hoặc `not_awarded`, PDF minh chứng tối đa 5 MB và ghi chú không bắt buộc.
- Admin xem minh chứng trong webadmin → **Kết quả học bổng** rồi duyệt hoặc từ chối có lý do. Từ chối cho phép gửi lại; lịch sử cũ được giữ. Chỉ một minh chứng đang chờ duyệt cho mỗi hồ sơ.
- Chỉ kết quả đã được admin duyệt mới cập nhật `scholarship_outcome` và tỷ lệ thành công; gửi/từ chối không làm tăng điểm. Xếp hạng vẫn cần các chỉ số đánh giá, hoàn thành và phản hồi; không tự gán điểm cho mentor mới.
- Admin không tự xét duyệt hồ sơ mà mình tham gia. Duyệt lặp hoặc hai lần duyệt đồng thời không được ghi hai kết quả.
- PDF kết quả chỉ mentee gửi hồ sơ và admin được tải sau xác thực; không công khai `uploads`. Mentor chỉ xem trạng thái/kết quả và ghi chú xét duyệt trong hồ sơ mentoring.
- Android cho sửa họ tên, username, trường, ngành, giới thiệu, kỹ năng và chọn ảnh đại diện. Dữ liệu chưa có hiển thị trạng thái trống; bỏ số liệu/học vấn/kinh nghiệm mẫu và chỉ hiện dấu mentor khi tài khoản đã được xác minh.

## API kết quả

| Phương thức | Đường dẫn | Quyền / nội dung |
|---|---|---|
| POST | `/api/mentoring/applications/:id/outcome-submissions` | Mentee sở hữu; multipart `outcome`, `note`, `evidence_file` |
| GET | `/api/mentoring/outcome-submissions/:id/evidence` | Mentee sở hữu hoặc admin |
| GET | `/api/admin/mentoring/outcome-submissions?status=pending&page=1&limit=20` | Admin; status pending/approved/rejected/all |
| GET | `/api/admin/mentoring/outcome-submissions/:id/evidence` | Admin |
| PATCH | `/api/admin/mentoring/outcome-submissions/:id/review` | Admin; `{ "decision": "approved" hoặc "rejected", "note": "..." }`; từ chối cần lý do |

`GET /api/mentoring/applications/mine` thêm `outcome_submission_id`, `outcome_submission_status`, `submitted_outcome`, `outcome_review_note` cùng kết quả xác nhận hiện có.

API cũ `PATCH /api/admin/mentoring/applications/:id/outcome` yêu cầu `submission_id`, `decision`, `note`; không còn cho nhập thẳng kết quả mà bỏ qua minh chứng. Các kết quả đã xác nhận trước migration được giữ nguyên.

## Cập nhật EC2

Backup và lấy code backend mới trước, rồi chạy trong thư mục backend:

```bash
npm ci
npm run backup:db &&
sudo systemctl stop scholarship-api.service &&
npm run migrate:mobile &&
sudo systemctl start scholarship-api.service
curl -sS --retry 10 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/health/ready
```

Nếu migration lỗi, dừng kiểm tra lỗi trước khi khởi động lại. Migration `20261202_mentoring_outcome_submissions.sql` bổ sung bảng; không xóa hay tạo lại DB. Sao lưu riêng `uploads` và `media` để giữ CV, minh chứng, avatar.

Cập nhật webadmin và Android sau backend/migration. Android dùng nhánh `develop`; không chuyển sang `main` trống. Khi tự kiểm tra, dùng tài khoản mentee, mentor đã duyệt và admin riêng biệt.

## Kiểm tra

`node --test --test-concurrency=2` bao gồm kiểm tra HTTP/SQL thực bằng PGlite: mentor chưa xếp hạng, CV, sửa hồ sơ, quyền PDF, chặn gửi trước hoàn thành, từ chối/gửi lại, duyệt đồng thời, cache xếp hạng và tỷ lệ 50% khi một người đạt/một người không đạt.

Webadmin: `npm run test:mentoring:dom`, `npm run lint`, `npm run build`.
Android: `./gradlew testDebugUnitTest assembleDebug lintDebug` (bao gồm Robolectric cho chỉnh hồ sơ, chọn mentor mới, gửi CV, từ chối/gửi lại minh chứng).

Các kiểm tra này dùng dữ liệu giả lập riêng; không gửi email, gọi Gemini hoặc đổi DB EC2.
