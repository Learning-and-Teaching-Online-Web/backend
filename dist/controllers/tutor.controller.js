"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.tutorController = void 0;
const env_1 = require("../config/env");
const tutor_repository_1 = require("../repositories/tutor.repository");
const prisma_1 = require("../config/prisma");
const tutor_service_1 = require("../services/tutor.service");
exports.tutorController = {
    // GET /tutors - Lấy tất cả gia sư
    async getAll(req, res) {
        try {
            const tutors = await tutor_repository_1.tutorRepository.findAll();
            if (tutors && tutors.length > 0) {
                // Lấy tất cả khóa học của hệ thống
                const courses = await prisma_1.prisma.course.findMany({
                    select: { course_id: true, tutor_id: true }
                });
                // Lấy tất cả đăng ký học hợp lệ (không bị hủy)
                const bookings = await prisma_1.prisma.booking.findMany({
                    where: { status: { not: 'cancelled' } },
                    select: { course_id: true, student_id: true }
                });
                const courseMap = courses || [];
                const bookingMap = bookings || [];
                tutors.forEach((tutor) => {
                    // Đếm số khóa học của gia sư này
                    const tutorCourses = courseMap.filter((c) => c.tutor_id === tutor.tutor_id);
                    tutor.total_courses = tutorCourses.length;
                    // Danh sách các course_id của gia sư này
                    const tutorCourseIds = new Set(tutorCourses.map((c) => c.course_id));
                    // Đọc danh sách học viên đăng ký các khóa học này
                    const tutorBookings = bookingMap.filter((b) => tutorCourseIds.has(b.course_id));
                    // Số học viên độc nhất (unique student_id)
                    tutor.total_students = new Set(tutorBookings.map((b) => b.student_id)).size;
                });
            }
            res.json({ success: true, data: tutors });
        }
        catch (error) {
            console.error('Error fetching tutors:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    // GET /tutors/:tutorId - Lấy chi tiết một gia sư
    async getById(req, res) {
        try {
            const tutorId = req.params.tutorId;
            const tutor = await tutor_repository_1.tutorRepository.findById(tutorId);
            if (!tutor) {
                return res.status(404).json({ success: false, error: 'Tutor not found' });
            }
            // Đếm khóa học của gia sư này
            const courses = await prisma_1.prisma.course.findMany({
                where: { tutor_id: tutorId },
                select: { course_id: true }
            });
            const tutorCourses = courses || [];
            tutor.total_courses = tutorCourses.length;
            if (tutorCourses.length > 0) {
                const courseIds = tutorCourses.map((c) => c.course_id);
                const bookings = await prisma_1.prisma.booking.findMany({
                    where: {
                        course_id: { in: courseIds },
                        status: { not: 'cancelled' }
                    },
                    select: { student_id: true }
                });
                tutor.total_students = new Set((bookings || []).map((b) => b.student_id)).size;
            }
            else {
                tutor.total_students = 0;
            }
            res.json({ success: true, data: tutor });
        }
        catch (error) {
            console.error('Error fetching tutor:', error);
            res.status(500).json({ success: false, error: error.message || 'Internal server error' });
        }
    },
    // Get tutor dashboard stats
    async getStats(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const data = await tutor_service_1.tutorService.getStats(userId);
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            console.error('Error in getStats controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Get tutor bookings
    async getBookings(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const data = await tutor_service_1.tutorService.getBookings(userId);
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            console.error('Error in getBookings controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Update a booking request status (confirm or cancel)
    async updateBookingStatus(req, res) {
        try {
            const userId = req.user?.id;
            const bookingId = req.params.id;
            const { status } = req.body; // 'confirmed' | 'cancelled'
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            if (!['confirmed', 'cancelled'].includes(status)) {
                res.status(400).json({ success: false, error: 'Trạng thái cập nhật không hợp lệ' });
                return;
            }
            const data = await tutor_service_1.tutorService.updateBookingStatus(userId, bookingId, status);
            res.status(200).json({ success: true, message: 'Cập nhật trạng thái đặt buổi học thành công', data });
        }
        catch (error) {
            console.error('Error in updateBookingStatus controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Get tutor reviews
    async getReviews(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const data = await tutor_service_1.tutorService.getReviews(userId);
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            console.error('Error in getReviews controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Get tutor wallet and transaction logs
    async getWallet(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const data = await tutor_service_1.tutorService.getWallet(userId);
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            console.error('Error in getWallet controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Submit withdrawal / payout request
    async withdrawFunds(req, res) {
        try {
            const userId = req.user?.id;
            const { amount, bankName, bankAccount } = req.body;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            if (!amount || amount <= 0) {
                res.status(400).json({ success: false, error: 'Số tiền rút phải lớn hơn 0' });
                return;
            }
            const data = await tutor_service_1.tutorService.withdrawFunds(userId, Number(amount), bankName, bankAccount);
            res.status(201).json({ success: true, message: 'Gửi yêu cầu rút tiền thành công', data });
        }
        catch (error) {
            console.error('Error in withdrawFunds controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Nạp tiền thủ công vào ví (Mock deposit — dùng cho dev/demo)
    async depositToWallet(req, res) {
        try {
            if (!env_1.env.enableMockDeposit) {
                res.status(403).json({
                    success: false,
                    error: 'Tính năng nạp trực tiếp đang bị tắt. Vui lòng nạp tiền qua cổng ZaloPay.',
                });
                return;
            }
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const { amount } = req.body;
            const numericAmount = Number(amount);
            if (!amount || isNaN(numericAmount) || numericAmount <= 0) {
                res.status(400).json({ success: false, error: 'Số tiền nạp phải lớn hơn 0' });
                return;
            }
            if (numericAmount > 100_000_000) {
                res.status(400).json({ success: false, error: 'Số tiền nạp tối đa là 100,000,000 VNĐ mỗi lần' });
                return;
            }
            // Upsert wallet
            const wallet = await prisma_1.prisma.wallet.upsert({
                where: { user_id: userId },
                create: { user_id: userId, balance: numericAmount, currency: 'VND' },
                update: { balance: { increment: numericAmount }, updated_at: new Date() },
            });
            // Tạo transaction record để theo dõi
            await prisma_1.prisma.transaction.create({
                data: {
                    user_id: userId,
                    amount: numericAmount,
                    payment_method: 'wallet',
                    category: 'wallet_deposit',
                    direction: 'credit',
                    description: `Nạp tiền vào ví gia sư`,
                    status: 'success',
                    paid_at: new Date(),
                },
            });
            res.status(200).json({
                success: true,
                message: `Nạp ${numericAmount.toLocaleString('vi-VN')} VNĐ vào ví thành công!`,
                data: {
                    new_balance: Number(wallet.balance),
                    amount_deposited: numericAmount,
                },
            });
        }
        catch (error) {
            console.error('Error in depositToWallet controller:', error);
            res.status(500).json({ success: false, error: error.message || 'Lỗi khi nạp tiền vào ví' });
        }
    },
    // Get logged-in tutor profile + certificates
    async getMyProfile(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const data = await tutor_service_1.tutorService.getMyProfile(userId);
            res.status(200).json({ success: true, data });
        }
        catch (error) {
            console.error('Error in getMyProfile controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    },
    // Update tutor profile
    async updateMyProfile(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const data = await tutor_service_1.tutorService.updateMyProfile(userId, req.body);
            res.status(200).json({ success: true, message: 'Cập nhật hồ sơ thành công', data });
        }
        catch (error) {
            console.error('Error in updateMyProfile controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Add new certificate
    async addCertificate(req, res) {
        try {
            const userId = req.user?.id;
            const { title, file_url, file_base64 } = req.body;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            if (!title || (!file_url && !file_base64)) {
                res.status(400).json({ success: false, error: 'Vui lòng nhập Tên chứng chỉ và chọn tệp minh chứng' });
                return;
            }
            const data = await tutor_service_1.tutorService.addCertificate(userId, req.body);
            res.status(201).json({ success: true, message: 'Gửi chứng chỉ mới thành công', data });
        }
        catch (error) {
            console.error('Error in addCertificate controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Delete certificate
    async deleteCertificate(req, res) {
        try {
            const userId = req.user?.id;
            const certId = req.params.certId;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            await tutor_service_1.tutorService.deleteCertificate(userId, certId);
            res.status(200).json({ success: true, message: 'Xóa chứng chỉ thành công' });
        }
        catch (error) {
            console.error('Error in deleteCertificate controller:', error);
            res.status(400).json({ success: false, error: error.message || error });
        }
    },
    // Get ClassSessions for the current tutor
    async getClassSessions(req, res) {
        try {
            const userId = req.user?.id;
            if (!userId) {
                res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
                return;
            }
            const result = await tutor_service_1.tutorService.getClassSessions(userId);
            res.status(200).json({ success: true, data: result });
        }
        catch (error) {
            console.error('Error in getClassSessions controller:', error);
            res.status(500).json({ success: false, error: error.message || error });
        }
    }
};
