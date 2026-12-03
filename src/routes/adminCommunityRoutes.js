const router = require('express').Router();
const {
  verifyToken,
  authorizeRoles,
} = require('../middlewares/authMiddleware');
const { rateLimitAuth } = require('../middlewares/authRateLimit');
const c = require('../controllers/adminCommunityController');
router.use(verifyToken, authorizeRoles('admin'));
router.get('/users', c.users);
router.patch(
  '/users/:id/status',
  rateLimitAuth('admin-user-status', 60),
  c.setUserActive,
);
router.get('/posts', c.posts);
router.patch(
  '/posts/:id/moderation',
  rateLimitAuth('admin-post-moderation', 120),
  c.moderatePost,
);
router.get('/moderation/audit', c.audit);
module.exports = router;
