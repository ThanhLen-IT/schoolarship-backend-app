const express = require("express");
const router = express.Router();

const scholarshipController = require("../controllers/scholarshipController");

const {
  verifyToken,
  authorizeRoles,
} = require("../middlewares/authMiddleware");

// Tất cả API bên dưới đều yêu cầu đăng nhập
// và tài khoản phải có role = 'admin'.
router.use(verifyToken, authorizeRoles("admin"));

const cleanup = require('../controllers/scholarshipCleanupController');
router.post('/cleanup/preview', cleanup.preview);
router.post('/cleanup/execute', cleanup.execute);

const ai = require('../controllers/scholarshipAiController');
router.post('/duplicates/check', scholarshipController.checkDuplicates);
router.get('/ai/status', ai.status);
router.get('/ai/batches', ai.batches);
router.get('/ai/reviews', ai.list);
router.post('/ai/reviews', ai.enqueue);
router.post('/ai/reviews/batch', ai.enqueueFiltered);
router.get('/:id/ai-review', ai.latest);
router.post('/:id/ai-review', ai.enqueue);
router.post('/:id/ai-review/apply', ai.apply);

router.get('/sources', scholarshipController.getAdminScholarshipSources);

// Lấy danh sách học bổng cho Web Admin
router.get("/", scholarshipController.getAdminScholarships);

// Xem chi tiết một học bổng
router.get("/:id", scholarshipController.getAdminScholarshipById);

// Tạo học bổng
router.post("/", scholarshipController.createScholarship);

// Chỉnh sửa thông tin học bổng
router.put("/:id", scholarshipController.updateScholarship);

// Duyệt và công khai học bổng
router.patch("/:id/approve", scholarshipController.approveScholarship);

// Từ chối học bổng
router.patch("/:id/reject", scholarshipController.rejectScholarship);

// Lưu trữ học bổng
router.patch("/:id/archive", scholarshipController.archiveScholarship);

// Xóa học bổng
router.delete("/:id", scholarshipController.deleteScholarship);

module.exports = router;
