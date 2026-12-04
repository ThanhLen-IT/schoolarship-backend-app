const fs = require('node:fs/promises');
const path = require('node:path');
const { randomUUID } = require('node:crypto');
const multer = require('multer');
const sharp = require('sharp');
const pool = require('../config/db');
const root = path.join(__dirname, '../../media/posts');
const validName = /^[a-f0-9-]{36}\.webp$/i;
const error = (message) => Object.assign(new Error(message), {status:400,publicMessage:message});
const upload = multer({ storage:multer.memoryStorage(), limits:{fileSize:5*1024*1024, files:1, fields:6, fieldSize:100000},
  fileFilter: (req,file,done) => done(['image/jpeg','image/png','image/webp'].includes(file.mimetype) ? null : error('Chỉ nhận ảnh JPEG, PNG hoặc WebP.'), true),
}).single('image');
exports.upload = (req,res,next) => upload(req,res,err => { if (err && !err.status) err.status=400; next(err); });
exports.prepare = async (req,res,next) => {
  if (!req.file) return next();
  let bytes;
  try {
    const image = sharp(req.file.buffer,{limitInputPixels:20000000,animated:false});
    const info = await image.metadata();
    if (!['jpeg','png','webp'].includes(info.format) || (info.pages || 1)>1) throw error('Ảnh không hỗ trợ.');
    bytes = await image.rotate().resize(2048,2048,{fit:'inside',withoutEnlargement:true}).webp({quality:85}).toBuffer();
  } catch (_) { throw error('Ảnh không hợp lệ hoặc vượt giới hạn kích thước.'); }
  const filename = randomUUID()+'.webp';
  await fs.mkdir(root,{recursive:true});
  try { await fs.writeFile(path.join(root,filename),bytes,{flag:'wx'}); }
  catch (err) { await fs.unlink(path.join(root,filename)).catch(()=>{}); throw err; }
  req.postImageUrl = '/api/posts/images/'+filename;
  req.cleanupPostImage = () => fs.unlink(path.join(root,filename)).catch(()=>{});
  res.once('finish',()=> { if (!req.postImageCommitted) req.cleanupPostImage(); });
  next();
};
exports.serve = async (req,res) => {
  res.set('Cache-Control','private, no-store');
  res.set('X-Content-Type-Options','nosniff');
  if (!validName.test(req.params.file)) return res.status(404).end();
  const result = await pool.query(`SELECT p.id FROM posts p JOIN users u ON u.id=p.author_id
    LEFT JOIN scholarships s ON s.id=p.scholarship_id
    WHERE p.image_url=$1 AND (
      (u.is_active AND p.moderation_status='published' AND (p.scholarship_id IS NULL OR s.status='published'))
      OR p.author_id=$2 OR $3::boolean) LIMIT 1`,
    ['/api/posts/images/'+req.params.file,req.user?.id || null,req.user?.role==='admin']);
  if (!result.rows.length) return res.status(404).end();
  return res.sendFile(req.params.file,{root,dotfiles:'deny'});
};
