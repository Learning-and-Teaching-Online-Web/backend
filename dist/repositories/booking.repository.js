"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.bookingRepository = void 0;
const prisma_1 = require("../config/prisma");
const studentCode_util_1 = require("../utils/studentCode.util");
exports.bookingRepository = {
    // Find student profile by user_id
    async findStudentProfileByUserId(userId) {
        const data = await prisma_1.prisma.studentProfile.findUnique({
            where: { user_id: userId }
        });
        return data;
    },
    // Create student profile for user
    async createStudentProfile(userId) {
        return await (0, studentCode_util_1.withUniqueStudentCodeRetry)((studentCode) => prisma_1.prisma.studentProfile.create({
            data: { user_id: userId, student_code: studentCode }
        }));
    },
    // Insert new booking
    async insert(bookingData) {
        const data = await prisma_1.prisma.booking.create({
            data: bookingData
        });
        return data;
    },
    // Find bookings by studentId, joining courses and tutor profile/user info
    async findByStudentId(studentId) {
        const bookings = await prisma_1.prisma.booking.findMany({
            where: { student_id: studentId },
            include: {
                course: {
                    include: {
                        subject_relation: {
                            select: {
                                name: true
                            }
                        },
                        lessons: {
                            where: { approval_status: 'approved' },
                            select: {
                                lesson_id: true
                            },
                            orderBy: { order_index: 'asc' }
                        },
                        schedules: {
                            orderBy: [
                                { session_number: 'asc' },
                                { start_time: 'asc' }
                            ]
                        },
                        tutor: {
                            include: {
                                user: {
                                    select: {
                                        email: true
                                    }
                                }
                            }
                        }
                    }
                }
            },
            orderBy: { created_at: 'desc' }
        });
        return bookings.map((b) => {
            if (b.course?.tutor?.user) {
                b.course.tutor.user.full_name = b.course.tutor.full_name || '';
                b.course.tutor.user.avatar_url = b.course.tutor.avatar_url || null;
            }
            return b;
        });
    },
    async findCompletedLessonIdsByStudentId(studentId) {
        const rows = await prisma_1.prisma.lessonProgress.findMany({
            where: {
                student_id: studentId,
                is_completed: true
            },
            select: { lesson_id: true }
        });
        return rows.map((r) => r.lesson_id);
    },
    // Check if student already enrolled in a specific course
    async findByStudentIdAndCourse(studentId, courseId) {
        const data = await prisma_1.prisma.booking.findFirst({
            where: {
                student_id: studentId,
                course_id: courseId,
                status: { notIn: ['cancelled', 'refunded'] }
            },
            select: { booking_id: true }
        });
        return data;
    },
    // Mark schedule as booked
    async markScheduleBooked(scheduleId, isBooked) {
        const data = await prisma_1.prisma.courseSchedule.update({
            where: { schedule_id: scheduleId },
            data: { status: isBooked ? 'completed' : 'upcoming' }
        });
        return data;
    },
    // Insert multiple ClassSessions (Bảng class_sessions đã loại bỏ)
    async insertClassSessions(_sessions) {
        return { count: 0 };
    }
};
