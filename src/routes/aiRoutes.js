const express = require('express');
const { verifyToken } = require('../middlewares/authMiddleware');
const aiController = require('../controllers/aiController');

const { rateLimitAuth } = require('../middlewares/authRateLimit');
const router = express.Router();
router.use(verifyToken, rateLimitAuth('scholarship-recommendations', 20));

router.post('/recommend-scholarships', aiController.recommendScholarships);
router.get('/recommend-scholarships', aiController.recommendScholarships);

module.exports = router;