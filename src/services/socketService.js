const { Server } = require('socket.io');
const jwt = require('jsonwebtoken');
const pool = require('../config/db');
const { saveMessage, getConversation, positiveId } = require('./chatService');
let ioInstance = null;

async function authenticate(token, db = pool) {
  let decoded;
  try {
    decoded = jwt.verify(token, process.env.JWT_SECRET);
    if (!Number.isSafeInteger(Number(decoded.id)) || Number(decoded.id) <= 0) throw new Error();
  } catch {
    throw Object.assign(new Error('Phiên đăng nhập không hợp lệ hoặc đã hết hạn.'), { status: 401, authentication: true });
  }
  const result = await db.query(`SELECT id,is_active,
    COALESCE((to_jsonb(users)->>'token_version')::int,0) AS token_version FROM users WHERE id=$1`, [decoded.id]);
  const user = result.rows[0];
  if (!user || !user.is_active || Number(decoded.v ?? 0) !== Number(user.token_version))
    throw Object.assign(new Error('Tài khoản hoặc phiên đăng nhập không còn hiệu lực.'), { status: 401, authentication: true });
  return { id: Number(user.id), exp: decoded.exp };
}

async function authorizedSockets(rooms, db = pool) {
  if (!ioInstance) return [];
  const sockets = await ioInstance.in(rooms).fetchSockets();
  const permitted = [];
  for (const socket of sockets) {
    try { await authenticate(socket.data.token, db); permitted.push(socket); }
    catch { socket.emit('session_invalid'); socket.disconnect(true); }
  }
  return permitted;
}

function disconnectUser(id) {
 if (!ioInstance) return;
 for (const socket of ioInstance.sockets.sockets.values()) if (Number(socket.data.userId)===Number(id)) {
  socket.emit('session_invalid');socket.disconnect(true);
 }
}
async function publishNotification(notice, db = pool) {
 const sockets=await authorizedSockets(`user_${notice.user_id}`, db);
 const {owner_active,user_id,...data}=notice;
 for(const socket of sockets) socket.emit('new_notification',data);
}
async function publishMessage(result) {
  if (!ioInstance || !result.created) return;
  // Deliver only to the two account rooms, never to an arbitrary conversation room.
  const sockets = await authorizedSockets([`user_${result.senderId}`, `user_${result.recipientId}`]);
  for (const socket of sockets) {
    socket.emit('new_message', result.row);
    if (Number(socket.data.userId) === Number(result.recipientId))
      socket.emit('conversation_updated', { conversation_id: result.conversationId, last_message: result.row });
  }
}

function initSocket(httpServer) {
  ioInstance = new Server(httpServer, { cors: { origin: '*', methods: ['GET', 'POST'] }, maxHttpBufferSize: 65536 });
  ioInstance.use(async (socket, next) => {
    try {
      const raw = socket.handshake.auth?.token || socket.handshake.headers?.authorization;
      if (typeof raw !== 'string') throw new Error();
      socket.data.token = raw.replace(/^Bearer\s+/i, '');
      const user = await authenticate(socket.data.token);
      socket.data.userId = user.id;
      socket.data.exp = user.exp;
      next();
    } catch { const error=new Error('Không thể xác thực Socket.IO. Vui lòng đăng nhập lại.');error.data={code:'SESSION_INVALID'};next(error); }
  });
  ioInstance.on('connection', socket => {
    const userId = socket.data.userId;
    socket.join(`user_${userId}`);
    let expiryTimer;
    if (Number.isFinite(socket.data.exp)) {
      expiryTimer = setTimeout(() => { socket.emit('session_invalid'); socket.disconnect(true); }, Math.min(2147483647, Math.max(0, socket.data.exp * 1000 - Date.now())));
      expiryTimer.unref();
    }
    socket.on('disconnect', () => clearTimeout(expiryTimer));
    function guarded(handler) {
      return async (...args) => {
        const last = args[args.length - 1];
        const ack = typeof last === 'function' ? last : null;
        try {
          await authenticate(socket.data.token);
          const data = await handler(args[0]);
          ack?.({ success: true, ...(data === undefined ? {} : { data }) });
        } catch (error) {
          const response = { success: false, status: error.status || 500,
            message: error.status && error.status < 500 ? (error.publicMessage || error.message) : 'Không thể xử lý thao tác chat.' };
          if (ack) ack(response); else socket.emit('operation_error', response);
          if (error.authentication) { socket.emit('session_invalid'); socket.disconnect(true); }
        }
      };
    }
    socket.on('join_conversation', guarded(async raw => {
      const cid = positiveId(raw);
      await getConversation(pool, cid, userId);
      await socket.join(`conversation_${cid}`);
    }));
    socket.on('leave_conversation', guarded(async raw => { await socket.leave(`conversation_${positiveId(raw)}`); }));
    socket.on('send_message', guarded(async payload => {
      const result = await saveMessage(userId, payload?.conversation_id, payload);
      await publishMessage(result).catch(() => {});
      return result.row;
    }));
    socket.on('typing', guarded(async payload => {
      if (!payload || typeof payload !== 'object' || Array.isArray(payload) || typeof payload.is_typing !== 'boolean')
        throw Object.assign(new Error('Dữ liệu typing không hợp lệ.'), { status: 400 });
      const cid = positiveId(payload.conversation_id);
      await getConversation(pool, cid, userId);
      for (const peer of await authorizedSockets(`conversation_${cid}`)) {
        if (peer.id !== socket.id) peer.emit('user_typing', { conversation_id: cid, user_id: userId, is_typing: payload.is_typing });
      }
    }));
  });
  return ioInstance;
}
module.exports = { initSocket, getIO: () => ioInstance, publishMessage, publishNotification, disconnectUser };
