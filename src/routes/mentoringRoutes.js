const express = require('express');
const router = express.Router();
const { verifyToken } = require('../middlewares/authMiddleware');
const controller = require('../controllers/mentoringProgressController');

router.use(verifyToken);
router.get('/applications/mine', controller.getMyApplications);
router.get('/applications/:id', controller.getApplicationById);
router.post('/applications', controller.createApplication);
const files = require('../controllers/mobileFilesController');
const { uploadEvidence } = require('../middlewares/uploadMiddleware');
router.post(
  '/applications/with-cv',
  files.cleanupFailedPdf,
  uploadEvidence.single('cv'),
  files.validatePdf,
  controller.createApplication,
);
router.get('/applications/:id/cv', files.cv);
const outcomes = require('../controllers/mentoringOutcomeController');
router.post(
  '/applications/:id/outcome-submissions',
  files.cleanupFailedPdf,
  uploadEvidence.single('evidence_file'),
  files.validatePdf,
  outcomes.submit,
);
router.get('/outcome-submissions/:id/evidence', outcomes.evidence);
router.patch(
  '/applications/:id/progress',
  controller.updateApplicationProgress,
);
router.post(
  '/applications/:id/response-requests',
  controller.createResponseRequest,
);
router.get(
  '/applications/:id/response-requests',
  controller.listResponseRequests,
);
router.patch('/response-requests/:id/respond', controller.respondToRequest);

module.exports = router;
