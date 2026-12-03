# AI hỗ trợ kiểm duyệt học bổng

Chức năng bổ sung vào luồng crawler → bản nháp → admin duyệt → Android.
Không cần thay đổi Android: các trường đã được admin áp dụng và duyệt đi qua API học bổng hiện có.

Quy tắc kiểm tra loại tài trợ, suy châu lục có dẫn chứng và xử lý kết quả AI cũ: [AI_FUNDING_CONTINENT.md](AI_FUNDING_CONTINENT.md).

## Bật trên backend

1. Lấy code `main` sau khi PR backend cần dùng đã được merge, cài dependency bằng `npm ci` nếu cần.
2. Chạy `npm run migrate:mobile` bằng DB user có quyền tạo bảng/index. Migration AI thêm bảng, không xóa dữ liệu học bổng.
3. Thêm vào `.env` trên máy chủ, không đưa API key vào Git hoặc webadmin:

   ```dotenv
   SCHOLARSHIP_AI_ENABLED=true
   GEMINI_API_KEY=YOUR_SERVER_SIDE_KEY
   GEMINI_MODEL=YOUR_AVAILABLE_STRUCTURED_OUTPUT_MODEL
   ```

   Thay model bằng tên model Gemini hỗ trợ `generateContent` và structured JSON output mà tài khoản đang được sử dụng.
   Tên model không chứa tiền tố `models/`. API thực tế dùng REST, không thêm SDK/dependency.

4. Khởi động lại backend. Với service hiện tại: `sudo systemctl restart scholarship-api`.
5. Khi cài lần đầu, dùng webadmin đã tích hợp chức năng AI và build bằng `npm ci`, `npm run build`. Bản bổ sung loại tài trợ/châu lục chỉ cần cập nhật backend; không yêu cầu thay giao diện.
6. Vào **Quản lý học bổng**, lọc **Chờ duyệt**. Chọn phân tích các bài trên trang hoặc mở **Xem / sửa → Phân tích bằng AI**.

Bộ lọc **Kiểm duyệt AI → Có vấn đề cần kiểm tra** tìm trên toàn bộ dữ liệu đã phân tích, giúp admin tập trung vào các ngoại lệ.

Nếu thiếu cấu hình, API báo 503 và giao diện thông báo chức năng chưa bật.
Nếu thiếu migration, API hướng dẫn chạy migration. Không cần bật AI để các chức năng cũ tiếp tục hoạt động.

## Đầu vào → API AI → code đầu ra

- `src/utils/scholarshipAiOutput.js`: lấy HTML gốc (hoặc HTML hiện tại nếu chưa có bản gốc), loại HTML không an toàn, tạo văn bản và danh sách link nguồn; giới hạn 60.000 ký tự và báo rõ khi cắt ngắn.
- `src/services/scholarshipAiProvider.js`: gọi Gemini bằng API key phía server, yêu cầu JSON Schema. Nội dung bài là dữ liệu không đáng tin, không được dùng làm chỉ dẫn cho model. Không gửi hồ sơ người dùng.
- `processAiOutput`: kiểm tra cấu trúc, allowlist trường, ngày thực, độ dài, danh mục bậc học và dẫn chứng có trong nguồn; chỉ chấp nhận link xuất hiện ở nguồn. Đề xuất không đủ điều kiện vẫn được hiển thị với lý do và không được áp dụng.
- `src/services/scholarshipAiReviewService.js`: hàng đợi, lưu bản nháp, dùng lại kết quả không đổi, kiểm tra phiên bản dữ liệu và áp dụng các trường được admin chọn trong transaction.
- Webadmin: hiển thị trước/sau, đoạn dẫn chứng, trường thiếu, chọn từng trường hoặc tất cả đề xuất hợp lệ rồi áp dụng. Admin vẫn chỉnh sửa và duyệt theo quy trình cũ.

Dẫn chứng trùng văn bản chỉ xác nhận xuất xứ; không bảo đảm AI hiểu đúng. Phải đối chiếu nguồn khi duyệt các thông tin quan trọng.
Chức năng kiểm tra nhất quán với nội dung đã crawl, không tự xác minh tính xác thực của bài với website chính thức.
Không tự xuất bản, xóa học bổng, sửa source URL/HTML hoặc sửa thông tin quản trị.

## Hàng đợi và xử lý số lượng lớn

- API gửi ID trực tiếp vẫn nhận tối đa 100 ID/lượt. Webadmin chọn 20/50/100 bài mỗi trang và có nút phân tích các bài chờ duyệt trên trang hiện tại.
- Nút **Phân tích theo bộ lọc** chọn bài chờ duyệt trên mọi trang, mặc định 200 bài/lượt, có thể chọn 50/100/200/500. Backend lấy một tập ID cố định trước khi đưa vào queue; không lặp qua phân trang đang bị trạng thái AI thay đổi.
- Bộ lọc nguồn dùng `source_name` chính xác sau khi bỏ khoảng trắng đầu/cuối. `GET /sources` lấy tên nguồn và số bài thực có trong DB, gồm cả nguồn nhập tay; không hardcode chỉ YBOX/UIT. Tất cả nhóm crawler YBOX cùng thuộc nguồn YBOX.
- Nếu chưa chọn bộ lọc AI, batch dùng `unprocessed` để lượt sau lấy tiếp bài chưa phân tích. Nếu chọn trạng thái AI cụ thể, batch tôn trọng trạng thái đó; bài đã có kết quả phù hợp hoặc đang chạy có thể được dùng lại. Batch chỉ hỗ trợ trạng thái học bổng pending (hoặc bỏ trống); nguồn, từ khóa, quốc gia, loại, bậc học, ngành và khoảng deadline áp dụng giống danh sách admin.
- Khi hết bài phù hợp, batch trả 200, `matched: 0`, không phát sinh job. Bài thiếu nội dung được báo skipped, không tự ghi nhận là đã phân tích.
- Có thể gửi nhiều lượt cho 1.000 bài; không gửi cả 1.000 bài trong một prompt.
- Queue được lưu trong PostgreSQL. Mỗi worker xử lý một bài, đợi 3 giây sau lượt xử lý; timeout API 45 giây.
- Một học bổng chỉ có một lượt `queued/running`; kết quả gần nhất đã hoàn thành trên cùng dữ liệu và model được dùng lại, tránh gọi AI lặp.
- Lượt đang gọi bị gián đoạn được đánh dấu lỗi sau khi lease hết 2 phút; admin chủ động thử lại. Không tự gọi lại vì yêu cầu cũ có thể đã bị tính phí.
- Chỉnh dữ liệu sau khi phân tích làm kết quả thành `stale`. API áp dụng sẽ trả 409; phân tích lại để không ghi đè chỉnh sửa mới.
- Chỉ phân tích và áp dụng cho `pending`. Bài thiếu nội dung nguồn hoặc đã xử lý được bỏ qua, có lý do.
- Cần theo dõi hạn mức của tài khoản Gemini; không có cam kết chi phí hoặc độ chính xác.

## API (admin JWT)

| Method | URL sau `/api/admin/scholarships` | Nội dung |
|---|---|---|
| GET | `/sources` | Các nguồn thực có trong DB và tổng số bài theo nguồn (mọi trạng thái) |
| GET | `/ai/status` | Cấu hình khả dụng và số lượng theo trạng thái, không trả key |
| GET | `/ai/reviews?scholarship_ids=1,2` | Kết quả mới nhất của tối đa 100 bài |
| POST | `/ai/reviews` | Body `{ "scholarship_ids": [1, 2] }`; 202 + reviews/skipped |
| POST | `/ai/reviews/batch` | Body `{ "filters": { "source_name": "YBOX", "status": "pending" }, "limit": 200 }`; tối đa 500, 202 nếu có review hoặc 200 nếu không có bài; trả reviews/skipped/matched/limit |
| GET | `/:id/ai-review` | Kết quả mới nhất hoặc `null` |
| POST | `/:id/ai-review` | Xếp một bài vào hàng đợi hoặc lấy lại kết quả còn dùng được |
| POST | `/:id/ai-review/apply` | Body `{ "review_id": "1", "fields": ["country", "study_levels"] }` |

Danh sách admin hỗ trợ `GET /api/admin/scholarships?source_name=YBOX&page=1&limit=100`.
Nguồn áp dụng cho cả rows và total, trước phân trang. Endpoint batch chỉ nhận các khóa bộ lọc
được cho phép và giá trị chuỗi; từ chối status khác pending, limit không nguyên/ngoài 1–500,
bộ lọc AI/ngày không hợp lệ. Mọi endpoint trên yêu cầu admin JWT.

Cập nhật backend/webadmin nhánh `feat/admin-console-completion`; restart backend và webadmin.
Có bảng tiến độ lô AI và giám sát mới: chạy npm run migrate:mobile trước khi restart. Không tạo lại DB. Chi tiết tại docs/ADMIN_COMPLETION.md.

`apply` chỉ lấy giá trị đã kiểm tra trong DB, không nhận giá trị do client gửi; giữ `pending` và HTML gốc.
Lịch sử lưu admin yêu cầu, model, thời điểm, kết quả, admin áp dụng và các trường đã chọn.
Sau khi áp dụng, gọi API duyệt hiện có nếu admin muốn xuất bản.

## Kiểm tra và demo

```bash
node --test tests/scholarshipAiOutput.test.js tests/scholarshipAiReview.test.js
npm test
```

Các test sử dụng dữ liệu mô phỏng phản hồi AI và PostgreSQL nhúng PGlite, không cần key, không phát sinh lượt gọi trả phí.
Kiểm tra HTTP phân quyền, migration lặp lại, hàng đợi/cache, xử lý lỗi, dẫn chứng, apply chọn lọc, bảo toàn bản gốc và chặn kết quả cũ.

Demo thật: crawl bài → phân tích AI → xem các đề xuất → chọn trường → áp dụng → duyệt → Android hiển thị dữ liệu.
Để đo mức giảm công kiểm duyệt, dùng một tập bài đã có đáp án do người kiểm tra xác nhận; ghi số trường đúng/sai, thời gian duyệt và số trường phải sửa.

Tài liệu nhà cung cấp:
- https://ai.google.dev/api/generate-content
- https://ai.google.dev/gemini-api/docs/structured-output
