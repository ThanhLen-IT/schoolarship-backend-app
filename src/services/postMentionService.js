const MAX_MENTIONED_USERS = 10;

function extractMentions(title, content) {
  const mentions = [];
  for (const [field, text] of Object.entries({ title, content })) {
    // Exclude email addresses, URL paths and partial/overlong handles.
    const regex = /(^|[^\p{L}\p{N}_@/])@([a-z0-9_]{3,30})(?![\p{L}\p{N}_@])/giu;
    for (const match of text.matchAll(regex)) {
      const start = match.index + match[1].length;
      mentions.push({ field, username: match[2].toLowerCase(), start_index: start,
        end_index: start + match[2].length + 1 });
    }
  }
  if (new Set(mentions.map(item => item.username)).size > MAX_MENTIONED_USERS) {
    const error = new Error('Mỗi bài viết chỉ được nhắc tối đa 10 tài khoản.');
    error.statusCode = 400;
    throw error;
  }
  return mentions;
}

async function saveMentions(client, post, mentions, authorId, notify = true) {
  if (!mentions.length) return [];
  const users = await client.query(
    'SELECT id, username FROM users WHERE is_active = TRUE AND username = ANY($1::text[])',
    [[...new Set(mentions.map(item => item.username))]]);
  const byUsername = new Map(users.rows.map(user => [user.username, user.id]));
  const saved = [];
  const notified = new Set();
  for (const mention of mentions) {
    const userId = byUsername.get(mention.username);
    if (!userId) continue; // Unknown handles stay ordinary text.
    await client.query(
      'INSERT INTO post_mentions(post_id,user_id,username,field,start_index,end_index) VALUES($1,$2,$3,$4,$5,$6)',
      [post.id, userId, mention.username, mention.field, mention.start_index, mention.end_index]);
    saved.push({ ...mention, user_id: userId });
    if (notify && Number(userId) !== Number(authorId) && !notified.has(userId)) {
      await client.query(
        'INSERT INTO notifications(user_id,title,content,type,reference_id) VALUES($1,$2,$3,$4,$5)',
        [userId, 'Bạn được nhắc tên trong bài viết', 'Mở bài viết để xem nội dung.', 'post_mention', post.id]);
      notified.add(userId);
    }
  }
  return saved;
}

const mentionFields = `COALESCE((SELECT json_agg(json_build_object(
  'user_id', pm.user_id, 'username', pm.username, 'field', pm.field,
  'start_index', pm.start_index, 'end_index', pm.end_index) ORDER BY pm.field, pm.start_index)
  FROM post_mentions pm JOIN users mentioned_user ON mentioned_user.id = pm.user_id
  WHERE pm.post_id = p.id AND mentioned_user.is_active = TRUE), '[]'::json) AS mentions`;

module.exports = { extractMentions, saveMentions, mentionFields };
