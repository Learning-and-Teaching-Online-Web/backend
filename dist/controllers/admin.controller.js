"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminController = void 0;
const admin_service_1 = require("../services/admin.service");
const tutorRefund_service_1 = require("../services/tutorRefund.service");
exports.adminController = {
    // 1. Dashboard Statistics
    async getDashboardStats(req, res) {
        try {
            const rawYear = req.query.year;
            const rawMonth = req.query.month;
            const parsedYear = typeof rawYear === 'string' && rawYear.trim() !== '' ? Number(rawYear) : undefined;
            let parsedMonth = undefined;
            if (typeof rawMonth === 'string' && rawMonth.trim() !== '') {
                if (rawMonth.trim().toLowerCase() === 'all' || rawMonth.trim() === '0') {
                    parsedMonth = null;
                }
                else {
                    parsedMonth = Number(rawMonth);
                }
            }
            const stats = await admin_service_1.adminService.getDashboardStats({
                year: parsedYear,
                month: parsedMonth,
            });
            res.status(200).json({ success: true, data: stats });
        }
        catch (error) {
            console.error('Error in getDashboardStats:', error);
            const message = error instanceof Error ? error.message : 'Internal server error';
            res.status(500).json({ success: false, error: message });
        }
    },
    // 2. User Management
    async getUsers(req, res) {
        try {
            const result = await admin_service_1.adminService.getUsers(req.query);
            res.status(200).json({ success: true, ...result });
        }
        catch (error) {
            console.error('Error in getUsers:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async updateUserStatus(req, res) {
        try {
            const userId = req.params.userId;
            const { status } = req.body;
            if (!status) {
                res.status(400).json({ success: false, error: 'Thiếu thông tin trạng thái' });
                return;
            }
            const user = await admin_service_1.adminService.updateUserStatus(userId, status);
            res.status(200).json({ success: true, message: 'Cập nhật trạng thái người dùng thành công', data: user });
        }
        catch (error) {
            console.error('Error in updateUserStatus:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    async updateUserRole(req, res) {
        try {
            const userId = req.params.userId;
            const { role } = req.body;
            if (!role) {
                res.status(400).json({ success: false, error: 'Thiếu thông tin vai trò' });
                return;
            }
            const user = await admin_service_1.adminService.updateUserRole(userId, role);
            res.status(200).json({ success: true, message: 'Cập nhật vai trò người dùng thành công', data: user });
        }
        catch (error) {
            console.error('Error in updateUserRole:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    // 3. Tutor & Certificate Verification
    async getTutors(req, res) {
        try {
            const result = await admin_service_1.adminService.getTutors(req.query);
            res.status(200).json({ success: true, ...result });
        }
        catch (error) {
            console.error('Error in getTutors:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async updateTutorVerification(req, res) {
        try {
            const tutorId = req.params.tutorId;
            const { status, adminNote } = req.body;
            if (!status) {
                res.status(400).json({ success: false, error: 'Thiếu trạng thái phê duyệt' });
                return;
            }
            const profile = await admin_service_1.adminService.updateTutorVerification(tutorId, status, adminNote);
            res.status(200).json({ success: true, message: 'Cập nhật hồ sơ gia sư thành công', data: profile });
        }
        catch (error) {
            console.error('Error in updateTutorVerification:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    async getTutorCertificates(req, res) {
        try {
            const tutorId = req.params.tutorId;
            const certificates = await admin_service_1.adminService.getTutorCertificates(tutorId);
            res.status(200).json({ success: true, data: certificates });
        }
        catch (error) {
            console.error('Error in getTutorCertificates:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async updateCertificateStatus(req, res) {
        try {
            const certId = req.params.certId;
            const { status, adminNote } = req.body;
            const adminId = req.user?.id;
            if (!status) {
                res.status(400).json({ success: false, error: 'Thiếu trạng thái duyệt chứng chỉ' });
                return;
            }
            if (status === 'rejected' && !adminNote?.trim()) {
                res.status(400).json({ success: false, error: 'Vui lòng nhập lý do từ chối chứng chỉ.' });
                return;
            }
            const certificate = await admin_service_1.adminService.updateCertificateStatus(certId, status, adminNote, adminId);
            res.status(200).json({ success: true, message: 'Duyệt chứng chỉ gia sư thành công', data: certificate });
        }
        catch (error) {
            console.error('Error in updateCertificateStatus:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    // 4. Course Moderation
    async getCourses(req, res) {
        try {
            const result = await admin_service_1.adminService.getCourses(req.query);
            res.status(200).json({ success: true, ...result });
        }
        catch (error) {
            console.error('Error in getCourses:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async updateCourseStatus(req, res) {
        try {
            const courseId = req.params.courseId;
            const { status } = req.body;
            if (!status) {
                res.status(400).json({ success: false, error: 'Thiếu trạng thái khóa học' });
                return;
            }
            const course = await admin_service_1.adminService.updateCourseStatus(courseId, status);
            res.status(200).json({ success: true, message: 'Cập nhật trạng thái khóa học thành công', data: course });
        }
        catch (error) {
            console.error('Error in updateCourseStatus:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    async getVideoLessons(req, res) {
        try {
            const result = await admin_service_1.adminService.getVideoLessons(req.query);
            res.status(200).json({ success: true, ...result });
        }
        catch (error) {
            console.error('Error in getVideoLessons:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async reviewLesson(req, res) {
        try {
            const lessonId = req.params.lessonId;
            const { status, rejection_reason } = req.body || {};
            const adminId = req.user?.id;
            if (!status) {
                res.status(400).json({ success: false, error: 'Thiếu trạng thái kiểm duyệt bài giảng' });
                return;
            }
            const result = await admin_service_1.adminService.reviewLesson(lessonId, status, rejection_reason, adminId);
            res.status(200).json({
                success: true,
                message: status === 'approved'
                    ? 'Đã duyệt bài giảng video thành công!'
                    : 'Đã từ chối bài giảng video và gửi lý do cho gia sư.',
                data: result.lesson,
                course_reverted_to_draft: result.course_reverted_to_draft
            });
        }
        catch (error) {
            console.error('Error in reviewLesson:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    // 5. Payment history & Payouts management
    async getTransactions(req, res) {
        try {
            const result = await admin_service_1.adminService.getTransactions(req.query);
            res.status(200).json({ success: true, ...result });
        }
        catch (error) {
            console.error('Error in getTransactions:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async getPayouts(req, res) {
        try {
            const result = await admin_service_1.adminService.getPayouts(req.query);
            res.status(200).json({ success: true, ...result });
        }
        catch (error) {
            console.error('Error in getPayouts:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    async getTutorAffectedBookings(req, res) {
        try {
            const data = await (0, tutorRefund_service_1.getAffectedBookings)(req.params.tutorId);
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            console.error('Error in getTutorAffectedBookings:', error);
            const message = error instanceof Error ? error.message : 'Yêu cầu không hợp lệ';
            res.status(400).json({ success: false, error: message });
        }
    },
    async refundBooking(req, res) {
        try {
            const { amount, clawbackFromTutor, note } = req.body ?? {};
            if (amount === undefined || amount === null || amount === '') {
                res.status(400).json({ success: false, error: 'Thiếu số tiền hoàn' });
                return;
            }
            const result = await (0, tutorRefund_service_1.refundBooking)({
                bookingId: req.params.bookingId,
                amount: Number(amount),
                clawbackFromTutor: clawbackFromTutor !== false,
                note: typeof note === 'string' ? note : undefined,
                adminId: req.user?.id
            });
            res.status(200).json({ success: true, message: 'Hoàn tiền thành công', data: result });
        }
        catch (error) {
            console.error('Error in refundBooking:', error);
            const message = error instanceof Error ? error.message : 'Yêu cầu không hợp lệ';
            res.status(400).json({ success: false, error: message });
        }
    },
    async updatePayoutStatus(req, res) {
        try {
            const payoutId = req.params.payoutId;
            const { status } = req.body;
            const adminId = req.user?.id;
            if (!status) {
                res.status(400).json({ success: false, error: 'Thiếu trạng thái rút tiền' });
                return;
            }
            const payout = await admin_service_1.adminService.updatePayoutStatus(payoutId, status, adminId);
            res.status(200).json({ success: true, message: 'Xử lý yêu cầu rút tiền thành công', data: payout });
        }
        catch (error) {
            console.error('Error in updatePayoutStatus:', error);
            res.status(400).json({ success: false, error: error.message || 'Yêu cầu không hợp lệ' });
        }
    },
    // 6. System Policy Configs management
    async getPolicies(_req, res) {
        try {
            const data = await admin_service_1.adminService.getPolicies();
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            const message = error instanceof Error ? error.message : 'Internal server error';
            console.error('Error in getPolicies:', error);
            res.status(500).json({ success: false, error: message });
        }
    },
    async updatePolicies(req, res) {
        try {
            const data = await admin_service_1.adminService.updatePolicies(req.body);
            res.status(200).json({
                success: true,
                message: 'Cập nhật chính sách hệ thống thành công',
                data,
            });
        }
        catch (error) {
            if (error instanceof admin_service_1.PolicyValidationError) {
                res.status(400).json({
                    success: false,
                    error: error.message,
                    details: error.details,
                });
                return;
            }
            const message = error instanceof Error ? error.message : 'Không thể cập nhật chính sách hệ thống';
            console.error('Error in updatePolicies:', error);
            res.status(500).json({ success: false, error: message });
        }
    },
};
