const express = require('express');
const router = express.Router();
const userController = require('../controllers/userController');
const { verifyToken } = require('../middlewares/authMiddleware');

// Toàn bộ API này đều yêu cầu đăng nhập
router.use(verifyToken);
const completion = require('../controllers/mobileCompletionController');
router.put('/:id/follow', completion.follow);
router.delete('/:id/follow', completion.follow);
router.get('/:id/connections/:direction', completion.followList);
const publicUsers = require('../controllers/publicUserController');
router.get('/search', publicUsers.search);
router.get('/by-username/:username', publicUsers.byUsername);
router.get('/:id/public', publicUsers.byId);

const mobile = require('../controllers/mobileController');
const files = require('../controllers/mobileFilesController');
router.post('/avatar', files.avatarUpload, files.avatar);
router.delete('/me', mobile.closeAccount);

router.put('/profile', userController.updateProfile);
router.patch('/mentor-status', userController.toggleMentorStatus);
router.post('/saved/:scholarshipId', userController.saveScholarship);
router.delete('/saved/:scholarshipId', userController.unsaveScholarship);
router.get('/saved', userController.getSavedScholarships);

module.exports = router;
