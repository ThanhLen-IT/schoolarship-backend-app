const pool = require('../config/db');

function fail(status, publicMessage) {
  const error = new Error(publicMessage);
  Object.assign(error, { status, publicMessage });
  throw error;
}
function positiveId(value) {
  const n = Number(value);
  if (!Number.isSafeInteger(n) || n <= 0) fail(400, 'ID hội thoại không hợp lệ.');
  return n;
}
async function getConversation(db, cid, userId, lock = false) {
  const result = await db.query(`SELECT c.id,c.user1_id,c.user2_id FROM conversations c
    JOIN users u ON u.id=CASE WHEN c.user1_id=$2 THEN c.user2_id ELSE c.user1_id END
    WHERE c.id=$1 AND (c.user1_id=$2 OR c.user2_id=$2) AND u.is_active=TRUE
    ${lock ? 'FOR UPDATE OF c' : ''}`, [positiveId(cid), userId]);
  if (!result.rows.length) fail(404, 'Không tìm thấy cuộc trò chuyện của bạn.');
  return result.rows[0];
}
async function saveMessage(userId, conversationId, payload) {
  const cid = positiveId(conversationId);
  const message = payload?.message;
  const key = payload?.client_message_id;
  if (typeof message !== 'string' || !message.trim() || message.trim().length > 4000)
    fail(400, 'Tin nhắn cần 1–4000 ký tự.');
  if (typeof key !== 'string' || !/^[a-f0-9]{8}-[a-f0-9]{4}-[1-5][a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}$/i.test(key))
    fail(400, 'Mã tin nhắn không hợp lệ.');
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    const conv = await getConversation(client, cid, userId, true);
    const inserted = await client.query(`INSERT INTO chat_messages(conversation_id,sender_id,message,client_message_id)
      VALUES($1,$2,$3,$4) ON CONFLICT(conversation_id,sender_id,client_message_id) DO NOTHING
      RETURNING id,conversation_id,sender_id,message,is_read,created_at,client_message_id`, [cid, userId, message.trim(), key]);
    let row = inserted.rows[0];
    const recipientId = Number(conv.user1_id) === Number(userId) ? conv.user2_id : conv.user1_id;
    if (row) {
      await client.query('UPDATE conversations SET last_message=$2,last_message_at=NOW() WHERE id=$1', [cid, row.message]);
      await client.query(`INSERT INTO notifications(user_id,title,content,type,reference_id)
        VALUES($1,'Tin nhắn mới','Bạn có tin nhắn mới trong cuộc trò chuyện.','chat',$2)`, [recipientId, cid]);
    } else {
      row = (await client.query(`SELECT id,conversation_id,sender_id,message,is_read,created_at,client_message_id
        FROM chat_messages WHERE conversation_id=$1 AND sender_id=$2 AND client_message_id=$3`, [cid, userId, key])).rows[0];
    }
    await client.query('COMMIT');
    return { row, created: inserted.rows.length > 0, recipientId, senderId: userId, conversationId: cid };
  } catch (error) {
    await client.query('ROLLBACK').catch(() => {});
    throw error;
  } finally { client.release(); }
}
module.exports = { saveMessage, getConversation, positiveId };
