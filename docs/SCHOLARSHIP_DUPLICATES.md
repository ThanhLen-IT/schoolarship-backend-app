# Chống trùng học bổng theo trang chính thức và đợt

## Quy tắc

`source_url` vẫn chống trùng bài crawl. Học bổng được nhận diện thêm bằng **URL chính thức đã chuẩn hóa + mã đợt/năm được xác nhận** (`scholarship_cycle`).

| Tình huống | Xử lý |
|---|---|
| Hai nguồn khác nhau, cùng URL chính thức và cùng mã đợt | DB từ chối tạo/cập nhật/áp dụng AI với HTTP 409, kèm ID và tên bài đã có. |
| Cùng URL, hai mã đợt rõ ràng khác nhau | Được lưu thành các đợt khác nhau. |
| Cùng URL, ít nhất một bài chưa rõ đợt | Cho giữ bản nháp để đối chiếu; chặn duyệt công khai khi còn bài pending/published chưa phân biệt được đợt. |
| Chưa có URL chính thức | Chưa thể nhận diện trùng theo URL; tiếp tục kiểm duyệt, không tự đoán/gộp. |

Mã đợt ví dụ: `2027`, `2026-2027`, `2027-dot-1`. Dùng nhất quán cùng mã cho cùng đợt; không suy ra từ deadline, ngày đăng hoặc năm hiện tại.
AI chỉ đề xuất đợt được nói rõ trong nguồn và có dẫn chứng. Admin chịu trách nhiệm xác nhận mã đợt.

URL đích được giải mã từ wrapper Facebook/Google ở backend, bỏ tracking, bỏ section anchor, chuẩn hóa thứ tự tham số.
DB tạo `official_url_key` từ scheme/host, port mặc định, path, tham số query và hash route: bỏ slash cuối path và tracking; giữ tham số có ý nghĩa, phân biệt chữ hoa/thường của path và giữ SPA hash route (`#/...`, `#!/...`).
Không tự coi `www` và tên miền gốc, HTTP và HTTPS, hay hai đường dẫn khác nhau là cùng chương trình khi chưa có bằng chứng.

## Bảo đảm tại DB

Unique index `uq_scholarships_official_cycle` trên `(official_url_key, scholarship_cycle)` cho các giá trị đã xác định là lớp chặn cuối cùng, kể cả hai lượt lưu cùng lúc.
Trigger dùng transaction advisory lock theo URL và chặn công khai các bài cùng URL chưa rõ đợt. Hai luồng duyệt admin/crawler cùng đi qua ràng buộc này.
AI apply bị trùng sẽ rollback toàn bộ trường đã chọn, không đánh dấu review thành applied và không ghi đè bài đã có.
Không tự xóa, hợp nhất hoặc chuyển các quan hệ mentor/bookmark của bài khác.

Đây là bảo đảm theo **khóa URL/đợt đã nhập**, không phải cam kết nhận diện mọi học bổng thực tế: một chương trình có thể có nhiều URL hoặc admin có thể nhập mã đợt khác nhau. Cần đối chiếu nguồn cho các trường hợp này.

## Dùng trên webadmin

Trong form học bổng, nhập **Trang chính thức học bổng** và **Đợt/năm học bổng** rồi bấm **Kiểm tra trùng theo trang chính thức và đợt/năm**.
API admin: `POST /api/admin/scholarships/duplicates/check` với body:

```json
{"official_url":"https://university.example/scholarships/program","scholarship_cycle":"2027","exclude_id":123}
```

`exclude_id` là bài đang sửa hoặc null khi tạo mới. Kết quả phân biệt `duplicate` và `review`, chỉ trả cho admin.
Kết quả UI là thời điểm kiểm tra; DB vẫn kiểm tra lại khi ghi. Thay URL/đợt sẽ hủy lượt kiểm tra cũ trên UI.

## Cập nhật EC2

Nếu đã chuyển sang DB schema official_url (ví dụ `scholarship_db_v2`), không cần tạo lại DB:

```bash
cd ~/apps/schoolarship-backend-app
npm run backup:db
git status
```

Sau khi backup thành công và working tree sạch:

```bash
git fetch origin
git switch feat/official-scholarship-url
git pull --ff-only origin feat/official-scholarship-url
npm ci
npm run migrate:mobile
```

Chỉ restart khi migration thành công:

```bash
sudo systemctl restart scholarship-api.service
curl -sS --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/health/ready
```

Migration không tự gộp/xóa dữ liệu. Nếu đã có khóa URL/đợt trùng, migration dừng và rollback phần mới; xử lý các bản trùng có xác nhận rồi chạy lại.
Nếu DB còn schema application_link cũ, dùng hướng dẫn tạo DB trống trong `FRESH_DATABASE_OFFICIAL_URL.md` trước.
File `database/schema-v2.sql` và `init:fresh` đã tích hợp migration này cho lần khởi tạo mới.
Webadmin lấy cùng nhánh `feat/official-scholarship-url`, cài dependency và chạy/build lại. Android không cần thay đổi thêm cho phần chống trùng này.
