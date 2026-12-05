const express = require('express');
const http = require('http');
const cors = require('cors');
require('dotenv').config();

// Khởi chạy kết nối Database
const pool = require('./config/db');
const { initSocket } = require('./services/socketService');

const app = express();
app.set('trust proxy', 'loopback');

// Middlewares
// Register before CORS/body parsers so preflight and malformed JSON are logged.
const { createRequestLogger } = require('./middlewares/requestLogger');
const { errorHandler } = require('./middlewares/errorHandler');
const { verifyToken, authorizeRoles } = require('./middlewares/authMiddleware');
const { createRequestMetrics } = require('./services/requestMetrics');
const requestMetrics = createRequestMetrics();
const monitoring = require('./services/adminMonitoring').createAdminMonitoring({ db: pool, metrics: requestMetrics });
monitoring.start();
app.use(createRequestLogger({ observe: requestMetrics.record }));
app.use(cors());
app.use(express.json());
app.use(express.urlencoded({ extended: true }));
// Successful application writes invalidate cached ranking metrics immediately.
app.use(require('./controllers/mentorRankingController').invalidateAfterWrite);

app.get('/media/avatars/:file', require('./controllers/mobileFilesController').serveAvatar);

// Khai báo Routes
const authRoutes = require("./routes/authRoutes");
const userRoutes = require("./routes/userRoutes");
const scholarshipRoutes = require("./routes/scholarshipRoutes");
const adminCrawlerRoutes = require("./routes/adminCrawlerRoutes");
const adminScholarshipRoutes = require("./routes/adminScholarshipRoutes");
const mentorRoutes = require("./routes/mentorRoutes");
const adminMentorRoutes = require("./routes/adminMentorRoutes");
const postRoutes = require("./routes/postRoutes");
const mentoringRoutes = require("./routes/mentoringRoutes");
const adminMentoringRoutes = require("./routes/adminMentoringRoutes");


app.use("/api/auth", authRoutes);
app.use("/api/users", userRoutes);
app.use("/api/scholarships", scholarshipRoutes);
app.use("/api/admin/crawler", adminCrawlerRoutes);
app.use("/api/admin/scholarships", adminScholarshipRoutes);
app.use("/api/mentors", mentorRoutes);
app.use("/api/admin/mentors", adminMentorRoutes);
app.use("/api/posts", postRoutes);
app.use("/api/mentoring", mentoringRoutes);
app.use("/api/admin/mentoring", adminMentoringRoutes);
app.use("/api/admin", require("./routes/adminCommunityRoutes"));

app.get('/api/admin/statistics', verifyToken, authorizeRoles('admin'),
    require('./controllers/adminStatisticsController').getStatistics);
app.get('/api/admin/monitoring', verifyToken, authorizeRoles('admin'), async (req,res) => {
    try {
        const data=await monitoring.snapshot(req.query.hours === undefined ? 24 : Number(req.query.hours));
        res.set('Cache-Control','no-store');
        res.json({success:true,data:{...data,services:{backend:'up',database:'ready'}}});
    } catch(error) {
        req.logError?.(error);
        res.status(error.status||503).json({success:false,message:error.status===400?error.message:'Không thể tải giám sát. Kiểm tra DB và migration.'});
    }
});

app.get('/api/admin/review-audit', verifyToken, authorizeRoles('admin'),
    require('./controllers/adminReviewAuditController').listReviewAudit);

app.use('/api', require('./routes/mobileRoutes'));

// Liveness: confirms the Express process is running.
app.get('/health', (req, res) => {
    return res.status(200).json({ success: true, status: 'up' });
});

// Readiness: reports whether PostgreSQL is reachable before the demo.
app.get('/health/ready', async (req, res) => {
    try {
        await pool.query('SELECT 1');
        return res.status(200).json({ success: true, status: 'ready' });
    } catch (error) {
        req.logError?.(error);
        return res.status(503).json({ success: false, status: 'database_unavailable' });
    }
});

// Midterm readiness also checks that the additive Ranking migration is installed.
app.get('/health/midterm', async (req, res) => {
    try {
        await pool.query('SELECT mentoring_started_at, scholarship_outcome FROM mentee_applications LIMIT 0');
        await pool.query('SELECT id FROM mentoring_response_requests LIMIT 0');
        await pool.query('SELECT id FROM mentoring_outcome_submissions LIMIT 0');
        await pool.query('SELECT ingestion_origin FROM scholarships LIMIT 0');
        return res.status(200).json({ success: true, status: 'midterm_ready' });
    } catch (error) {
        req.logError?.(error);
        return res.status(503).json({ success: false, status: 'midterm_schema_unavailable' });
    }
});

// Health check
app.get('/', (req, res) => {
    res.json({
        message: 'Scholarship Gateway API is running smoothly!',
        status: 'Healthy',
        version: '1.2.0',
        database: process.env.DB_NAME
    });
});

// Middleware xử lý lỗi tập trung
app.use(errorHandler);

const server = http.createServer(app);
initSocket(server);
const notificationDelivery = require('./services/notificationDeliveryService').createNotificationDelivery({
    db: pool, publish: require('./services/socketService').publishNotification,
    onError: error => console.error('Không thể chuyển thông báo realtime:', error.code || error.name)
});
notificationDelivery.start();
require('./services/scholarshipReminderService').createScholarshipReminder({
    db: pool, onError: error => console.error('Không thể tạo nhắc hạn học bổng:', error.code || error.name)
}).start();

const PORT = process.env.PORT || 5000;
require('./controllers/scholarshipAiController').startWorker();
require('./controllers/mentorRankingController').startRankingCronJob();
server.listen(PORT, () => {
  console.log(`🚀 Server & Socket.IO đang chạy tại: http://localhost:${PORT}`);
});
