const express = require('express');
const router = express.Router();
const postController = require('../controllers/postController');
const { verifyToken } = require('../middlewares/authMiddleware');

const images = require('../controllers/postImageController');
router.get('/images/:file', (req,res,next) => req.headers.authorization ? verifyToken(req,res,next) : next(), images.serve);

router.get('/', postController.getPosts);
router.get('/mine', verifyToken, postController.myPosts);
router.get('/:id', postController.getPostById);
router.get('/:id/comments', postController.getComments);

router.post('/', verifyToken, images.upload, images.prepare, postController.createPost);
router.post('/:id/like', verifyToken, postController.toggleLikePost);
router.post('/:id/comments', verifyToken, postController.addComment);

module.exports = router;