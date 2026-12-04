# Chuẩn hóa danh mục và lọc học bổng

Hai trường độc lập:

| Trường | Mã API/DB | Nhãn |
|---|---|---|
| type (mức tài trợ) | full, partial, tuition, other, unknown | Toàn phần, Bán phần, Toàn bộ học phí, Khác, Chưa xác định |
| program_type | degree, exchange, short_course, research, other, unknown | Học lấy bằng, Trao đổi ngắn hạn, Khóa học ngắn hạn, Nghiên cứu / fellowship, Khác, Chưa xác định |

Bậc học giữ riêng bachelor/master/doctoral/all/other/unknown. Không suy ra chương trình từ bậc other; không suy ra mức tài trợ từ chữ exchange. Thiếu giá trị được lọc bằng unknown; không tự gán toàn phần hoặc học lấy bằng.

Backend nhận alias danh mục Anh/Việt, không phân biệt hoa/thường và dấu, kể cả dữ liệu cũ chưa backfill. Mã ISO hai chữ viết hoa được nhận diện riêng: MY là Malaysia, Mỹ/my là United States. Tìm tiêu đề/tổ chức bỏ qua hoa/thường/dấu; không tự dịch toàn bộ tiêu đề. Ngành học dùng danh mục alias Anh/Việt và mã ổn định, giữ nguyên tên ngoài danh mục để đối chiếu.

GET /api/scholarships/filters giữ các mảng cũ để tương thích, bổ sung type_options/program_options/country_options gồm value và label; danh mục mức tài trợ/chương trình luôn đầy đủ dù chưa có bài thuộc nhóm đó. GET danh sách và chi tiết trả country_label/funding_label/program_label cho giao diện. Country lưu tên chuẩn tiếng Anh, hiển thị nhãn tiếng Việt. API tạo/sửa admin chuẩn hóa danh mục khi lưu; program_type được chọn bằng dropdown riêng trong webadmin. AI hiện vẫn đề xuất mức tài trợ (type), không tự suy đoán chương trình mới.

## Triển khai và dữ liệu đang duyệt

Sao lưu DB. Cập nhật backend, chạy `npm run migrate:mobile`, restart rồi cập nhật webadmin/Android. Migration thêm program_type, bảng alias tham chiếu và các hàm lọc; **không tự đổi các học bổng đang có**.

Xem trước dữ liệu cũ:

```bash
npm run normalize:scholarships
```

Lệnh chỉ đọc và rollback, in giá trị trước/đề xuất/cảnh báo. Có thể lưu kết quả ra tệp riêng để xem. Khi đã xem xong và muốn áp dụng:

```bash
npm run backup:db
npm run normalize:scholarships -- --apply
```

Chỉ sửa metadata country/continent/type/program_type/majors được nhận diện. Legacy type=Exchange được chuyển sang program_type=exchange và để mức tài trợ null; không đoán học bổng toàn phần. Không sửa tiêu đề/nội dung gốc, trạng thái duyệt, hạn nộp hoặc tài khoản. Type lạ được cảnh báo, không tự biến thành other. Khi áp dụng, khóa bản ghi trong transaction và đánh dấu các đề xuất AI completed của bài thay đổi là stale để admin phân tích lại. Nếu đang duyệt, nên chốt đợt duyệt rồi mới áp dụng backfill; chức năng lọc alias vẫn hoạt động trước đó.

Program_type chưa có trong dữ liệu sẽ hiện Chưa xác định cho đến khi admin chọn. Nguồn crawler không được gán exchange chỉ vì nằm trong một trang kết quả tìm kiếm. Seed demo gắn học bổng thật cũng không thay metadata này.

Android giữ phong cách bộ lọc gốc, bổ sung ô Chương trình cùng kiểu nút, tách Mức tài trợ và dùng mã API độc lập. Chưa thử E2E trên thiết bị với EC2; dùng test HTTP/PostgreSQL và UI mock để kiểm tra hợp đồng dữ liệu.

## Danh mục ngành Anh–Việt

`src/data/scholarship-majors.json` chứa mã, nhãn Việt và các alias (hiện 79 mục, có cả phạm vi tổng hợp và Mọi ngành). Bảng alias SQL được nạp bằng migration `20261204_scholarship_major_taxonomy.sql`, chỉ thêm dữ liệu tham chiếu. Không tự sửa bài đã duyệt hoặc đang duyệt.

| Tên đầu vào | Mã lưu/lọc | Nhãn hiển thị |
|---|---|---|
| IT / CNTT / Information Technology | information_technology | Công nghệ thông tin |
| CS / Computer Science / khoa hoc may tinh | computer_science | Khoa học máy tính |
| Software Engineering | software_engineering | Kỹ thuật phần mềm |
| Business and Economics | business_and_economics | Kinh doanh và kinh tế |
| all / all fields / tất cả các ngành | all_fields | Mọi ngành |

Không gộp CNTT với Khoa học máy tính; không tự tách ngành tổng hợp thành các ngành con. Mảng nhiều ngành được giữ đủ và loại alias trùng. Ví dụ `["IT", "CNTT", "Computer Science"]` → `["information_technology", "computer_science"]`. Null/mảng rỗng là chưa xác định, không thành Mọi ngành. Lọc ngành cụ thể trả cả bài xác nhận Mọi ngành; lọc `all_fields` chỉ trả bài ghi Mọi ngành. Chưa có mở rộng theo nhóm ngành cha/con.

`GET /api/scholarships/filters` bổ sung `major_options` `{value,label,recognized}` từ bài công khai và `major_catalog` đầy đủ. Mảng `majors` cũ vẫn trả nhãn dễ đọc để tương thích. Danh sách/chi tiết/bookmark trả `majors` và `major_labels` là nhãn, `major_codes` là mã. Admin tạo/sửa nhận mảng tên Anh/Việt hoặc mã, trả dữ liệu quản trị lưu trong DB. Android gửi mã từ lựa chọn, webadmin cho nhập tên và xem gợi ý ngay trong ô lọc Ngành học.

AI chuẩn hóa ngành, kiểm tra từng ngành có trong dẫn chứng và không tự thêm các ngành tương tự. Nâng phiên bản kiểm tra AI nên kết quả cũ cần phân tích lại; thao tác áp dụng vẫn kiểm tra hash nguồn. Viết tắt IT/CS/AI trong dẫn chứng cần đúng chữ hoa để tránh nhầm từ thông thường.

`npm run normalize:scholarships` mặc định chỉ in báo cáo `before → changes`, bao gồm majors và cảnh báo ngành chưa nhận diện. `--apply` mới lưu mã vào DB. Tên như Computer hoặc BFA programs chưa đủ rõ sẽ giữ nguyên và cảnh báo; không đoán từ ngữ cảnh, không đổi thành Khác. Việc mở rộng danh mục cần cập nhật cả dữ liệu backend/webadmin, migration alias mới và kiểm thử tương thích. Không sửa migration đã áp dụng trên máy chủ để backfill dữ liệu.
