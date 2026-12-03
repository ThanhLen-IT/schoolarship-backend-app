# DB trống và trang chính thức học bổng

## Ý nghĩa hai URL

| Trường | Ý nghĩa |
|---|---|
| `source_url` | URL bài được crawler đọc, ví dụ YBOX hoặc UIT Forum; giữ nguyên để truy nguồn và chống trùng. |
| `official_url` | Trang thông tin chính thức của chương trình học bổng, do đơn vị cấp hoặc trường công bố; không phải form đăng ký. Có thể trống khi chưa có nguồn xác nhận. |

`application_link` được thay bằng `official_url` trong schema, admin CRUD, public API, AI, webadmin và Android.
Chống trùng theo URL chính thức và mã đợt/năm đã xác nhận được tích hợp trong schema mới; xem `SCHOLARSHIP_DUPLICATES.md`.
Các bản Android/webadmin cũ cần cập nhật cùng bản backend này.
Tên hiển thị mới: **Trang chính thức học bổng**.

AI chỉ đề xuất trang có trong liên kết hoặc nội dung nguồn. Với `l.facebook.com/l.php?u=...` hoặc Google `/url`, backend giải mã URL đích theo tham số, bỏ `fbclid`, `utm_*` và một số tham số tracking đã biết; không truy cập URL đích.
Code từ chối các form phổ biến và URL mạng xã hội; admin vẫn cần xác nhận trang thuộc đúng đơn vị và chương trình. Không có danh sách chặn nào bao phủ mọi form trên Internet.
Không đoán URL dựa vào tên trường; chỉ có form hoặc chưa rõ trang chính thức thì giữ trống và báo thiếu.
AI cache được tăng phiên bản; kết quả cũ cần phân tích lại trước khi áp dụng.

## Kết quả DB mới

DB mới có đầy đủ cấu trúc hiện tại và migration AI, chỉ một tài khoản admin; các bảng nghiệp vụ khác trống.
Không thêm user, mentor, học bổng mẫu hoặc dữ liệu demo.
Script `init:fresh` không DROP/TRUNCATE và từ chối DB đã có cấu trúc/dữ liệu. Nếu lỗi, toàn bộ cấu trúc vừa tạo và admin insert được rollback trong cùng transaction.
`database/schema-v2.sql` là bản SQL đầy đủ, chỉ có cấu trúc. Tái xuất bằng `npm run db:schema` khi sửa schema/migration.

## Thực hiện trên EC2 Ubuntu / PostgreSQL 18

Các lệnh dưới đây dành cho máy đang có backend tại `~/apps/schoolarship-backend-app`, DB role `scholarship_app` và service `scholarship-api.service`.
Nếu `.env` dùng role khác, thay `--owner=scholarship_app` bằng DB_USER thực tế. Không đưa password vào command line.

### 1. Sao lưu DB hiện tại và lấy code

```bash
cd ~/apps/schoolarship-backend-app
npm run backup:db
git status
```

Chỉ tiếp tục sau khi backup thành công và working tree sạch. Lưu riêng bản cấu hình `.env` để có thể quay về nếu cần.

```bash
umask 077
mkdir -p ~/backups/global-success
cp .env ~/backups/global-success/backend-before-official-url-$(date +%Y%m%d-%H%M%S).env
git fetch origin
git switch feat/official-scholarship-url
git pull --ff-only origin feat/official-scholarship-url
npm ci
```

Chưa chạy `migrate:mobile` trên DB cũ có học bổng: migration mới cố ý dừng thay vì xóa dữ liệu hoặc coi link form cũ là trang chính thức.

### 2. Tạo database mới, chưa đổi cấu hình backend

```bash
sudo -u postgres createdb --owner=scholarship_app --template=template0 scholarship_db_v2
```

Nếu báo tên đã tồn tại, dùng tên DB trống khác nhất quán ở bước sau; script không ghi đè database đã có.

### 3. Nhập admin và khởi tạo toàn bộ schema

```bash
read -r -p 'Email admin mới: ' ADMIN_EMAIL
read -r -p 'Username admin mới (ví dụ @len123): ' ADMIN_USERNAME
read -r -s -p 'Mật khẩu admin mới (12–72 byte UTF-8): ' ADMIN_PASSWORD
printf '\n'
export ADMIN_EMAIL ADMIN_USERNAME ADMIN_PASSWORD
npm run init:fresh -- --database=scholarship_db_v2
unset ADMIN_EMAIL ADMIN_USERNAME ADMIN_PASSWORD
```

`init:fresh` dùng DB_HOST/DB_PORT/DB_USER/DB_PASSWORD trong `.env`, nhưng database đích lấy từ `--database`.
ADMIN_NAME có thể đặt thêm qua biến môi trường. Mật khẩu được băm bcrypt, không được ghi ra log hay SQL xuất sẵn.
ADMIN_USERNAME là bắt buộc; chuẩn hóa bỏ @, chuyển chữ thường, kiểm tra trùng.
Kết quả mong đợi: `Đã khởi tạo DB mới: scholarship_db_v2`, email admin và thông báo chỉ có một admin.

### 4. Chuyển backend sang DB mới

Mở `.env` trong VS Code SSH. Giữ các cấu hình kết nối và Gemini hiện tại, đổi:

```dotenv
DB_NAME=scholarship_db_v2
```

Thay `JWT_SECRET` bằng giá trị ngẫu nhiên mới, có thể tạo trong terminal bằng `openssl rand -hex 32` rồi dán vào `.env`.
Việc này vô hiệu hóa token của DB cũ khi ID tài khoản được tạo lại. Không gửi secret hoặc nội dung `.env` lên chat/Git.

```bash
sudo systemctl restart scholarship-api.service
sudo systemctl is-active scholarship-api.service
curl -sS --retry 5 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/health/ready
```

Kết quả: `active` và `{"success":true,"status":"ready"}`.
Đăng xuất webadmin/app, đăng nhập admin mới. Danh sách nghiệp vụ phải trống.
Nếu cần quay lại, khôi phục DB_NAME và JWT_SECRET từ bản `.env` đã sao lưu rồi restart. DB cũ vẫn tồn tại.

### 5. Cập nhật client

Webadmin local Windows:

```powershell
cd D:\Workspaces\NT118-Project\scholarship-webadmin-coreui
git status
git fetch origin
git switch feat/official-scholarship-url
git pull --ff-only origin feat/official-scholarship-url
npm ci
npm start
```

Giữ `VITE_API_BASE_URL=https://scholarship-uit.duckdns.org/api` trong `.env.local` nếu frontend chạy local.
Android: lấy nhánh `feat/official-scholarship-url` của repo Android (PR vào `develop`), build và cài lại app.
Nút mới mở `official_url`; không tự thay bằng form hoặc bài nguồn khi trường này trống.

### 6. Kiểm tra luồng mới

1. Chạy crawler UIT/YBOX để tạo một bài pending.
2. Phân tích AI và đối chiếu **Trang chính thức học bổng** với nguồn. URL đích từ wrapper Facebook phải được hiển thị sạch; bài chỉ có form cần admin bổ sung từ nguồn xác thực.
3. Áp dụng trường hợp lệ, duyệt và xem Android mở đúng trang thông tin chính thức.
4. Đối chiếu `source_url` vẫn là URL gốc của bài crawl.

Lưu ý: thao tác tạo DB mới không tự xóa các file uploads/media cũ trên ổ đĩa; chúng không được nhập thành dữ liệu trong DB mới.
