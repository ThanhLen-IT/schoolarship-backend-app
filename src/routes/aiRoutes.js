const express = require('express');
const { verifyToken } = require('../middlewares/authMiddleware');
const aiController = require('../controllers/aiController');

const router = express.Router();

router.post('/recommend-scholarships', verifyToken, aiController.recommendScholarships);
router.get('/recommend-scholarships', verifyToken, aiController.recommendScholarships);

module.exports = router;