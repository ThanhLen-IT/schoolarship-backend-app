# Dữ liệu demo gắn học bổng thật

Script này chỉ dùng học bổng đã công khai do admin chọn. Không tạo học bổng giả, không sửa các dòng scholarships, không đổi mật khẩu hoặc tạo admin. Cần có sẵn ít nhất một admin hoạt động. Tài khoản và đánh giá dưới đây đều là mô phỏng, không thể dùng làm chứng cứ thành tích thật.

## Số lượng

- 50 mentor `gsfinal_mentor01` đến `gsfinal_mentor50`.
- 80 sinh viên `gsfinal_student01` đến `gsfinal_student80`.
- Email lần lượt `mentor01@final.gs.demo.invalid`, `student01@final.gs.demo.invalid`. Domain .invalid không nhận email; quên mật khẩu qua email cần thử bằng tài khoản thật riêng.
- Mỗi học bổng chọn: 10 mentor đã duyệt, 43 hồ sơ mentoring, đánh giá và yêu cầu phản hồi. 4 mentor đủ mẫu, 4 mentor ít mẫu, 2 mentor chưa đủ dữ liệu xếp hạng; endpoint ranking giới hạn top 8.
- Với 88 học bổng: 880 liên kết mentor, 3.784 hồ sơ mentoring, 2.816 đánh giá. Đây là dữ liệu lịch sử giả lập để hệ thống tự tính điểm, không ghi thẳng ranking_score.
- Một mentor dùng cùng tài khoản để làm mentee của mentor khác. Có pending/accepted/in_progress/completed/rejected/cancelled, kết quả awarded/not_awarded và minh chứng chờ admin duyệt.
- Có bài cộng đồng, @mention, bình luận, likes, bookmark, theo dõi, chat, thông báo, ticket và sự kiện thống kê 30 ngày. Không tạo giao dịch thanh toán hay log crawler giả.

Mọi tài khoản/bài viết/CV/minh chứng đều ghi [DEMO]. Minh chứng PDF là mẫu thử, không phải giấy chứng nhận học bổng. Một tệp mẫu chung được lưu ở uploads và truy cập qua endpoint riêng có kiểm tra quyền.

## Khi đã duyệt xong học bổng

Lấy code chứa script và chạy migration trước. Trong thư mục backend trên EC2:

```bash
npm run seed:real-scholarships -- --plan-out /home/ubuntu/gs-demo-plan.json
```

Lệnh trên chỉ đọc DB, ghi tệp kế hoạch mới; không seed. Xem `scholarship_ids`, tên học bổng, `new_scholarships` và số lượng dự kiến. Mặc định chọn các bản ghi published không mang dấu dữ liệu demo; danh sách có thể gồm bài thực tập/cuộc thi nếu admin công khai chúng. Chỉ giữ trong mảng scholarship_ids các ID muốn làm dataset. Không giả định ID 1–88. Nếu cần chốt lại, tạo một tệp kế hoạch tên khác (script không ghi đè tệp cũ).

Script không biết liệu bạn đã duyệt đủ 50 bài mới; chỉ chạy bước nạp sau khi danh sách được chốt.

## Nạp dữ liệu

Sao lưu DB trước; tạm dừng backend để giảm tải và tránh người dùng demo thao tác giữa lúc nạp. Mật khẩu demo do bạn tự đặt, nhập ẩn; không gửi lên GitHub:

```bash
npm run backup:db
sudo systemctl stop scholarship-api.service
read -r -s -p 'Mat khau tai khoan demo (12-72 byte): ' DEMO_PASSWORD
export DEMO_PASSWORD
npm run seed:real-scholarships -- --plan /home/ubuntu/gs-demo-plan.json --apply --allow-current-db
unset DEMO_PASSWORD
sudo systemctl start scholarship-api.service
```

Chỉ tiếp tục lệnh sau nếu lệnh trước thành công. Script không in mật khẩu, không đổi mật khẩu của tài khoản đã tồn tại. CV nằm trong uploads; sao lưu thư mục này cùng DB.

Một lần nạp là một transaction: lỗi sẽ rollback DB và xóa tệp vừa tạo. Plan có ID chưa công khai hoặc tài khoản demo đã bị sửa/đổi quyền sẽ bị từ chối để tránh ghi đè. Các thao tác nạp đồng thời được khóa bằng advisory lock.

Chạy lại cùng kế hoạch không tạo bản trùng. Có thể thêm các ID học bổng đã duyệt mới vào kế hoạch sau: chỉ seed phần chưa có marker; không tạo lại 130 tài khoản, chat hoặc thống kê. Nếu dữ liệu demo đã bị sửa/xóa thủ công, script không tự khôi phục hoặc ghi đè các thay đổi đó. Gắn lại marker không phải công cụ sửa dữ liệu.

Sau khi nạp, khởi động lại backend để xóa cache ranking. Thử trên app bằng tài khoản mentor/student nêu trên; admin dùng các tài khoản bạn đã có. Dataset này chưa được chạy trên EC2 chỉ vì PR được merge.
