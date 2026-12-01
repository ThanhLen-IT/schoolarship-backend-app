# Nội dung chi tiết học bổng từ YBOX

## Lấy nhiều hơn 10 bài

Trong webadmin, chọn nguồn `ybox-all` để lấy tối đa **200 URL bài học bổng**
trong một lượt, không giới hạn khu vực hoặc bậc học. Bốn nguồn riêng
`ybox-bachelor`, `ybox-master`, `ybox-phd`, `ybox-exchange` được nâng lên
**100 bài/nguồn**; các nguồn riêng này vẫn dùng bộ lọc Châu Á cũ.
`all` chạy UIT, nguồn YBOX toàn cầu rồi đến các nguồn YBOX riêng.

YBOX dùng cuộn tải tiếp. Crawler cuộn đến `#tmp-check`, đợi URL mới xuất hiện
trong danh sách chính `.col-md-9`, rồi gom URL duy nhất cho đến khi đạt giới
hạn hoặc đủ tổng kết quả YBOX công bố. Không lấy cột bài gợi ý, placeholder,
tin có nhãn tuyển dụng hoặc link ngoài đường dẫn `/hoc-bong/`. Nhãn học bổng
của YBOX vẫn có thể bao gồm khóa học hay bài hướng dẫn; AI/Admin cần kiểm
tra nội dung trước khi công khai. Nguồn `ybox-all` để bậc học `unknown` và
không gán sẵn châu lục; AI/Admin bổ sung thông tin có dẫn chứng.

Giới hạn và thời gian chờ nằm trong `src/config/crawlerConfig.js`:

| Cấu hình | Mặc định | Ý nghĩa |
| --- | --- | --- |
| `maxItems` | 200 toàn cầu, 100 mỗi nhóm | Số URL học bổng duy nhất xem xét mỗi lượt, gồm cả bài đã có |
| `pagination.maxBatches` | 40 | Giới hạn lượt đọc danh sách, gồm lượt đầu |
| `pagination.maxIdleRounds` | 2 | Số lần chờ liên tiếp không nhận URL mới trước khi dừng |
| `pagination.waitTimeoutMs` | 10000 | Thời gian tối đa chờ mỗi lượt tải thêm |
| `pagination.requestDelayMs` | 1500 | Nghỉ trước mỗi lần cuộn |

Không có tổng kết quả đáng tin cậy hoặc tải thêm lỗi/đứng thì giữ các bài đã
lấy được, ghi cảnh báo vào `scholarship_crawl_logs.error_message` và trả
`completed_with_errors`. Giới hạn lượt đọc cũng ghi cảnh báo nếu chưa đạt
số bài và chưa xác nhận hết danh sách. Không báo đã lấy đủ khi chỉ đọc được
trang đầu. Crawl lớn có thể mất nhiều phút do tải chi tiết từng bài.

Bài có `source_url` đã tồn tại được bỏ qua trước khi tải chi tiết và được tính
vào `skipped`; không ghi đè bài admin đã sửa. Chống trùng `official_url` và
đợt học bổng vẫn áp dụng khi AI/Admin điền dữ liệu và duyệt, xem
`docs/SCHOLARSHIP_DUPLICATES.md`. Số lưu mới có thể thấp hơn giới hạn vì
bài trùng giữa các nhóm hoặc nguồn không có đủ bài; 200 bài crawl không bảo
đảm 200 học bổng hợp lệ sau kiểm duyệt.

Sau khi cập nhật code và restart backend, tải lại trang crawler để nhận danh
sách nguồn mới. Thay đổi này không cần migration hay tạo lại database.

## Lấy nội dung bài viết

YBOX đặt nội dung bài viết trong `#post-content`. Khối `.content-wrapper` bao
gồm cả hồ sơ người đăng, thông tin theo dõi, quảng cáo, nút tương tác và gợi ý
bài viết. Crawler chỉ lấy `#post-content`, đợi thẻ này xuất hiện sau khi mở trang,
rồi sanitize HTML trước khi lưu vào `content_html`.

Nếu không lấy được bài viết, crawler ghi nhận lỗi cho mục đó và không tạo học
bổng có nội dung trống. Kết quả có mục lỗi dùng `completed_with_errors`. Không
lấy toàn bộ trang làm nội dung dự phòng. HTML giữ cấu trúc đoạn văn, tiêu đề,
danh sách, bảng và liên kết; không giữ script hoặc thuộc tính thực thi.

## Sửa nội dung đã crawl bằng selector cũ

Chỉ đổi selector rồi chạy lại crawler không sửa các bản ghi đã có: crawler
chủ động bỏ qua `source_url` trùng. Dùng lệnh riêng theo ID học bổng cần sửa.
Lệnh sử dụng bản HTML gốc đã lưu trong database, không truy cập lại YBOX.

Sau khi pull `feat/mobile-completion` trên EC2:

```bash
cd ~/apps/schoolarship-backend-app
npm run backup:db
npm run repair:ybox-content -- --id=123 --dry-run
```

Thay `123` bằng ID thực tế. Kiểm tra `Database đích`, ID, tiêu đề và kết quả:

- `repairable`: HTML hiện tại còn đúng bản crawler đã tạo; có thể thay bằng
  phần bài viết được trích lại từ HTML gốc.
- `unchanged`: nội dung đã là phần bài viết sạch.
- `skipped`: nguồn không phải YBOX, thiếu phần bài viết trong HTML gốc, hoặc
  nội dung đã được admin chỉnh riêng. Lệnh giữ nguyên bản ghi; kiểm tra và chỉnh
  trên webadmin nếu cần. Không ghi đè nội dung do admin biên tập.

Nếu `repairable`, lưu bản sửa rồi restart dịch vụ để nhận code crawler mới:

```bash
npm run repair:ybox-content -- --id=123 --apply
sudo systemctl restart scholarship-api.service
```

Lệnh mặc định chỉ dry run. Khi apply, chỉ cập nhật `content_html` và
`updated_at`; giữ HTML gốc, ID, tiêu đề, liên kết ứng tuyển, bậc học, trạng thái
duyệt và các quan hệ. Ghi và kiểm tra được thực hiện trong transaction, khóa
bản ghi trong lúc xử lý, lỗi sẽ rollback. Chạy lại bản sửa đã áp dụng sẽ không
thay đổi nội dung thêm lần nữa.

Mở lại màn hình chi tiết trong app để gọi API mới. Không cần xóa database,
crawl trùng bài hay cài lại app để cập nhật phần nội dung này.
