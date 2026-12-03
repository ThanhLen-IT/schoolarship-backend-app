# Socket.IO và ranking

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
Đã bỏ chức năng/API gợi ý học bổng cho sinh viên theo quyết định phạm vi. AI hỗ trợ admin kiểm duyệt học bổng vẫn hoạt động. Xem `docs/MOBILE_ADMIN_REALTIME.md` cho thay đổi hiện tại.

## Ranking
Giới hạn toàn bộ bảng theo học bổng ở top 8 trước phân trang. Mentor thiếu dữ liệu có rank/hidden_rank null, is_top_8 false; không có huy hiệu top 100. XP chỉ là ranking_score × 10; delta_xp null khi không thể suy ra việc vượt hạng bằng XP (khác độ tin cậy/thiếu dữ liệu/vượt trần).

Cache số liệu tối đa 30 phút, tối đa 100 học bổng; được sử dụng sau request đầu và có worker cập nhật định kỳ. Mỗi request vẫn kiểm tra học bổng công khai và roster mentor hiện tại để việc vô hiệu hóa/thu hồi duyệt/đổi username có hiệu lực ngay. Thao tác ghi thành công qua API xóa cache; thay đổi DB trực tiếp có thể chờ hết TTL cho số liệu. Không lưu lỗi DB vào cache.

## Kiểm tra
npm test chạy test HTTP/PostgreSQL và Socket.IO server/client thật. Gemini/email/webhook được mô phỏng; không cần hoặc gọi API key thật. Test mới kiểm tra quyền phòng, payload sai, tài khoản bị khóa/token thu hồi/hết hạn, gửi lại xuyên REST/Socket, rollback, engine fallback, model cấu hình, candidate/eligibility, giới hạn request và cache/worker/top 8.
