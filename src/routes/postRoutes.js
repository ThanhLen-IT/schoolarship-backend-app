const express = require('express');
const router = express.Router();
const postController = require('../controllers/postController');
const { verifyToken } = require('../middlewares/authMiddleware');

const images = require('../controllers/postImageController');
router.get('/images/:file', (req,res,next) => req.headers.authorization ? verifyToken(req,res,next) : next(), images.serve);

const completion = require('../controllers/mobileCompletionController');
router.get('/bookmarks', verifyToken, completion.bookmarks);
router.patch('/:id', verifyToken, completion.editPost);
router.delete('/:id', verifyToken, completion.deletePost);
router.patch('/:id/comments/:commentId', verifyToken, completion.editComment);
router.delete('/:id/comments/:commentId', verifyToken, completion.deleteComment);
router.put('/:id/bookmark', verifyToken, completion.bookmark);
router.delete('/:id/bookmark', verifyToken, completion.bookmark);

const optionalAuth = (req,res,next) => req.headers.authorization ? verifyToken(req,res,next) : next();
router.get('/', optionalAuth, postController.getPosts);
router.get('/mine', verifyToken, postController.myPosts);
router.get('/:id', optionalAuth, postController.getPostById);
router.get('/:id/comments', postController.getComments);

router.post('/', verifyToken, images.upload, images.prepare, postController.createPost);
router.post('/:id/like', verifyToken, postController.toggleLikePost);
router.post('/:id/comments', verifyToken, postController.addComment);

module.exports = router;