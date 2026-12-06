# Vận hành và triển khai Global Success

## 1. Khởi tạo môi trường độc lập

Môi trường dự án: Ubuntu, Node.js 24, PostgreSQL 18, NGINX. Cài đúng phiên bản trước khi thực hiện; với PostgreSQL 18 trên Ubuntu dùng hướng dẫn [PostgreSQL](https://www.postgresql.org/download/linux/ubuntu/). Crawler YBOX cần Chromium chạy được trên máy chủ.

~~~bash
sudo systemctl enable --now postgresql
sudo -u postgres createuser --pwprompt scholarship_app
sudo -u postgres createdb --owner=scholarship_app --template=template0 scholarship_db
~~~

Chỉ thực hiện khi role/database chưa tồn tại. Với máy mới, trong thư mục backend đã clone và chạy npm ci:

~~~bash
cp .env.example .env
chmod 600 .env
nano .env
~~~

Thiết lập các biến sau, thay giá trị mẫu bằng giá trị của môi trường:

~~~dotenv
PORT=5000
NODE_ENV=production
DB_HOST=127.0.0.1
DB_PORT=5432
DB_NAME=scholarship_db
DB_USER=scholarship_app
DB_PASSWORD=YOUR_PRIVATE_DB_PASSWORD
JWT_SECRET=YOUR_RANDOM_SECRET
JWT_EXPIRES_IN=7d
PUBLIC_BASE_URL=https://YOUR_API_DOMAIN
PASSWORD_RESET_URL=scholarship://reset-password
ADMIN_PASSWORD_RESET_URL="https://YOUR_ADMIN_DOMAIN/#/authentication/reset-password"
~~~

Tạo JWT secret ngẫu nhiên bằng openssl rand -hex 32 và giữ riêng. PUBLIC_BASE_URL là origin công khai của API, không phải URL có /api. Giữ các cấu hình email/AI chưa sử dụng ở trạng thái chưa cấu hình; điền riêng khi cần kiểm thử chúng. Không quay/chụp giá trị bí mật.

~~~bash
read -rp 'Email admin: ' ADMIN_EMAIL
read -rp 'Username admin: ' ADMIN_USERNAME
read -rsp 'Mat khau admin (12-72 byte): ' ADMIN_PASSWORD
printf '\n'
export ADMIN_EMAIL ADMIN_USERNAME ADMIN_PASSWORD
npm run init:fresh -- --database=scholarship_db
unset ADMIN_EMAIL ADMIN_USERNAME ADMIN_PASSWORD
~~~

init:fresh nạp database/base-schema.sql, chạy migration và tạo một admin. Script từ chối DB có cấu trúc/dữ liệu, không DROP/TRUNCATE; không cần import schema thủ công trước bước này. Dữ liệu nghiệp vụ ban đầu trống. Có thể nạp dataset trên DB riêng theo [Dữ liệu kiểm thử](DEMO_DATASET.md).

~~~bash
npm start
~~~

Mở terminal khác kiểm tra /health/ready và /health/midterm trên localhost:5000. Dừng npm start trước khi chuyển sang systemd.

## 2. Chạy nền và truy cập qua HTTPS

Ví dụ cấu hình service cho Ubuntu, khi repo nằm tại /home/ubuntu/apps/schoolarship-backend-app và Node ở /usr/bin/node. Kiểm tra đường dẫn thực tế trước khi dùng.

Tệp /etc/systemd/system/scholarship-api.service:

~~~ini
[Unit]
Description=Global Success Backend API
After=network.target postgresql.service

[Service]
Type=simple
User=ubuntu
WorkingDirectory=/home/ubuntu/apps/schoolarship-backend-app
ExecStart=/usr/bin/node src/app.js
Restart=on-failure
RestartSec=5

[Install]
WantedBy=multi-user.target
~~~

~~~bash
sudo systemctl daemon-reload
sudo systemctl enable --now scholarship-api.service
sudo systemctl status scholarship-api.service --no-pager
~~~

Express đọc .env trong WorkingDirectory. Không đưa secret vào tệp service công khai.

Đăng ký domain và trỏ DNS về EC2 trước khi cấp chứng chỉ. NGINX proxy tất cả route Backend, gồm /api/, /health, media avatar và /socket.io/. Ví dụ server block trước khi Certbot cấu hình TLS:

~~~nginx
server {
    listen 80;
    server_name YOUR_API_DOMAIN;
    client_max_body_size 20m;

    location / {
        proxy_pass http://127.0.0.1:5000;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Real-IP $remote_addr;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header X-Forwarded-Proto $scheme;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
        proxy_read_timeout 75s;
    }
}
~~~

Lưu tại sites-available, tạo liên kết sites-enabled, kiểm tra nginx -t, reload và chạy certbot --nginx -d YOUR_API_DOMAIN (sau khi cài Certbot). Security Group chỉ cần 80/443 công khai, SSH giới hạn nguồn quản trị; không công khai 5000/5432. Không public thư mục uploads; CV và minh chứng qua API có xác thực. Giữ uploads và media cùng backup.

Kiểm tra từ bên ngoài:

~~~bash
curl --fail https://YOUR_API_DOMAIN/health/ready
curl --fail 'https://YOUR_API_DOMAIN/socket.io/?EIO=4&transport=polling'
sudo nginx -t
sudo certbot certificates
~~~

Polling handshake không thay thế kiểm tra WebSocket và thông báo trên thiết bị thật.

## 3. Cập nhật hệ thống đã có DB

Không dùng init:fresh trên DB đang hoạt động. Kiểm tra git status và sao lưu trước khi cập nhật. Không ghi đè thay đổi local. Khi tất cả thành phần đã cùng phiên bản:

~~~bash
cd ~/apps/schoolarship-backend-app
git status --short
npm run backup:db
git pull --ff-only origin main
npm ci
sudo systemctl stop scholarship-api.service
npm run migrate:mobile && sudo systemctl start scholarship-api.service
curl --fail -sS --retry 8 --retry-connrefused --retry-delay 1 http://127.0.0.1:5000/health/ready
~~~

Nếu bất kỳ bước nào lỗi, dừng lại; nếu migration lỗi, khôi phục bản code/schema tương thích và service trước khi tiếp tục. Migration cũ chuyển official_url có thể cần xử lý dữ liệu legacy, không xóa DB để vượt lỗi. Sau đó cập nhật Web Admin và Android tương ứng.

Lệnh bổ sung: npm run create:admin (nhập ADMIN_EMAIL, ADMIN_USERNAME, ADMIN_PASSWORD như mục 1), npm run db:schema (xuất schema), npm run normalize:scholarships (xem trước chuẩn hóa metadata; chỉ dùng --apply sau khi xem và backup).

## 4. Email và AI

Gmail SMTP: bật xác minh hai bước, tạo App Password cho tài khoản gửi thư; điền private .env:

~~~dotenv
PASSWORD_RESET_PROVIDER=smtp
PASSWORD_RESET_FROM="Global Success <your-sender@gmail.com>"
SMTP_HOST=smtp.gmail.com
SMTP_PORT=465
SMTP_USER=your-sender@gmail.com
SMTP_PASS=YOUR_APP_PASSWORD
~~~

Hoặc dùng PASSWORD_RESET_PROVIDER=resend, RESEND_API_KEY và địa chỉ gửi hợp lệ; gửi cho người dùng thật cần domain được xác minh theo chính sách provider. Giữ URL reset Android và admin riêng như mục 1.

~~~bash
npm run check:email
sudo systemctl restart scholarship-api.service
~~~

Kiểm tra kết nối SMTP không chứng minh thư đến inbox. Token reset dùng một lần, hết hạn 15 phút; đổi/reset mật khẩu thu hồi phiên cũ. Dùng email thật để kiểm tra, không dùng miền .invalid của dataset.

AI: xem [AI kiểm duyệt học bổng](SCHOLARSHIP_AI_REVIEW.md). Không đặt Gemini key trong Web Admin hoặc Android.

## 5. Crawler và quản trị dữ liệu

Web Admin chọn nguồn YBOX/UIT Forum, chạy và theo dõi số bài tìm thấy, lưu mới, bỏ qua, lỗi. Bài mới ở trạng thái pending; cần kiểm tra trước khi duyệt. UIT Forum dùng JSON chuyên mục Discourse, không vượt quyền truy cập. YBOX dùng Chromium; lượng bài phụ thuộc nguồn, quota, RAM và mạng. Không cam kết số bài crawl thật từ test.

source_url là URL nguồn crawl; official_url là trang thông báo chính thức, không phải form đăng ký. Thiếu link chính thức không được công khai bài mới. Chống trùng theo URL chuẩn hóa và đợt tuyển đã xác nhận. Mức tài trợ (type), loại chương trình (program_type), bậc học là các danh mục riêng; không đoán dữ liệu thiếu.

Dọn bài crawl chưa duyệt chỉ cho các bài đủ điều kiện, có bước xem trước/xác nhận và kiểm tra liên kết, trạng thái AI. Hết hạn không tự xóa: mặc định ẩn khỏi danh sách công khai, vẫn giữ chi tiết và lịch sử; chặn mentoring mới với học bổng đã hết hạn.

## 6. Giám sát, bảo mật và kiểm tra

~~~bash
sudo systemctl is-active scholarship-api.service
sudo systemctl is-active postgresql
sudo systemctl is-active nginx
sudo journalctl -u scholarship-api.service -n 50 -f -o cat
~~~

Ctrl+C chỉ dừng xem log. Log JSON có request_id, route mẫu, method, status, duration_ms và user_id khi xác thực; không chứa mật khẩu, token hoặc nội dung request riêng tư. Dashboard giám sát lấy số liệu request/CPU/RAM/đĩa; không dùng làm bằng chứng khi API không hoạt động.

npm run monitor:health kiểm tra endpoint đã cấu hình. Watchdog phát hiện EC2 dừng phải chạy từ máy khác; webhook chỉ gửi khi cấu hình và bật --notify. Không mặc định đã triển khai timer.

Thông báo lưu trong DB, phát qua Socket.IO. Android hỗ trợ dịch vụ nền do người dùng bật, không dùng Firebase; không đảm bảo nhận ngay khi force-stop, mất mạng hoặc hệ điều hành hạn chế. Nhắc hạn chỉ áp dụng học bổng đã lưu, còn hạn và người dùng bật tùy chọn.

Sau triển khai: kiểm tra health, đăng nhập admin, duyệt dữ liệu thử, tìm kiếm trên Android, kết nối Socket.IO, log request và kiểm tra email/AI thật nếu đã cấu hình. Không dùng số test cũ để khẳng định kết quả phiên bản hiện tại.
