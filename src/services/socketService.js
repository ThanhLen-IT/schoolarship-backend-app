const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');

let ioInstance = null;

function initSocket(httpServer) {
  ioInstance = new Server(httpServer, {
    cors: {
      origin: '*',
      methods: ['GET', 'POST', 'PATCH']
    }
  });

  // Xác thực JWT khi client Android kết nối Socket
  ioInstance.use((socket, next) => {
    try {
      const rawToken =
        socket.handshake.auth?.token ||
        socket.handshake.headers?.authorization ||
        socket.handshake.query?.token;

      if (!rawToken) {
        return next(new Error('Thiếu token xác thực Socket.IO'));
      }

      const token = String(rawToken).replace(/^Bearer\s+/i, '');
      const decoded = jwt.verify(token, process.env.JWT_SECRET);
      socket.user = decoded;
      return next();
    } catch (err) {
      return next(new Error('Token Socket.IO không hợp lệ'));
    }
  });

  ioInstance.on('connection', (socket) => {
    const userId = Number(socket.user.id);
    socket.join(`user_${userId}`);

    // Tham gia phòng chat 1-1
    socket.on('join_conversation', (conversationId) => {
      const convId = Number(conversationId);
      if (Number.isSafeInteger(convId) && convId > 0) {
        socket.join(`conversation_${convId}`);
      }
    });

    socket.on('leave_conversation', (conversationId) => {
      const convId = Number(conversationId);
      if (Number.isSafeInteger(convId) && convId > 0) {
        socket.leave(`conversation_${convId}`);
      }
    });

    // Gửi tin nhắn trực tiếp qua Socket (lưu DB + phát realtime)
    socket.on('send_message', async (payload, ack) => {
      try {
        const conversationId = Number(payload?.conversation_id);
        const text = String(payload?.message || '').trim();
        const clientMessageId = payload?.client_message_id || null;

        if (!conversationId || !text) {
          if (typeof ack === 'function') ack({ success: false, message: 'Dữ liệu tin nhắn không hợp lệ.' });
          return;
        }

        const convRes = await pool.query(
          'SELECT id, user1_id, user2_id FROM conversations WHERE id = $1 AND (user1_id = $2 OR user2_id = $2)',
          [conversationId, userId]
        );
        if (!convRes.rows.length) {
          if (typeof ack === 'function') ack({ success: false, message: 'Không có quyền truy cập hội thoại.' });
          return;
        }

        const insertRes = await pool.query(
          `INSERT INTO chat_messages (conversation_id, sender_id, message, client_message_id)
           VALUES ($1, $2, $3, $4)
           ON CONFLICT (conversation_id, sender_id, client_message_id)
           WHERE client_message_id IS NOT NULL
           DO UPDATE SET message = EXCLUDED.message
           RETURNING *`,
          [conversationId, userId, text, clientMessageId]
        );

        const savedMsg = insertRes.rows[0];
        await pool.query(
          'UPDATE conversations SET last_message = $1, last_message_at = CURRENT_TIMESTAMP WHERE id = $2',
          [text, conversationId]
        );

        const conv = convRes.rows[0];
        const recipientId = Number(conv.user1_id) === userId ? Number(conv.user2_id) : Number(conv.user1_id);

        ioInstance.to(`conversation_${conversationId}`).emit('new_message', savedMsg);
        ioInstance.to(`user_${recipientId}`).emit('conversation_updated', {
          conversation_id: conversationId,
          last_message: savedMsg
        });

        if (typeof ack === 'function') ack({ success: true, data: savedMsg });
      } catch (error) {
        if (typeof ack === 'function') ack({ success: false, message: 'Không thể gửi tin nhắn realtime.' });
      }
    });

    // Trạng thái đang nhập (typing indicator)
    socket.on('typing', ({ conversation_id, is_typing }) => {
      const convId = Number(conversation_id);
      if (convId > 0) {
        socket.to(`conversation_${convId}`).emit('user_typing', {
          conversation_id: convId,
          user_id: userId,
          is_typing: Boolean(is_typing)
        });
      }
    });
  });

  return ioInstance;
}

function getIO() {
  return ioInstance;
}

module.exports = { initSocket, getIO };