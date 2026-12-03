# AI đề xuất loại học bổng và châu lục

## Hành vi

`type` và `continent` được kiểm tra trong `missing_fields`. Thiếu hoặc không chuẩn hóa được thì kết quả ở diện cần xem lại. Phân tích không tự ghi các trường vào học bổng và không tự công khai; admin chọn áp dụng như trước.

### Loại học bổng / mức tài trợ

Prompt yêu cầu AI đối chiếu quyền lợi, dùng `full`, `partial`, `tuition`, `other`. Backend kiểm tra và bổ sung đề xuất từ những cụm tài trợ được ghi rõ trong nguồn nếu AI bỏ sót hoặc đề xuất không được dẫn chứng hỗ trợ:

| Giá trị | Ví dụ dẫn chứng |
| --- | --- |
| full | fully funded, full funding, học bổng toàn phần, chi trả tất cả chi phí |
| partial | partially funded, học bổng bán phần, một phần hoặc tỷ lệ học phí dưới 100% |
| tuition | full tuition, tuition fees only, miễn học phí, 100% học phí; chưa kết luận tài trợ toàn phần |
| other | loại tài trợ khác được nêu rõ, như travel grant hoặc học bổng hiện vật |

Không suy mức tài trợ chỉ từ từ “scholarship”. Chưa công bố quyền lợi không tự gán other. Phủ định, các khoảng tỷ lệ và nhiều mức full/partial trong cùng bài được giữ để admin kiểm tra. Nội dung được ưu tiên hơn tiêu đề quảng bá; khác nhau sẽ có cảnh báo. Quy tắc có chủ đích bảo thủ, không thay thế việc đọc đầy đủ điều kiện chương trình.

Đề xuất do quy tắc có `derived_from: source_funding`, `derivation` và trích dẫn nguyên văn trong API. Admin đối chiếu giá trị và dẫn chứng trước khi áp dụng.

### Châu lục

Khi có quốc gia đến học duy nhất đã nhận diện và có dẫn chứng, backend đối chiếu bảng địa lý rồi đề xuất châu lục. Không yêu cầu bài phải viết sẵn từ “Oceania” khi nguồn xác nhận Australia. Tên tiếng Anh/Việt và một số tên thông dụng được nhận diện. Quốc gia đang lưu có thể là giá trị mặc định từ crawler: chỉ dùng khi nguồn có nhãn/quy tắc ngữ cảnh nơi đến học hoặc tiêu đề có địa điểm rõ ràng. Không dùng một quốc tịch được nêu trong điều kiện ứng viên để suy châu lục.

Ví dụ Australia/Úc → Oceania; Nhật Bản/Hàn Quốc → Asia; United States → North America; Germany → Europe. Bắc Mỹ gồm Northern America, Central America và Caribbean theo cách nhóm địa lý của ứng dụng.

Nguồn bảng: Unicode CLDR tại commit `7d2b9cb11cec08f4d333ad73209deb3df0711c3b`, gồm territory containment và tên en/vi. Dữ liệu được đóng gói tại `src/data/country-continents.json`, kèm `UNICODE-LICENSE.txt`; không gọi dịch vụ địa lý khi chạy app. Duyệt dữ liệu theo nhóm địa lý, không theo liên minh chính trị hay quốc gia quản lý lãnh thổ. Antarctica được đặt riêng; nhóm QO giả lập bị loại khỏi suy luận tự động.

Không tự suy từ Worldwide/Online/danh sách nhiều quốc gia hoặc quốc gia chưa nhận diện. Russia, Turkey, Kazakhstan, Azerbaijan, Georgia, Egypt, Cyprus, Armenia được xử lý thận trọng: cần châu lục rõ trong nguồn hoặc admin xác nhận. Không đoán vị trí một trường/thành phố thuộc quốc gia liên châu lục.

Châu lục suy từ quốc gia có `derived_from: country`, mã quốc gia, dẫn chứng và diễn giải. Nếu cần đổi quốc gia sang mã khác, admin phải chọn cả hai đề xuất quốc gia–châu lục khi áp dụng. Backend trả HTTP 400 với mã `AI_FIELD_DEPENDENCY` nếu thiếu trường phụ thuộc, tránh áp dụng châu lục cho một quốc gia khác hoặc bỏ sót châu lục khi áp dụng cặp đề xuất này. Khác bí danh nhưng cùng mã quốc gia không bắt buộc đổi cặp. Có thể chọn thủ công các ô hiện có trên webadmin; không cần thay giao diện để dùng API.

## Kết quả cũ và triển khai

Schema kết quả/hash tăng từ 3 lên 4. Kết quả đã phân tích trước bản này sẽ được nhận diện cũ và không được dùng để ghi đè; admin mở bài pending, bấm **Phân tích bằng AI**, chờ kết quả mới, chọn đề xuất rồi **Áp dụng**. Không tự chạy lại Gemini cho tất cả bài cũ. Giữ nguyên nội dung gốc, trạng thái duyệt và lịch sử.

Cập nhật backend, khởi động lại backend. Không cần migration mới hoặc tạo lại DB nếu DB đã chạy các migration hiện có trên main. Cấu hình GEMINI đang có được dùng lại. Không yêu cầu AI bịa giá trị chỉ để lấp đầy các ô. Đợt này không sửa hoặc phát hành giao diện Android/webadmin; những cải tiến nhãn và chọn cặp tự động trên webadmin vẫn chờ duyệt riêng.

## Kiểm tra

Backend: toàn bộ `node --test --test-concurrency=2`; riêng `tests/scholarshipClassification.test.js` kiểm tra loại tài trợ từ dẫn chứng, miễn 100% học phí, phủ định/khoảng tỷ lệ/nhiều chương trình, ưu tiên nội dung hơn tiêu đề, nhiều tên quốc gia, giá trị mặc định/quốc tịch/liên châu lục và kết quả chưa xác định là học bổng. HTTP/PostgreSQL kiểm tra áp dụng cặp trường, rollback khi thiếu phụ thuộc, giữ deadline/nội dung gốc/pending và lịch sử applied_fields.

Các kiểm tra dùng phản hồi mô phỏng, không gọi Gemini thật hay thay đổi DB EC2. Sau triển khai cần đối chiếu một bài crawl thật và dẫn chứng trước khi công khai.
