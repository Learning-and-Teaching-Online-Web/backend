"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.courseController = void 0;
const upload_middleware_1 = require("../middlewares/upload.middleware");
const course_service_1 = require("../services/course.service");
const attendance_service_1 = require("../services/attendance.service");
const sharedLessonQuiz_service_1 = require("../services/sharedLessonQuiz.service");
function resolveCourseErrorStatus(error, fallbackStatus = 400) {
    if (error instanceof course_service_1.CourseServiceError || error instanceof attendance_service_1.AttendanceError) {
        return { status: error.statusCode, message: error.message };
    }
    const message = error instanceof Error ? error.message : String(error);
    return { status: fallbackStatus, message };
}
function extractUploadedMedia(req) {
    if (!req.file?.path)
        return undefined;
    return {
        path: req.file.path,
        mimetype: req.file.mimetype,
        originalname: req.file.originalname
    };
}
exports.courseController = {
    // Create a new course
    async create(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.createCourse(userId, req.body);
            res.status(201).json({ success: true, message: 'Tạo khóa học thành công', data: result });
        }
        catch (error) {
            console.error('Error in createCourse controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Update a course
    async update(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.updateCourse(userId, courseId, req.body);
            res.status(200).json({ success: true, message: 'Cập nhật khóa học thành công', data: result });
        }
        catch (error) {
            console.error('Error in updateCourse controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Delete/Archive a course
    async delete(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.deleteCourse(userId, courseId);
            res.status(200).json({ success: true, message: 'Xóa (Lưu trữ) khóa học thành công', data: result });
        }
        catch (error) {
            console.error('Error in deleteCourse controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Add teaching schedule slot to a course
    async addSchedule(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.addSchedule(userId, courseId, req.body);
            res.status(201).json({ success: true, message: 'Thêm lịch dạy thành công', data: result });
        }
        catch (error) {
            console.error('Error in addSchedule controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Delete all schedules of a course
    async deleteSchedules(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            await course_service_1.courseService.deleteCourseSchedules(userId, courseId);
            res.status(200).json({ success: true, message: 'Xóa lịch dạy thành công' });
        }
        catch (error) {
            console.error('Error in deleteSchedules controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Add lesson to a course
    async addLesson(req, res) {
        const uploadedFile = extractUploadedMedia(req);
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            if (!userId) {
                await (0, upload_middleware_1.cleanupUploadedTempFile)(uploadedFile?.path);
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.addLesson(userId, courseId, (req.body || {}), uploadedFile);
            res.status(201).json({ success: true, message: 'Thêm bài giảng video thành công', data: result });
        }
        catch (error) {
            await (0, upload_middleware_1.cleanupUploadedTempFile)(uploadedFile?.path);
            console.error('Error in addLesson controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    // Update a lesson in a course
    async updateLesson(req, res) {
        const uploadedFile = extractUploadedMedia(req);
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                await (0, upload_middleware_1.cleanupUploadedTempFile)(uploadedFile?.path);
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.updateLesson(userId, courseId, lessonId, (req.body || {}), uploadedFile);
            res.status(200).json({ success: true, message: 'Cập nhật bài giảng video thành công', data: result });
        }
        catch (error) {
            await (0, upload_middleware_1.cleanupUploadedTempFile)(uploadedFile?.path);
            console.error('Error in updateLesson controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    // Delete a lesson from a course
    async deleteLesson(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.deleteLesson(userId, courseId, lessonId);
            res.status(200).json({ success: true, message: 'Xóa bài giảng video thành công', data: result });
        }
        catch (error) {
            console.error('Error in deleteLesson controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    /**
     * [BE-SUM-02] POST /api/courses/:id/lessons/:lessonId/summarize
     */
    async summarizeLesson(req, res) {
        const uploadedFile = extractUploadedMedia(req);
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                await (0, upload_middleware_1.cleanupUploadedTempFile)(uploadedFile?.path);
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const body = (req.body || {});
            const result = await course_service_1.courseService.triggerLessonSummary(userId, courseId, lessonId, {
                videoUrl: typeof body.video_url === 'string' ? body.video_url : undefined,
                durationSeconds: body.duration_seconds !== undefined && Number.isFinite(Number(body.duration_seconds))
                    ? Number(body.duration_seconds)
                    : undefined,
                uploadedFile
            });
            res.status(202).json({
                success: true,
                message: 'Đã tiếp nhận yêu cầu tạo tóm tắt bài học bằng AI.',
                data: result
            });
        }
        catch (error) {
            await (0, upload_middleware_1.cleanupUploadedTempFile)(uploadedFile?.path);
            console.error('Error in summarizeLesson controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    /**
     * [BE-SUM-02] PATCH /api/courses/:id/lessons/:lessonId/summary
     */
    async updateLessonSummary(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.updateLessonSummary(userId, courseId, lessonId, (req.body || {}));
            res.status(200).json({
                success: true,
                message: 'Cập nhật nội dung tóm tắt bài học thành công.',
                data: result
            });
        }
        catch (error) {
            console.error('Error in updateLessonSummary controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    /**
     * [BE-SUM-02] GET /api/courses/:id/lessons/:lessonId/summary
     */
    async getLessonSummary(req, res) {
        try {
            const userId = req.user?.id;
            const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.getLessonSummary(userId, userRole, courseId, lessonId);
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in getLessonSummary controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    async getProgress(req, res) {
        try {
            const userId = req.user?.id;
            const courseId = req.params.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.getCourseLessonProgress(userId, courseId);
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in getProgress controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    async getMyAttendance(req, res) {
        try {
            const userId = req.user?.id;
            const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
            const courseId = req.params.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await attendance_service_1.attendanceService.getMyCourseAttendance(courseId, userId, userRole);
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in getMyAttendance controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    async getLessonQuizzes(req, res) {
        try {
            const courseId = req.params.id;
            const quizzesMap = await sharedLessonQuiz_service_1.sharedLessonQuizService.getCourseLessonQuizzes(courseId);
            res.status(200).json({ success: true, data: quizzesMap });
        }
        catch (error) {
            console.error('Error in getLessonQuizzes controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    async recordLessonWatchProgress(req, res) {
        try {
            const userId = req.user?.id;
            const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const watchedSeconds = Number(req.body?.watched_seconds ?? 0);
            const durationSeconds = Number(req.body?.duration_seconds ?? 0);
            if (!Number.isFinite(watchedSeconds) || watchedSeconds < 0 || !Number.isFinite(durationSeconds) || durationSeconds < 0) {
                res.status(400).json({ success: false, error: 'Thông số thời lượng xem video không hợp lệ' });
                return;
            }
            const result = await course_service_1.courseService.recordLessonWatchProgress(userId, userRole, courseId, lessonId, { watchedSeconds, durationSeconds });
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in recordLessonWatchProgress controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    async updateLessonProgress(req, res) {
        try {
            const userId = req.user?.id;
            const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
            const courseId = req.params.id;
            const lessonId = req.params.lessonId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const isCompleted = req.body && typeof req.body.is_completed === 'boolean' ? req.body.is_completed : true;
            const result = await course_service_1.courseService.updateLessonProgress(userId, userRole, courseId, lessonId, isCompleted);
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in updateLessonProgress controller:', error);
            const { status, message } = resolveCourseErrorStatus(error);
            res.status(status).json({ success: false, error: message });
        }
    },
    // Get list of courses with filtering (public view)
    async list(req, res) {
        try {
            const result = await course_service_1.courseService.listCourses(req.query);
            res.status(200).json({ success: true, data: result.data, total: result.total, page: result.page, limit: result.limit });
        }
        catch (error) {
            console.error('Error in listCourses controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Get list of courses for the current tutor
    async myCourses(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await course_service_1.courseService.listMyCourses(userId, req.query);
            res.status(200).json({ success: true, data: result.data, total: result.total, page: result.page, limit: result.limit });
        }
        catch (error) {
            console.error('Error in myCourses controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Get course detailed info
    async detail(req, res) {
        try {
            const courseId = req.params.id;
            const result = await course_service_1.courseService.getCourseDetail(courseId, {
                userId: typeof req.user?.id === 'string' ? req.user.id : undefined,
                role: typeof req.user?.role === 'string' ? req.user.role : undefined
            });
            if (!result) {
                res.status(404).json({ success: false, error: 'Không tìm thấy khóa học này' });
                return;
            }
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in getCourseDetail controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    }
};
