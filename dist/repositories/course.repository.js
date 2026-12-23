"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.courseRepository = void 0;
exports.sanitizeCourseLessonsForListing = sanitizeCourseLessonsForListing;
const client_1 = require("@prisma/client");
const prisma_1 = require("../config/prisma");
/**
 * Loại bỏ `ai_summary` và `transcript` khỏi danh sách bài học trả về ở API public/listing,
 * đồng thời áp dụng quy tắc ẩn bài chưa duyệt & che `video_url` khi người xem chưa có quyền [BE-SUM-02].
 */
function sanitizeCourseLessonsForListing(lessons, options) {
    if (!Array.isArray(lessons))
        return [];
    const includeUnapproved = options?.includeUnapproved ?? true;
    const canViewApprovedVideoUrl = options?.canViewApprovedVideoUrl ?? true;
    const canViewUnapprovedVideoUrl = options?.canViewUnapprovedVideoUrl ?? true;
    return lessons
        .filter((lesson) => {
        const approvalStatus = lesson.approval_status ?? 'approved';
        return includeUnapproved || approvalStatus === 'approved';
    })
        .map((lesson) => {
        const approvalStatus = lesson.approval_status ?? 'approved';
        const canViewVideoUrl = approvalStatus === 'approved' ? canViewApprovedVideoUrl : canViewUnapprovedVideoUrl;
        return {
            lesson_id: lesson.lesson_id || '',
            course_id: lesson.course_id || '',
            title: lesson.title || '',
            description: lesson.description ?? null,
            video_url: canViewVideoUrl ? (lesson.video_url || '') : null,
            order_index: lesson.order_index ?? 1,
            approval_status: approvalStatus,
            rejection_reason: canViewUnapprovedVideoUrl ? (lesson.rejection_reason ?? null) : null,
            reviewed_at: lesson.reviewed_at ?? null,
            summary_status: lesson.summary_status ?? 'none',
            has_ai_summary: Boolean(lesson.ai_summary || lesson.has_ai_summary),
            has_transcript: Boolean((typeof lesson.transcript === 'string' && lesson.transcript.trim()) ||
                lesson.has_transcript),
            summary_error: lesson.summary_error ?? null,
            summary_model: lesson.summary_model ?? null,
            summary_updated_at: lesson.summary_updated_at ?? null,
            created_at: lesson.created_at ?? new Date(),
            updated_at: lesson.updated_at ?? new Date()
        };
    });
}
function formatCourseUser(course) {
    if (!course)
        return course;
    if (course.tutor) {
        const displayName = (course.tutor.full_name && course.tutor.full_name !== 'Người dùng')
            ? course.tutor.full_name
            : (course.tutor.user?.email ? course.tutor.user.email.split('@')[0] : 'Gia sư');
        course.tutor.full_name = displayName;
        if (course.tutor.user) {
            course.tutor.user.full_name = displayName;
            course.tutor.user.avatar_url = course.tutor.avatar_url || null;
        }
    }
    return course;
}
exports.courseRepository = {
    // Find course details including tutor, schedules, lessons, documents, and quizzes
    async findById(courseId) {
        const data = await prisma_1.prisma.course.findUnique({
            where: { course_id: courseId },
            include: {
                tutor: {
                    include: {
                        user: {
                            select: {
                                email: true,
                                status: true
                            }
                        }
                    }
                },
                subject_relation: true,
                course_days: true,
                schedules: {
                    orderBy: { start_time: 'asc' }
                },
                lessons: {
                    orderBy: { order_index: 'asc' }
                },
                documents: {
                    orderBy: { created_at: 'asc' }
                },
                quizzes: true,
                bookings: {
                    where: { status: { in: ['confirmed', 'completed', 'pending'] } },
                    select: { student_id: true }
                }
            }
        });
        if (!data)
            return null;
        const formatted = formatCourseUser(data);
        const uniqueStudents = new Set(formatted.bookings?.map((b) => b.student_id));
        return {
            ...formatted,
            lessons: sanitizeCourseLessonsForListing(formatted.lessons),
            price: Number(formatted.price),
            studentsCount: uniqueStudents.size
        };
    },
    // Find all courses with pagination and filter support (including type: online | offline)
    async findAll(filters) {
        const page = parseInt(filters.page) || 1;
        const limit = parseInt(filters.limit) || 10;
        const skip = (page - 1) * limit;
        const whereClause = {};
        if (filters.type)
            whereClause.type = filters.type;
        if (filters.subject)
            whereClause.subject = filters.subject;
        if (filters.level)
            whereClause.level = filters.level;
        if (filters.min_price)
            whereClause.price = { ...whereClause.price, gte: parseFloat(filters.min_price) };
        if (filters.max_price)
            whereClause.price = { ...whereClause.price, lte: parseFloat(filters.max_price) };
        if (filters.tutor_id)
            whereClause.tutor_id = filters.tutor_id;
        if (filters.status) {
            whereClause.status = filters.status;
        }
        else if (filters.exclude_archived) {
            whereClause.status = { not: 'archived' };
        }
        if (filters.is_public_api) {
            whereClause.tutor = {
                verified_status: 'approved',
                user: {
                    status: 'active'
                }
            };
            whereClause.AND = [
                ...(Array.isArray(whereClause.AND) ? whereClause.AND : []),
                {
                    OR: [
                        { type: { not: 'video' } },
                        { lessons: { some: { approval_status: 'approved' } } }
                    ]
                }
            ];
        }
        if (filters.search) {
            whereClause.OR = [
                { title: { contains: filters.search, mode: 'insensitive' } },
                { description: { contains: filters.search, mode: 'insensitive' } }
            ];
        }
        const [data, count] = await Promise.all([
            prisma_1.prisma.course.findMany({
                where: whereClause,
                include: {
                    tutor: {
                        include: {
                            user: {
                                select: {
                                    email: true
                                }
                            }
                        },
                    },
                    subject_relation: true,
                    course_days: true,
                    schedules: {
                        orderBy: { start_time: 'asc' }
                    },
                    lessons: {
                        orderBy: { order_index: 'asc' }
                    },
                    documents: {
                        orderBy: { created_at: 'asc' }
                    },
                    bookings: {
                        where: { status: { in: ['confirmed', 'completed', 'pending'] } },
                        select: { student_id: true }
                    }
                },
                orderBy: { created_at: 'desc' },
                skip,
                take: limit
            }),
            prisma_1.prisma.course.count({ where: whereClause })
        ]);
        const lessonVisibility = filters.is_public_api
            ? {
                includeUnapproved: false,
                canViewApprovedVideoUrl: false,
                canViewUnapprovedVideoUrl: false
            }
            : {
                includeUnapproved: true,
                canViewApprovedVideoUrl: true,
                canViewUnapprovedVideoUrl: true
            };
        const mappedData = data.map((course) => {
            const formatted = formatCourseUser(course);
            const uniqueStudents = new Set(formatted.bookings?.map((b) => b.student_id));
            return {
                ...formatted,
                lessons: sanitizeCourseLessonsForListing(formatted.lessons, lessonVisibility),
                price: Number(formatted.price),
                studentsCount: uniqueStudents.size
            };
        });
        return { data: mappedData, count };
    },
    // Insert a new course (with type, start_date, end_date, duration_months)
    async insert(courseData) {
        const data = await prisma_1.prisma.course.create({
            data: courseData
        });
        return data;
    },
    // Update an existing course
    async update(courseId, courseData) {
        const data = await prisma_1.prisma.course.update({
            where: { course_id: courseId },
            data: courseData
        });
        return data;
    },
    // Delete a course (soft delete: status = 'archived')
    async delete(courseId) {
        const data = await prisma_1.prisma.course.update({
            where: { course_id: courseId },
            data: { status: 'archived' }
        });
        return data;
    },
    // Delete all schedules of a course
    async deleteCourseSchedules(courseId) {
        return await prisma_1.prisma.courseSchedule.deleteMany({
            where: { course_id: courseId }
        });
    },
    // Add schedule to a course
    async addSchedule(scheduleData) {
        const data = await prisma_1.prisma.courseSchedule.create({
            data: scheduleData
        });
        return data;
    },
    // Bulk insert generated schedules for a course
    async createManySchedules(schedulesData) {
        if (!Array.isArray(schedulesData) || schedulesData.length === 0) {
            return { count: 0 };
        }
        return await prisma_1.prisma.courseSchedule.createMany({
            data: schedulesData
        });
    },
    // Find all schedules of a tutor
    async findSchedulesByTutor(tutorId) {
        const schedules = await prisma_1.prisma.courseSchedule.findMany({
            where: {
                course: { tutor_id: tutorId, status: { in: ['published', 'draft'] } }
            },
            include: {
                course: { select: { title: true } }
            }
        });
        return schedules;
    },
    // CourseLesson CRUD
    async addLesson(lessonData) {
        const count = await prisma_1.prisma.courseLesson.count({
            where: { course_id: lessonData.course_id }
        });
        return await prisma_1.prisma.courseLesson.create({
            data: {
                course_id: lessonData.course_id,
                title: lessonData.title,
                description: lessonData.description || null,
                video_url: lessonData.video_url,
                order_index: lessonData.order_index || count + 1,
                ...(lessonData.approval_status ? { approval_status: lessonData.approval_status } : {}),
                ...(lessonData.summary_status ? { summary_status: lessonData.summary_status } : {}),
                ...(lessonData.summary_error !== undefined
                    ? { summary_error: lessonData.summary_error }
                    : {})
            }
        });
    },
    async getLessonsByCourseId(courseId, options) {
        const lessons = await prisma_1.prisma.courseLesson.findMany({
            where: { course_id: courseId },
            orderBy: { order_index: 'asc' }
        });
        return sanitizeCourseLessonsForListing(lessons, options);
    },
    async countApprovedLessons(courseId) {
        return await prisma_1.prisma.courseLesson.count({
            where: { course_id: courseId, approval_status: 'approved' }
        });
    },
    async findLessonById(lessonId) {
        return await prisma_1.prisma.courseLesson.findUnique({
            where: { lesson_id: lessonId }
        });
    },
    async updateLesson(lessonId, lessonData) {
        const updatePayload = {
            updated_at: new Date(),
            ...(lessonData.title !== undefined ? { title: lessonData.title } : {}),
            ...(lessonData.description !== undefined ? { description: lessonData.description } : {}),
            ...(lessonData.video_url !== undefined ? { video_url: lessonData.video_url } : {}),
            ...(lessonData.order_index !== undefined ? { order_index: lessonData.order_index } : {}),
            ...(lessonData.approval_status !== undefined
                ? { approval_status: lessonData.approval_status }
                : {}),
            ...(lessonData.rejection_reason !== undefined
                ? { rejection_reason: lessonData.rejection_reason }
                : {}),
            ...(lessonData.reviewed_by !== undefined ? { reviewed_by: lessonData.reviewed_by } : {}),
            ...(lessonData.reviewed_at !== undefined ? { reviewed_at: lessonData.reviewed_at } : {}),
            ...(lessonData.summary_status !== undefined
                ? { summary_status: lessonData.summary_status }
                : {}),
            ...(lessonData.summary_error !== undefined
                ? { summary_error: lessonData.summary_error }
                : {}),
            ...(lessonData.summary_model !== undefined
                ? { summary_model: lessonData.summary_model }
                : {}),
            ...(lessonData.summary_updated_at !== undefined
                ? { summary_updated_at: lessonData.summary_updated_at }
                : {}),
            ...(lessonData.transcript !== undefined ? { transcript: lessonData.transcript } : {}),
            ...(lessonData.ai_summary !== undefined
                ? {
                    ai_summary: lessonData.ai_summary === null
                        ? client_1.Prisma.JsonNull
                        : lessonData.ai_summary
                }
                : {})
        };
        return await prisma_1.prisma.courseLesson.update({
            where: { lesson_id: lessonId },
            data: updatePayload
        });
    },
    async updateLessonSummary(lessonId, summaryData) {
        const updatePayload = {
            updated_at: new Date(),
            ...(summaryData.summary_status !== undefined
                ? { summary_status: summaryData.summary_status }
                : {}),
            ...(summaryData.summary_error !== undefined
                ? { summary_error: summaryData.summary_error }
                : {}),
            ...(summaryData.summary_model !== undefined
                ? { summary_model: summaryData.summary_model }
                : {}),
            ...(summaryData.summary_updated_at !== undefined
                ? { summary_updated_at: summaryData.summary_updated_at }
                : {}),
            ...(summaryData.transcript !== undefined ? { transcript: summaryData.transcript } : {}),
            ...(summaryData.ai_summary !== undefined
                ? {
                    ai_summary: summaryData.ai_summary === null
                        ? client_1.Prisma.JsonNull
                        : summaryData.ai_summary
                }
                : {})
        };
        return await prisma_1.prisma.courseLesson.update({
            where: { lesson_id: lessonId },
            data: updatePayload
        });
    },
    async findStudentProfileByUserId(userId) {
        return await prisma_1.prisma.studentProfile.findUnique({
            where: { user_id: userId },
            select: { student_id: true }
        });
    },
    async getCompletedLessonIdsForCourse(studentId, courseId) {
        const rows = await prisma_1.prisma.lessonProgress.findMany({
            where: {
                student_id: studentId,
                is_completed: true,
                lesson: { course_id: courseId }
            },
            select: { lesson_id: true }
        });
        return rows.map((row) => row.lesson_id);
    },
    async findLessonProgressByStudentAndLesson(studentId, lessonId) {
        return await prisma_1.prisma.lessonProgress.findUnique({
            where: {
                student_id_lesson_id: {
                    student_id: studentId,
                    lesson_id: lessonId
                }
            },
            select: {
                lesson_id: true,
                watched_seconds: true,
                video_duration_seconds: true,
                video_progress_percent: true,
                video_qualified: true,
                quiz_passed: true,
                passed_attempt_id: true,
                is_completed: true,
                completed_at: true
            }
        });
    },
    async getLessonProgressDetailsForCourse(studentId, courseId) {
        return await prisma_1.prisma.lessonProgress.findMany({
            where: {
                student_id: studentId,
                lesson: { course_id: courseId }
            },
            select: {
                lesson_id: true,
                watched_seconds: true,
                video_duration_seconds: true,
                video_progress_percent: true,
                video_qualified: true,
                quiz_passed: true,
                passed_attempt_id: true,
                is_completed: true,
                completed_at: true
            }
        });
    },
    async upsertLessonWatchProgress(studentId, lessonId, data) {
        const now = new Date();
        return await prisma_1.prisma.lessonProgress.upsert({
            where: {
                student_id_lesson_id: {
                    student_id: studentId,
                    lesson_id: lessonId
                }
            },
            create: {
                student_id: studentId,
                lesson_id: lessonId,
                watched_seconds: data.watched_seconds,
                video_duration_seconds: data.video_duration_seconds,
                video_progress_percent: data.video_progress_percent,
                video_qualified: data.video_qualified,
                quiz_passed: false,
                passed_attempt_id: null,
                is_completed: data.is_completed,
                completed_at: data.completed_at
            },
            update: {
                watched_seconds: data.watched_seconds,
                video_duration_seconds: data.video_duration_seconds,
                video_progress_percent: data.video_progress_percent,
                video_qualified: data.video_qualified,
                is_completed: data.is_completed,
                completed_at: data.completed_at,
                updated_at: now
            },
            select: {
                lesson_id: true,
                watched_seconds: true,
                video_duration_seconds: true,
                video_progress_percent: true,
                video_qualified: true,
                quiz_passed: true,
                passed_attempt_id: true,
                is_completed: true,
                completed_at: true
            }
        });
    },
    async hasStudentCourseAccess(userId, courseId) {
        const student = await prisma_1.prisma.studentProfile.findUnique({
            where: { user_id: userId },
            select: { student_id: true }
        });
        if (!student)
            return false;
        const booking = await prisma_1.prisma.booking.findFirst({
            where: {
                student_id: student.student_id,
                course_id: courseId,
                OR: [
                    { payment_status: 'paid' },
                    { status: { in: ['confirmed', 'completed'] } }
                ]
            },
            select: { booking_id: true }
        });
        return Boolean(booking);
    },
    async deleteLesson(lessonId) {
        return await prisma_1.prisma.courseLesson.delete({
            where: { lesson_id: lessonId }
        });
    },
    // Sync fixed course_days for a course
    async syncCourseDays(courseId, days) {
        await prisma_1.prisma.courseDay.deleteMany({
            where: { course_id: courseId }
        });
        if (Array.isArray(days) && days.length > 0) {
            await prisma_1.prisma.courseDay.createMany({
                data: days.map((d) => ({
                    course_id: courseId,
                    day_of_week: d
                }))
            });
        }
    }
};
