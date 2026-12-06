# Dữ liệu kiểm thử

Dataset tổng hợp dùng để kiểm thử giao diện và API, không phải học bổng hay giao dịch thực. Dữ liệu có nhãn [DEMO], email miền .invalid và liên kết nguồn giả lập. Không gửi email thật, không gọi crawler hoặc thanh toán khi seed.

## Nạp trên môi trường độc lập

Tạo DB riêng có hậu tố _demo hoặc _test, không dùng DB production. Điền .env trỏ đúng môi trường mới hoặc override DB_NAME khi chạy lệnh:

~~~bash
sudo -u postgres createdb --owner=scholarship_app --template=template0 scholarship_demo
read -rp 'Email admin rieng: ' ADMIN_EMAIL
read -rp 'Username admin rieng: ' ADMIN_USERNAME
read -rsp 'Mat khau admin (12-72 byte): ' ADMIN_PASSWORD
printf '\n'
export ADMIN_EMAIL ADMIN_USERNAME ADMIN_PASSWORD
npm run init:fresh -- --database=scholarship_demo
unset ADMIN_EMAIL ADMIN_USERNAME ADMIN_PASSWORD
~~~

Chọn email/username admin riêng, khác tài khoản dataset. Nếu DB đã khởi tạo đúng schema thì bỏ qua bước tạo/khởi tạo.

~~~bash
read -rsp 'Mat khau demo (12-72 byte): ' DEMO_PASSWORD
printf '\n'
export DEMO_PASSWORD
DB_NAME=scholarship_demo NODE_ENV=development npm run seed:demo -- --dry-run
~~~

Chỉ khi dry run thành công và database đích đúng mới chạy:

~~~bash
DB_NAME=scholarship_demo NODE_ENV=development npm run seed:demo -- --apply
unset DEMO_PASSWORD
DB_NAME=scholarship_demo NODE_ENV=development PORT=5001 npm start
~~~

Trỏ bản test Web Admin/Android đến API này (HTTPS nếu truy cập từ ngoài). Không đổi service production, không mở cổng PostgreSQL ra Internet.

Dry run rollback bản ghi; sequence có thể tăng. Apply mới lưu dữ liệu. Script không TRUNCATE hay ghi đè dữ liệu cũ; chạy lại không tạo bản sao dataset. Giữ uploads cùng DB nếu cần thử CV.

## Tài khoản mẫu

| Vai trò | Email |
|---|---|
| Admin | admin@global-success.demo.invalid |
| Mentor | mentor01@global-success.demo.invalid đến mentor04 |
| Mentee/user | student01@global-success.demo.invalid đến student40 |
| Tài khoản khóa | inactive@global-success.demo.invalid |

Dùng mật khẩu DEMO_PASSWORD vừa nhập. Tên tài khoản dạng rút gọn ở bảng trên có cùng hậu tố @global-success.demo.invalid. Không sử dụng mật khẩu thật của tài khoản production.

Kiểm tra đăng nhập admin, danh sách học bổng, bộ lọc, hồ sơ mentor/mentoring, chat, thông báo, cộng đồng và quyền truy cập. Dùng email thật riêng để kiểm thử gửi thư. Số lượng dữ liệu và trạng thái thực tế lấy từ output seed và DB tại lần chạy; không trình bày dữ liệu mẫu như dữ liệu crawl thật.
