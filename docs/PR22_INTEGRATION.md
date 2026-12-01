# Socket.IO, gợi ý học bổng và ranking

Nhánh AI-03 đã tích hợp backend của PR #23, giữ AI kiểm duyệt, giám sát và schema mới. Có thể merge #23 trước rồi #22. Cả hai đều giữ nguyên dữ liệu DB; chạy backup và migrate:mobile trước khi bật backend mới.

## Chat
REST và Socket.IO cùng dùng chatService. Mỗi tin nhắn cần client_message_id UUID; nếu gửi lại cùng mã, trả tin cũ, không sửa nội dung hoặc tạo thêm thông báo. Ghi tin, last_message và thông báo trong cùng transaction.

Socket dùng auth.token hoặc Authorization Bearer lúc handshake. Kiểm tra tài khoản đang hoạt động và token_version cả lúc kết nối, mỗi thao tác và trước khi gửi dữ liệu tới socket nhận. Token hết hạn bị đóng; token bị thu hồi không nhận được tin/typing mới. Không gửi token trong query URL.

Các event có acknowledgement dạng {success,data} hoặc {success:false,status,message}:
- join_conversation: ID hội thoại nguyên dương; chỉ hai thành viên được vào phòng.
- leave_conversation: ID hội thoại.
- send_message: {conversation_id,message,client_message_id}; 1–4000 ký tự.
- typing: {conversation_id,is_typing:boolean}; kiểm tra dữ liệu và thành viên.

new_message được gửi đến các thiết bị đăng nhập hợp lệ của hai thành viên, kể cả tin gửi qua REST; conversation_updated gửi người nhận. Gửi lại cùng mã không phát lại event. Payload sai được trả lỗi và không làm dừng Node.

Nếu Nginx proxy Socket.IO, location tương ứng cần proxy_http_version 1.1, proxy_set_header Upgrade $http_upgrade và proxy_set_header Connection "upgrade". REST chat vẫn được hỗ trợ.

## Gợi ý cho sinh viên
GET/POST /api/ai/recommend-scholarships yêu cầu JWT, giới hạn chung 20 request/15 phút/người. Chấp nhận limit 1–10, study_level, major, skills, target_country, gpa (0–10). Email, tên và dữ liệu xác thực không gửi tới Gemini.

Dùng cùng GEMINI_MODEL, GEMINI_API_KEY, SCHOLARSHIP_AI_ENABLED với cấu hình backend. API key nằm trong header, không nằm trong URL. Kết quả hợp lệ được cache tối đa 5 phút theo tài khoản/hồ sơ/candidate/model; cache tối đa 200 mục.

Lọc bài published, hạn nộp theo ngày Việt Nam và bậc học study_levels. Lấy tối đa 200 bài mới nhất, chọn 50 candidate liên quan nhất cho AI; không đưa ID ngoài candidate hoặc lặp vào đầu ra. Chưa rõ hạn/bậc học phải ghi chú. GPA, quốc tịch và các điều kiện khác vẫn cần đối chiếu trang chính thức; match_score đo mức liên quan, không phải xác suất đậu.

Response engine phản ánh nguồn thực tế:
- gemini-ai: model đã cấu hình trả đầu ra hợp lệ.
- smart-matching: AI tắt/chưa cấu hình/lỗi/đầu ra sai hoặc không có candidate; xem fallback_reason. Thuật toán dự phòng không khẳng định bài còn mở hoặc đủ điều kiện khi chưa có bằng chứng.

Không cần thêm cột GPA/bậc học vào users để gọi: client có thể gửi thông tin hiện tại theo request.

## Ranking
Giới hạn toàn bộ bảng theo học bổng ở top 8 trước phân trang. Mentor thiếu dữ liệu có rank/hidden_rank null, is_top_8 false; không có huy hiệu top 100. XP chỉ là ranking_score × 10; delta_xp null khi không thể suy ra việc vượt hạng bằng XP (khác độ tin cậy/thiếu dữ liệu/vượt trần).

Cache số liệu tối đa 30 phút, tối đa 100 học bổng; được sử dụng sau request đầu và có worker cập nhật định kỳ. Mỗi request vẫn kiểm tra học bổng công khai và roster mentor hiện tại để việc vô hiệu hóa/thu hồi duyệt/đổi username có hiệu lực ngay. Thao tác ghi thành công qua API xóa cache; thay đổi DB trực tiếp có thể chờ hết TTL cho số liệu. Không lưu lỗi DB vào cache.

## Kiểm tra
npm test chạy test HTTP/PostgreSQL và Socket.IO server/client thật. Gemini/email/webhook được mô phỏng; không cần hoặc gọi API key thật. Test mới kiểm tra quyền phòng, payload sai, tài khoản bị khóa/token thu hồi/hết hạn, gửi lại xuyên REST/Socket, rollback, engine fallback, model cấu hình, candidate/eligibility, giới hạn request và cache/worker/top 8.
