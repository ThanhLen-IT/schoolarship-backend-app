# Top 8 mentor và username

## Triển khai

Tại backend EC2 sau khi lấy code đã merge:

```bash
npm ci
npm run backup:db
sudo systemctl stop scholarship-api.service
npm run migrate:mobile && sudo systemctl start scholarship-api.service
```

Migration `20261201_post_mentions.sql` chỉ thêm bảng và chỉ mục; không xóa DB hay tạo lại admin. Phải migrate trước khi bật code mới vì API bài viết đọc bảng nhắc tên. `database/schema-v2.sql` cũng đã cập nhật để khởi tạo DB mới.

## Ranking

`GET /api/mentors/ranking?scholarship_id=12` trả tối đa 8 mentor có điểm và đã được duyệt cho đúng học bổng. Dùng cách tính điểm, mức độ tin cậy và thứ tự phụ hiện tại. Khi đồng điểm, số mẫu rồi ID mentor quyết định thứ tự chọn đủ 8 người; không mở rộng danh sách vì đồng hạng. Mentor thiếu dữ liệu không được bổ sung để đủ 8.

Giới hạn áp dụng trước phân trang: `limit=100` vẫn chỉ trả 8; `page=2&limit=100` không lấy được mentor thứ 9. `total` là số mentor trong top 8; `ranking_limit=8`. Trang nhỏ hơn 8 vẫn được hỗ trợ để tương thích client cũ.

## Username

- `PUT /api/users/profile` với `{"username":"@LeN123"}` lưu `len123`.
- 3–30 chữ cái ASCII, số hoặc gạch dưới; không phân biệt hoa/thường; không trùng tài khoản khác (409).
- Hiển thị `@len123`, không đổi `full_name` hoặc ID tài khoản.
- `POST /api/auth/login` nhận `{"identifier":"@len123","password":"..."}`; cách đăng nhập email cũ vẫn hoạt động.
- Tất cả API tìm/hồ sơ công khai sau yêu cầu JWT. Không trả email, mật khẩu, reset token hay trạng thái nội bộ.

| API | Hành vi |
| --- | --- |
| `GET /api/users/search?q=@le&page=1&limit=20` | Tìm tiền tố username, ít nhất 2 ký tự, tối đa 20/trang |
| `GET /api/users/search?q=Len` | Tìm tiền tố username hoặc họ tên |
| `GET /api/users/by-username/len123` | Tra cứu chính xác handle hiện tại |
| `GET /api/users/42/public` | Hồ sơ công khai theo ID, ổn định khi đổi username |

Chỉ tìm tài khoản đang hoạt động và đã có username; hồ sơ tài khoản vô hiệu hóa trả 404.

## Nhắc tên trong bài viết

Nhập trực tiếp `@len123` trong tiêu đề/nội dung hoặc chọn người trong trình soạn Android. API tạo bài phân giải handle tồn tại, lưu theo `user_id` và gửi thông báo `post_mention` có `reference_id` là ID bài viết. Tối đa 10 handle khác nhau/bài. Nhắc lặp chỉ thông báo một lần/người; tự nhắc không thông báo; handle không tồn tại/vô hiệu hóa giữ dạng văn bản. Email và đường dẫn URL không được nhận nhầm.

API tạo/xem/danh sách bài thêm `mentions`:

```json
{"user_id":42,"username":"len123","field":"content","start_index":3,"end_index":10}
```

Vị trí bắt đầu/kết thúc tính theo UTF-16 trên trường tương ứng (giống chỉ số String Java), kết thúc không bao gồm ký tự tại vị trí đó. Android dùng thông tin đã lưu để mở hồ sơ bằng ID; không phân giải lại văn bản cũ theo username mới. Đổi username hoặc người khác lấy lại handle không chuyển hướng nhắc tên lịch sử. Không tự quét/gửi thông báo cho bài cũ. Bài viết, các liên kết nhắc tên và thông báo được ghi cùng transaction.

## Kiểm tra

`npm test` gồm HTTP/PostgreSQL cho sửa/trùng username, đăng nhập bằng handle, tìm kiếm có quyền và giới hạn dữ liệu trả về, nhắc lặp, email/URL, Unicode/emoji, rollback, đổi/tái sử dụng handle; ranking kiểm tra giới hạn 8 trước phân trang và trường hợp đồng điểm/thiếu dữ liệu.
