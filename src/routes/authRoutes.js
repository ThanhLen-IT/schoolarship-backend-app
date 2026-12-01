const express = require('express');
const router = express.Router();
const authController = require('../controllers/authController');
const { rateLimitAuth } = require('../middlewares/authRateLimit');
const { verifyToken } = require('../middlewares/authMiddleware');

router.post('/register', authController.register);
router.post('/login', rateLimitAuth('login', 30), authController.login);
router.post('/forgot-password', rateLimitAuth('forgot', 10), authController.forgotPassword);
router.post('/admin/forgot-password', rateLimitAuth('forgot', 10), (req, res, next) => { req.passwordResetAudience = 'admin'; next(); }, authController.forgotPassword);
router.post('/reset-password', rateLimitAuth('reset', 20), authController.resetPassword);
router.post('/change-password', verifyToken, rateLimitAuth('change', 5), authController.changePassword);

router.get('/me', verifyToken, authController.getMe);

module.exports = router;