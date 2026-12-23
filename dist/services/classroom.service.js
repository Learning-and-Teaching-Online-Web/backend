"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.classroomService = exports.ClassroomAccessError = void 0;
const prisma_1 = require("../config/prisma");
const attendance_service_1 = require("./attendance.service");
class ClassroomAccessError extends Error {
    statusCode;
    constructor(message, statusCode = 403) {
        super(message);
        this.name = 'ClassroomAccessError';
        this.statusCode = statusCode;
    }
}
exports.ClassroomAccessError = ClassroomAccessError;
exports.classroomService = {
    /**
     * Kiểm tra quyền truy cập vào phòng học của học sinh hoặc gia sư
     * @param scheduleId ID của buổi học (CourseSchedule)
     * @param userId ID của người dùng (User)
     * @param userRole Vai trò người dùng ('student' | 'tutor' | 'admin')
     */
    async checkClassroomAccess(scheduleId, userId, userRole) {
        if (!scheduleId) {
            throw new ClassroomAccessError('Mã buổi học (scheduleId) là bắt buộc', 400);
        }
        if (!userId) {
            throw new ClassroomAccessError('Mã người dùng (userId) là bắt buộc', 401);
        }
        // 1. Tìm thông tin buổi học và khóa học liên quan
        const schedule = await prisma_1.prisma.courseSchedule.findUnique({
            where: { schedule_id: scheduleId },
            include: {
                course: {
                    select: {
                        course_id: true,
                        tutor_id: true,
                        title: true
                    }
                }
            }
        });
        if (!schedule) {
            throw new ClassroomAccessError('Không tìm thấy lịch học này', 404);
        }
        const roomId = `room_${schedule.schedule_id}`;
        // 2. Phân quyền theo vai trò Gia sư
        if (userRole === 'tutor') {
            const tutor = await prisma_1.prisma.tutorProfile.findUnique({
                where: { user_id: userId },
                select: { tutor_id: true }
            });
            if (!tutor) {
                throw new ClassroomAccessError('Hồ sơ gia sư không tồn tại', 403);
            }
            if (schedule.course.tutor_id !== tutor.tutor_id) {
                throw new ClassroomAccessError('Bạn không có quyền vào phòng học này (không phải gia sư của khóa học)', 403);
            }
            return {
                can_access: true,
                schedule_id: schedule.schedule_id,
                course_id: schedule.course_id,
                course_title: schedule.course.title,
                room_id: roomId,
                start_time: schedule.start_time,
                end_time: schedule.end_time,
                user_role: 'tutor',
                user_id: userId,
                session_status: schedule.status
            };
        }
        // 3. Phân quyền theo vai trò Học sinh
        if (userRole === 'student') {
            const student = await prisma_1.prisma.studentProfile.findUnique({
                where: { user_id: userId },
                select: { student_id: true }
            });
            if (!student) {
                throw new ClassroomAccessError('Học sinh chưa tạo hồ sơ học viên', 403);
            }
            // Kiểm tra đơn đăng ký hợp lệ: đã thanh toán (paid) và đã xác nhận (confirmed hoặc completed)
            const validBooking = await prisma_1.prisma.booking.findFirst({
                where: {
                    student_id: student.student_id,
                    course_id: schedule.course_id,
                    payment_status: 'paid',
                    status: { in: ['confirmed', 'completed'] }
                },
                select: { booking_id: true }
            });
            if (!validBooking) {
                throw new ClassroomAccessError('Học sinh chưa mua hoặc chưa thanh toán khóa học', 403);
            }
            return {
                can_access: true,
                schedule_id: schedule.schedule_id,
                course_id: schedule.course_id,
                course_title: schedule.course.title,
                room_id: roomId,
                start_time: schedule.start_time,
                end_time: schedule.end_time,
                user_role: 'student',
                user_id: userId,
                session_status: schedule.status
            };
        }
        // 4. Các role khác không được phép truy cập
        throw new ClassroomAccessError('Vai trò người dùng không có quyền truy cập vào phòng học', 403);
    },
    /**
     * Cập nhật trạng thái buổi học (ongoing | completed)
     * Chỉ gia sư sở hữu khóa học mới có quyền thực hiện.
     * Tuân theo quy tắc State Transition: upcoming -> ongoing -> completed
     * @param scheduleId ID của buổi học (CourseSchedule)
     * @param newStatus Trạng thái mới ('ongoing' | 'completed')
     * @param userId ID của người dùng thực hiện (User)
     * @param userRole Vai trò người dùng ('student' | 'tutor' | 'admin')
     */
    async updateSessionStatus(scheduleId, newStatus, userId, userRole) {
        if (!scheduleId) {
            throw new ClassroomAccessError('Mã buổi học (scheduleId) là bắt buộc', 400);
        }
        if (!userId) {
            throw new ClassroomAccessError('Mã người dùng (userId) là bắt buộc', 401);
        }
        // 1. Phân quyền: Chỉ gia sư mới có quyền đổi trạng thái
        if (userRole !== 'tutor') {
            throw new ClassroomAccessError('Chỉ gia sư mới có quyền thay đổi trạng thái buổi học', 403);
        }
        // 2. Validate giá trị trạng thái mới
        const validStatuses = ['ongoing', 'completed'];
        if (!validStatuses.includes(newStatus)) {
            throw new ClassroomAccessError('Trạng thái không hợp lệ. Chỉ chấp nhận: ongoing, completed', 400);
        }
        // 3. Tìm thông tin buổi học và khóa học liên quan
        const schedule = await prisma_1.prisma.courseSchedule.findUnique({
            where: { schedule_id: scheduleId },
            include: {
                course: {
                    select: {
                        course_id: true,
                        tutor_id: true,
                        title: true
                    }
                }
            }
        });
        if (!schedule) {
            throw new ClassroomAccessError('Không tìm thấy lịch học này', 404);
        }
        // 4. Xác minh gia sư sở hữu khóa học này
        const tutor = await prisma_1.prisma.tutorProfile.findUnique({
            where: { user_id: userId },
            select: { tutor_id: true }
        });
        if (!tutor) {
            throw new ClassroomAccessError('Hồ sơ gia sư không tồn tại', 403);
        }
        if (schedule.course.tutor_id !== tutor.tutor_id) {
            throw new ClassroomAccessError('Bạn không có quyền thay đổi trạng thái buổi học này (không phải gia sư của khóa học)', 403);
        }
        // 5. Kiểm tra State Transition hợp lệ
        // Quy tắc: upcoming -> ongoing -> completed
        const allowedTransitions = {
            upcoming: ['ongoing'],
            ongoing: ['completed'],
            completed: [],
            cancelled: []
        };
        const currentStatus = schedule.status;
        if (!allowedTransitions[currentStatus]?.includes(newStatus)) {
            throw new ClassroomAccessError(`Không thể chuyển trạng thái từ "${currentStatus}" sang "${newStatus}"`, 400);
        }
        // 6. Cập nhật trạng thái buổi học vào cơ sở dữ liệu
        const updated = await prisma_1.prisma.courseSchedule.update({
            where: { schedule_id: scheduleId },
            data: { status: newStatus }
        });
        // 7. Khi kết thúc buổi học (completed): đóng phiên mở & tự chốt vắng, đồng thời kích hoạt hoàn thành khóa học nếu đã xong đủ số buổi
        let courseCompleted = false;
        if (newStatus === 'completed') {
            await attendance_service_1.attendanceService.finalizeSessionAttendance(updated.schedule_id, updated.course_id);
            courseCompleted = await attendance_service_1.attendanceService.checkAndCompleteCourseBookings(updated.course_id);
        }
        return {
            schedule_id: updated.schedule_id,
            course_id: updated.course_id,
            previous_status: currentStatus,
            new_status: newStatus,
            course_completed: courseCompleted,
            updated_at: new Date()
        };
    }
};
