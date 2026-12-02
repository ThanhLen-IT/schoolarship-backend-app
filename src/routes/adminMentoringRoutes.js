const express = require('express');
const router = express.Router();
const {
  verifyToken,
  authorizeRoles,
} = require('../middlewares/authMiddleware');
const controller = require('../controllers/mentoringOutcomeController');

router.use(verifyToken, authorizeRoles('admin'));
router.get('/outcome-submissions', controller.list);
router.get('/outcome-submissions/:id/evidence', controller.evidence);
router.patch('/outcome-submissions/:id/review', controller.review);
// Legacy API also requires an actual submitted evidence record.
router.patch('/applications/:id/outcome', controller.reviewLegacy);

module.exports = router;
