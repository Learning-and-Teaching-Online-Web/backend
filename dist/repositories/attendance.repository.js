"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.attendanceRepository = void 0;
const prisma_1 = require("../config/prisma");
exports.attendanceRepository = {
    async findScheduleContext(scheduleId) {
        return await prisma_1.prisma.courseSchedule.findUnique({
            where: { schedule_id: scheduleId },
            select: {
                schedule_id: true,
                course_id: true,
                start_time: true,
                end_time: true,
                status: true
            }
        });
    },
    async findScheduleWithCourseDetails(scheduleId) {
        return await prisma_1.prisma.courseSchedule.findUnique({
            where: { schedule_id: scheduleId },
            select: {
                schedule_id: true,
                course_id: true,
                session_number: true,
                title: true,
                start_time: true,
                end_time: true,
                status: true,
                course: {
                    select: {
                        course_id: true,
                        tutor_id: true,
                        title: true
                    }
                }
            }
        });
    },
    async findTutorProfileByUserId(userId) {
        return await prisma_1.prisma.tutorProfile.findUnique({
            where: { user_id: userId },
            select: {
                tutor_id: true,
                user_id: true
            }
        });
    },
    async findStudentProfileByUserId(userId) {
        return await prisma_1.prisma.studentProfile.findUnique({
            where: { user_id: userId },
            select: {
                student_id: true,
                user_id: true,
                student_code: true,
                full_name: true,
                avatar_url: true
            }
        });
    },
    async findValidBookingForStudent(studentId, courseId) {
        return await prisma_1.prisma.booking.findFirst({
            where: {
                student_id: studentId,
                course_id: courseId,
                payment_status: 'paid',
                status: { in: ['confirmed', 'completed'] }
            },
            select: {
                booking_id: true
            }
        });
    },
    async findEnrolledStudentsForCourse(courseId) {
        const bookings = await prisma_1.prisma.booking.findMany({
            where: {
                course_id: courseId,
                payment_status: 'paid',
                status: { in: ['confirmed', 'completed'] }
            },
            select: {
                student: {
                    select: {
                        student_id: true,
                        user_id: true,
                        student_code: true,
                        full_name: true,
                        avatar_url: true,
                        user: {
                            select: {
                                email: true
                            }
                        }
                    }
                }
            },
            orderBy: {
                created_at: 'asc'
            }
        });
        const uniqueStudents = new Map();
        for (const booking of bookings) {
            const st = booking.student;
            if (!st || uniqueStudents.has(st.student_id))
                continue;
            uniqueStudents.set(st.student_id, {
                student_id: st.student_id,
                user_id: st.user_id,
                student_code: st.student_code ?? null,
                full_name: st.full_name || st.user?.email || 'Học viên',
                avatar_url: st.avatar_url ?? null
            });
        }
        return Array.from(uniqueStudents.values());
    },
    async findByScheduleAndStudent(scheduleId, studentId) {
        return await prisma_1.prisma.sessionAttendance.findUnique({
            where: {
                schedule_id_student_id: {
                    schedule_id: scheduleId,
                    student_id: studentId
                }
            }
        });
    },
    async findAllBySchedule(scheduleId) {
        return await prisma_1.prisma.sessionAttendance.findMany({
            where: { schedule_id: scheduleId },
            orderBy: { created_at: 'asc' }
        });
    },
    async create(data) {
        return await prisma_1.prisma.sessionAttendance.create({
            data
        });
    },
    async update(attendanceId, data) {
        return await prisma_1.prisma.sessionAttendance.update({
            where: { attendance_id: attendanceId },
            data
        });
    },
    async findCourseSessionSummary(courseId) {
        const [course, completedCount, activeRemainingCount] = await Promise.all([
            prisma_1.prisma.course.findUnique({
                where: { course_id: courseId },
                select: { total_sessions: true }
            }),
            prisma_1.prisma.courseSchedule.count({
                where: { course_id: courseId, status: 'completed' }
            }),
            prisma_1.prisma.courseSchedule.count({
                where: {
                    course_id: courseId,
                    status: { in: ['upcoming', 'ongoing'] }
                }
            })
        ]);
        return {
            total_sessions: course?.total_sessions ?? 0,
            completed_count: completedCount,
            active_remaining_count: activeRemainingCount
        };
    },
    async markCourseBookingsCompleted(courseId) {
        const res = await prisma_1.prisma.booking.updateMany({
            where: {
                course_id: courseId,
                payment_status: 'paid',
                status: 'confirmed'
            },
            data: {
                status: 'completed',
                updated_at: new Date()
            }
        });
        return res.count;
    },
    async findCourseWithSchedulesByCourseId(courseId) {
        return await prisma_1.prisma.course.findUnique({
            where: { course_id: courseId },
            select: {
                course_id: true,
                type: true,
                schedules: {
                    select: {
                        schedule_id: true,
                        status: true
                    },
                    orderBy: { start_time: 'asc' }
                }
            }
        });
    },
    async findByStudentAndScheduleIds(studentId, scheduleIds) {
        if (scheduleIds.length === 0) {
            return [];
        }
        return await prisma_1.prisma.sessionAttendance.findMany({
            where: {
                student_id: studentId,
                schedule_id: { in: scheduleIds }
            }
        });
    }
};
