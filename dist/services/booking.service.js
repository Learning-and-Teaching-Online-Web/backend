"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingService = exports.COURSE_FULL_MESSAGE = void 0;
exports.computeEnrolledCourseProgress = computeEnrolledCourseProgress;
exports.isCourseFull = isCourseFull;
exports.isCourseFullLocked = isCourseFullLocked;
const booking_repository_1 = require("../repositories/booking.repository");
const course_repository_1 = require("../repositories/course.repository");
const user_repository_1 = require("../repositories/user.repository");
const prisma_1 = require("../config/prisma");
const systemConfig_service_1 = require("./systemConfig.service");
const transactionLabel_util_1 = require("../utils/transactionLabel.util");
function computeEnrolledCourseProgress(b, completedLessonIds) {
    const schedules = Array.isArray(b.course?.schedules) ? b.course.schedules : [];
    const lessons = Array.isArray(b.course?.lessons) ? b.course.lessons : [];
    const isActiveBooking = b.status === 'confirmed' || b.status === 'completed';
    const courseType = b.course?.type || 'online';
    if (courseType === 'video' || courseType === 'offline') {
        const totalSessions = lessons.length;
        const completedSessions = lessons.filter((l) => completedLessonIds.has(l.lesson_id)).length;
        const progress = totalSessions > 0
            ? Math.round((completedSessions / totalSessions) * 10000) / 100
            : 0;
        return {
            completed_sessions: completedSessions,
            total_sessions: totalSessions,
            progress
        };
    }
    const totalSessions = schedules.length || Number(b.course?.total_sessions) || 0;
    let completedSessions = 0;
    let progress = 0;
    if (courseType === 'online' && schedules.length > 0) {
        completedSessions = isActiveBooking
            ? schedules.filter((s) => s.status === 'completed').length
            : 0;
        progress = totalSessions > 0
            ? Math.round((completedSessions / totalSessions) * 10000) / 100
            : 0;
    }
    else if (b.status === 'completed') {
        completedSessions = totalSessions;
        progress = totalSessions > 0 ? 100 : 0;
    }
    return {
        completed_sessions: completedSessions,
        total_sessions: totalSessions,
        progress
    };
}
/** Lỗi khi khóa học (không phải khóa video) đã đủ sĩ số max_students. */
exports.COURSE_FULL_MESSAGE = 'Khóa học này đã đủ số lượng học viên tối đa, không thể đăng ký thêm.';
async function isCourseFull(course, client = prisma_1.prisma) {
    if (!course || course.type === 'video')
        return false;
    const maxStudents = Number(course.max_students);
    if (!Number.isFinite(maxStudents) || maxStudents <= 0)
        return false;
    const paidSeats = await client.booking.count({
        where: {
            course_id: course.course_id,
            payment_status: 'paid',
            status: { notIn: ['cancelled', 'refunded'] }
        }
    });
    return paidSeats >= maxStudents;
}
/**
 * Dùng TRONG transaction thanh toán: khóa dòng khóa học (SELECT ... FOR UPDATE) rồi mới đếm chỗ,
 * để các lượt thanh toán cùng một khóa chạy lần lượt và không cùng thấy "còn chỗ".
 */
async function isCourseFullLocked(tx, course) {
    if (!course || course.type === 'video')
        return false;
    const maxStudents = Number(course.max_students);
    if (!Number.isFinite(maxStudents) || maxStudents <= 0)
        return false;
    await tx.$queryRaw `SELECT course_id FROM courses WHERE course_id = ${course.course_id}::uuid FOR UPDATE`;
    return isCourseFull(course, tx);
}
exports.bookingService = {
    // Create a new booking (Supports Online & Offline courses)
    async createBooking(userId, courseId, scheduleId, notes) {
        // 0. Check user role permissions
        const user = await user_repository_1.userRepository.findById(userId);
        if (user.role === 'admin') {
            throw new Error('Tài khoản Quản trị viên (Admin) không thể đăng ký khóa học');
        }
        if (user.role === 'tutor') {
            throw new Error('Tài khoản Gia sư không thể đăng ký khóa học. Vui lòng sử dụng tài khoản Học viên');
        }
        // 1. Get or create student profile
        let student = await booking_repository_1.bookingRepository.findStudentProfileByUserId(userId);
        if (!student) {
            student = await booking_repository_1.bookingRepository.createStudentProfile(userId);
        }
        // 2. Find course details
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new Error('Không tìm thấy khóa học này');
        }
        if (course.status !== 'published') {
            throw new Error('Khóa học này hiện chưa mở bán công khai để đăng ký');
        }
        if (course.tutor?.user?.status && course.tutor.user.status !== 'active') {
            throw new Error('Tài khoản gia sư của khóa học này hiện đang bị khóa, tạm thời không thể đăng ký.');
        }
        if (course.type === 'video') {
            const approvedCount = Array.isArray(course.lessons)
                ? course.lessons.filter((l) => (l.approval_status ?? 'approved') === 'approved').length
                : 0;
            if (approvedCount === 0) {
                throw new Error('Khóa học Video này chưa có bài giảng nào được Admin phê duyệt để mở bán');
            }
        }
        let finalScheduleId = scheduleId || null;
        // 3. Resolve and validate schedule if passed
        if (finalScheduleId) {
            const schedules = course.schedules || [];
            const schedule = schedules.find((s) => s.schedule_id === finalScheduleId);
            // Lịch học phải thuộc đúng khóa học đang đăng ký
            if (!schedule) {
                throw new Error('Lịch học không thuộc khóa học này');
            }
            if (schedule.booked_count >= schedule.max_slot || schedule.status === 'completed') {
                throw new Error('Lịch học này đã đủ số lượng học viên hoặc đã kết thúc');
            }
        }
        if (await isCourseFull(course)) {
            throw new Error(exports.COURSE_FULL_MESSAGE);
        }
        // 4. Check if already enrolled in course
        const existingBooking = await booking_repository_1.bookingRepository.findByStudentIdAndCourse(student.student_id, courseId);
        if (existingBooking) {
            throw new Error('Bạn đã đăng ký khóa học này rồi');
        }
        // 5. Build payload
        const bookingPayload = {
            student_id: student.student_id,
            course_id: courseId,
            status: 'pending', // MVP: Tutor must manually approve
            payment_status: 'unpaid', // MVP: Payment pending
            total_amount: Number(course.price),
            currency: 'VND',
            notes: notes || ''
        };
        // 6. Insert booking
        let booking;
        try {
            booking = await booking_repository_1.bookingRepository.insert(bookingPayload);
        }
        catch (insertError) {
            console.error("Failed to insert booking:", insertError);
            throw new Error(`Lỗi khi tạo đăng ký: ${insertError.message || insertError}`);
        }
        // Lưu ý: không đổi trạng thái lịch học ở bước đăng ký. Trạng thái 'completed' của lịch học
        // nghĩa là buổi học đã kết thúc (dùng cho tiến độ/đánh giá), không phải "đã có người đặt".
        return booking;
    },
    // Auto-generate ClassSessions for Online Course when Tutor approves booking
    async generateClassSessionsForBooking(bookingId) {
        const booking = await prisma_1.prisma.booking.findUnique({
            where: { booking_id: bookingId },
            include: {
                course: {
                    include: { schedules: { orderBy: { start_time: 'asc' } } }
                }
            }
        });
        if (!booking || !booking.course)
            return;
        const course = booking.course;
        if (course.type === 'online' && course.start_date) {
            const schedules = course.schedules || [];
            const classSessions = [];
            const startDate = new Date(course.start_date);
            const endTimes = schedules.map((s) => new Date(s.end_time).getTime());
            const endDate = endTimes.length > 0 ? new Date(Math.max(...endTimes)) : new Date(startDate);
            let curr = new Date(startDate);
            let sessionCount = 0;
            const totalSessions = course.total_sessions || 999;
            while (curr <= endDate && sessionCount < totalSessions) {
                const dayOfWeek = curr.getDay();
                const matchingSchedules = schedules.filter((s) => s.day_of_week === dayOfWeek && s.is_recurring);
                for (const sched of matchingSchedules) {
                    if (sessionCount >= totalSessions)
                        break;
                    const schedStart = new Date(sched.start_time);
                    const schedEnd = new Date(sched.end_time);
                    const actualStart = new Date(curr);
                    actualStart.setHours(schedStart.getHours(), schedStart.getMinutes(), 0, 0);
                    const actualEnd = new Date(curr);
                    actualEnd.setHours(schedEnd.getHours(), schedEnd.getMinutes(), 0, 0);
                    classSessions.push({
                        booking_id: booking.booking_id,
                        room_id: `room_${booking.booking_id}_${sessionCount + 1}`,
                        title: `Buổi ${sessionCount + 1}`,
                        scheduled_start: actualStart,
                        scheduled_end: actualEnd,
                        status: 'scheduled'
                    });
                    sessionCount++;
                }
                curr.setDate(curr.getDate() + 1);
            }
            if (classSessions.length > 0) {
                try {
                    await booking_repository_1.bookingRepository.insertClassSessions(classSessions);
                }
                catch (sessionError) {
                    console.error("Failed to generate class sessions:", sessionError);
                }
            }
        }
    },
    // Get bookings for currently logged-in student with real course progress
    async getMyBookings(userId) {
        const student = await booking_repository_1.bookingRepository.findStudentProfileByUserId(userId);
        if (!student) {
            return [];
        }
        const [bookings, completedLessonIds] = await Promise.all([
            booking_repository_1.bookingRepository.findByStudentId(student.student_id),
            booking_repository_1.bookingRepository.findCompletedLessonIdsByStudentId(student.student_id)
        ]);
        const completedSet = new Set(completedLessonIds);
        return bookings.map((b) => ({
            ...b,
            ...computeEnrolledCourseProgress(b, completedSet)
        }));
    },
    // Get student wallet balance and transaction logs
    async getStudentWallet(userId) {
        // 1. Get or create wallet
        let wallet = await prisma_1.prisma.wallet.findUnique({
            where: { user_id: userId }
        });
        if (!wallet) {
            wallet = await prisma_1.prisma.wallet.create({
                data: { user_id: userId, balance: 0, currency: 'VND' }
            });
        }
        // 2. Fetch student transactions
        const transactions = await prisma_1.prisma.transaction.findMany({
            where: { user_id: userId },
            include: {
                offline_class_payment: {
                    select: { type: true }
                }
            },
            orderBy: { created_at: 'desc' }
        });
        const formattedTransactions = transactions.map((tx) => {
            const label = (0, transactionLabel_util_1.resolveTransactionLabel)({
                category: tx.category,
                direction: tx.direction,
                description: tx.description,
                status: tx.status,
                payment_method: tx.payment_method,
                booking_id: tx.booking_id,
                userRole: 'student',
                offlinePaymentType: tx.offline_class_payment?.type,
                zalopayCallbackData: tx.zalopay_callback_data
            });
            return {
                transaction_id: tx.transaction_id,
                type: label.direction === 'debit' ? 'expense' : 'deposit',
                category: label.category,
                direction: label.direction,
                amount: Number(tx.amount),
                payment_method: tx.payment_method || 'wallet',
                zalopay_order_id: tx.zalopay_order_id || null,
                zalopay_trans_id: tx.zalopay_trans_id || null,
                status: (tx.status === 'success' || tx.status === 'refunded') ? tx.status : tx.status === 'pending' ? 'pending' : 'failed',
                description: tx.description || 'Nạp tiền vào tài khoản',
                paid_at: tx.paid_at || null,
                created_at: tx.created_at
            };
        });
        return {
            balance: Number(wallet.balance),
            transactions: formattedTransactions
        };
    },
    // Mock deposit for student wallet
    async depositStudentWallet(userId, amount) {
        // 1. Upsert wallet
        const wallet = await prisma_1.prisma.wallet.upsert({
            where: { user_id: userId },
            create: { user_id: userId, balance: amount, currency: 'VND' },
            update: { balance: { increment: amount }, updated_at: new Date() }
        });
        // 2. Create transaction record
        await prisma_1.prisma.transaction.create({
            data: {
                user_id: userId,
                amount: amount,
                payment_method: 'wallet',
                category: 'wallet_deposit',
                direction: 'credit',
                description: 'Nạp tiền vào ví học viên',
                status: 'success',
                paid_at: new Date()
            }
        });
        return {
            balance: Number(wallet.balance),
            amount_deposited: amount
        };
    },
    // Pay booking using wallet
    async payBooking(userId, bookingId) {
        // 1. Fetch booking with course details
        const booking = await prisma_1.prisma.booking.findUnique({
            where: { booking_id: bookingId },
            include: {
                course: {
                    include: {
                        tutor: {
                            include: {
                                user: true
                            }
                        }
                    }
                }
            }
        });
        if (!booking) {
            throw new Error('Không tìm thấy thông tin đăng ký khóa học');
        }
        // 2. Fetch student profile and authorize
        const student = await booking_repository_1.bookingRepository.findStudentProfileByUserId(userId);
        if (!student || booking.student_id !== student.student_id) {
            throw new Error('Bạn không có quyền thanh toán cho hóa đơn đăng ký này');
        }
        if (booking.payment_status === 'paid') {
            throw new Error('Đơn đăng ký này đã được thanh toán thành công.');
        }
        if (booking.status === 'cancelled') {
            throw new Error('Đơn đăng ký đã bị hủy, không thể tiến hành thanh toán.');
        }
        if (booking.status === 'refunded' || booking.payment_status === 'refunded') {
            throw new Error('Đơn đăng ký này đã được hoàn tiền, không thể thanh toán lại.');
        }
        if (booking.course?.tutor?.user?.status && booking.course.tutor.user.status !== 'active') {
            throw new Error('Tài khoản gia sư của khóa học này hiện đang bị khóa, tạm thời không thể thanh toán.');
        }
        if (booking.course.type === 'video') {
            const approvedLessonsCount = await prisma_1.prisma.courseLesson.count({
                where: {
                    course_id: booking.course_id,
                    approval_status: 'approved'
                }
            });
            if (booking.course.status !== 'published' || approvedLessonsCount === 0) {
                throw new Error('Khóa học Video hiện chưa mở bán hoặc chưa có bài giảng được Admin phê duyệt.');
            }
        }
        const totalAmount = Number(booking.total_amount);
        if (await isCourseFull({ course_id: booking.course_id, type: booking.course.type, max_students: booking.course.max_students })) {
            throw new Error(exports.COURSE_FULL_MESSAGE);
        }
        // 3. Check wallet balance
        const wallet = await prisma_1.prisma.wallet.findUnique({
            where: { user_id: userId }
        });
        if (!wallet || Number(wallet.balance) < totalAmount) {
            throw new Error('Số dư ví học viên không đủ. Vui lòng nạp thêm tiền.');
        }
        // 4. Calculate fees (from dynamic policy config)
        const policy = await (0, systemConfig_service_1.getPolicySettings)();
        const platformFee = (0, systemConfig_service_1.computePercentAmount)(totalAmount, policy.platformFeePercent);
        const tutorShare = totalAmount - platformFee;
        // 5. Execute transaction
        const updatedBooking = await prisma_1.prisma.$transaction(async (tx) => {
            // Kiểm tra lại sĩ số sau khi khóa dòng khóa học (chống 2 lượt thanh toán cùng lúc vượt sĩ số)
            if (await isCourseFullLocked(tx, { course_id: booking.course_id, type: booking.course.type, max_students: booking.course.max_students })) {
                throw new Error(exports.COURSE_FULL_MESSAGE);
            }
            // Khóa đơn: chỉ một yêu cầu thanh toán được chuyển đơn sang 'paid' (chống thanh toán 2 lần đồng thời)
            const bookingClaim = await tx.booking.updateMany({
                where: {
                    booking_id: bookingId,
                    payment_status: { not: 'paid' },
                    status: { notIn: ['cancelled', 'refunded'] }
                },
                data: { payment_status: 'paid', updated_at: new Date() }
            });
            if (bookingClaim.count === 0) {
                throw new Error('Đơn đăng ký này đã được thanh toán thành công.');
            }
            // Trừ ví có điều kiện số dư đủ ngay trong transaction (chống trừ 2 lần / ví âm)
            const debit = await tx.wallet.updateMany({
                where: { user_id: userId, balance: { gte: totalAmount } },
                data: { balance: { decrement: totalAmount }, updated_at: new Date() }
            });
            if (debit.count === 0) {
                throw new Error('Số dư ví học viên không đủ. Vui lòng nạp thêm tiền.');
            }
            // Credit tutor wallet
            const tutorUserId = booking.course.tutor.user_id;
            await tx.wallet.upsert({
                where: { user_id: tutorUserId },
                create: { user_id: tutorUserId, balance: tutorShare, currency: 'VND' },
                update: { balance: { increment: tutorShare }, updated_at: new Date() }
            });
            // Create student transaction log
            await tx.transaction.create({
                data: {
                    user_id: userId,
                    booking_id: bookingId,
                    amount: totalAmount,
                    payment_method: 'wallet',
                    category: 'course_payment',
                    direction: 'debit',
                    description: `Thanh toán học phí khóa học: ${booking.course.title}`,
                    status: 'success',
                    paid_at: new Date()
                }
            });
            // Create tutor transaction log
            await tx.transaction.create({
                data: {
                    user_id: tutorUserId,
                    booking_id: bookingId,
                    amount: tutorShare,
                    payment_method: 'wallet',
                    category: 'course_earning',
                    direction: 'credit',
                    description: `Nhận học phí khóa học: ${booking.course.title} (đã khấu trừ ${policy.platformFeePercent}% phí nền tảng)`,
                    status: 'success',
                    paid_at: new Date()
                }
            });
            // Update booking status to paid & confirmed
            return await tx.booking.update({
                where: { booking_id: bookingId },
                data: {
                    payment_status: 'paid',
                    status: 'confirmed',
                    platform_fee: platformFee,
                    updated_at: new Date()
                }
            });
        });
        // 6. Generate class sessions if it is an online class
        if (booking.course.type === 'online') {
            try {
                await this.generateClassSessionsForBooking(bookingId);
            }
            catch (sessionErr) {
                console.error('Error generating class sessions after payment:', sessionErr);
            }
        }
        return updatedBooking;
    }
};
