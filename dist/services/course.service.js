"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.LESSON_VIDEO_QUALIFY_PERCENT = exports.courseService = exports.CourseServiceError = void 0;
exports.hideDocumentFileUrls = hideDocumentFileUrls;
exports.filterApprovedLessons = filterApprovedLessons;
exports.syncVideoCoursePublishEligibility = syncVideoCoursePublishEligibility;
exports.normalizeDayOfWeek = normalizeDayOfWeek;
exports.generateSessions = generateSessions;
exports.computeLessonWatchProgressMetrics = computeLessonWatchProgressMetrics;
exports.computeVideoCourseProgressSummary = computeVideoCourseProgressSummary;
exports.calculateCourseProgress = calculateCourseProgress;
const course_repository_1 = require("../repositories/course.repository");
const tutor_repository_1 = require("../repositories/tutor.repository");
/** Ẩn link tải tài liệu (giữ tên/loại để hiển thị danh sách) với người chưa có quyền xem. */
function hideDocumentFileUrls(documents) {
    return (documents || []).map((doc) => ({ ...doc, file_url: null }));
}
const prisma_1 = require("../config/prisma");
const advisorIndexer_service_1 = require("./advisorIndexer.service");
const lessonSummary_service_1 = require("./lessonSummary.service");
const lessonSummary_types_1 = require("../types/lessonSummary.types");
Object.defineProperty(exports, "CourseServiceError", { enumerable: true, get: function () { return lessonSummary_types_1.CourseServiceError; } });
function parseBooleanFlag(value) {
    if (typeof value === 'boolean')
        return value;
    if (typeof value === 'string') {
        const normalized = value.trim().toLowerCase();
        return normalized === 'true' || normalized === '1' || normalized === 'yes';
    }
    return false;
}
function toTempMediaFile(uploadedFile) {
    if (!uploadedFile?.path)
        return undefined;
    return {
        filePath: uploadedFile.path,
        mimeType: uploadedFile.mimetype || 'video/mp4',
        displayName: uploadedFile.originalname,
        cleanupTempFile: true
    };
}
function dispatchBackgroundLessonSummary(params) {
    void lessonSummary_service_1.lessonSummaryService
        .processLessonSummary(params)
        .catch((err) => {
        console.error('[courseService] Background lesson summarization failed:', err);
    });
}
function toPublicLessonView(lesson) {
    return (0, course_repository_1.sanitizeCourseLessonsForListing)([lesson], {
        includeUnapproved: true,
        canViewApprovedVideoUrl: true,
        canViewUnapprovedVideoUrl: true
    })[0];
}
function filterApprovedLessons(lessons) {
    return lessons.filter((lesson) => (lesson.approval_status ?? 'approved') === 'approved');
}
/**
 * Đảm bảo khóa học Video đang ở trạng thái `published` luôn có ít nhất 1 bài giảng được Admin duyệt.
 * Nếu không còn bài nào `approved`, tự động đưa khóa học về `draft`.
 */
async function syncVideoCoursePublishEligibility(courseId) {
    const course = await prisma_1.prisma.course.findUnique({
        where: { course_id: courseId },
        select: { type: true, status: true }
    });
    if (course?.type === 'video' && course.status === 'published') {
        const approvedCount = await course_repository_1.courseRepository.countApprovedLessons(courseId);
        if (approvedCount === 0) {
            await prisma_1.prisma.course.update({
                where: { course_id: courseId },
                data: { status: 'draft', updated_at: new Date() }
            });
            (0, advisorIndexer_service_1.markDirty)('course', courseId);
            return { revertedToDraft: true };
        }
    }
    return { revertedToDraft: false };
}
function normalizeManualSummaryPayload(payload, existingSummary) {
    const sourceSummary = payload.ai_summary ?? {
        overview: payload.overview,
        key_points: payload.key_points,
        keywords: payload.keywords,
        timestamps: payload.timestamps
    };
    const hasSummaryFields = payload.ai_summary !== undefined ||
        payload.overview !== undefined ||
        payload.key_points !== undefined ||
        payload.keywords !== undefined ||
        payload.timestamps !== undefined;
    const hasTranscript = payload.transcript !== undefined;
    if (!hasSummaryFields && !hasTranscript) {
        throw new lessonSummary_types_1.CourseServiceError(400, 'Cần cung cấp nội dung ai_summary hoặc transcript để cập nhật.');
    }
    let nextSummary;
    if (hasSummaryFields) {
        const overview = (sourceSummary.overview ?? existingSummary?.overview ?? '').trim();
        if (!overview) {
            throw new lessonSummary_types_1.CourseServiceError(400, 'Nội dung tóm tắt tổng quan (overview) không được để trống.');
        }
        const cleanStrings = (arr, fallback) => {
            if (arr === undefined)
                return fallback;
            if (!Array.isArray(arr)) {
                throw new lessonSummary_types_1.CourseServiceError(400, 'Danh sách ý chính / từ khóa phải là một mảng chuỗi.');
            }
            return arr
                .map((item) => (typeof item === 'string' ? item.trim() : ''))
                .filter(Boolean);
        };
        let timestamps = existingSummary?.timestamps ?? [];
        if (sourceSummary.timestamps !== undefined) {
            if (!Array.isArray(sourceSummary.timestamps)) {
                throw new lessonSummary_types_1.CourseServiceError(400, 'Danh sách mốc thời gian (timestamps) không hợp lệ.');
            }
            timestamps = sourceSummary.timestamps
                .filter((item) => Boolean(item && typeof item.title === 'string' && item.title.trim()))
                .map((item) => ({
                time: typeof item.time === 'string' && item.time.trim() ? item.time.trim() : '00:00',
                title: item.title.trim(),
                detail: typeof item.detail === 'string' ? item.detail.trim() : ''
            }));
        }
        nextSummary = {
            overview,
            key_points: cleanStrings(sourceSummary.key_points, existingSummary?.key_points ?? []),
            keywords: cleanStrings(sourceSummary.keywords, existingSummary?.keywords ?? []),
            timestamps
        };
    }
    return {
        ...(nextSummary !== undefined ? { ai_summary: nextSummary } : {}),
        ...(hasTranscript
            ? {
                transcript: payload.transcript === null ? null : String(payload.transcript).trim() || null
            }
            : {})
    };
}
function normalizeDayOfWeek(day) {
    if (typeof day === 'number') {
        if (day >= 0 && day <= 6)
            return day;
        if (day === 7)
            return 0;
        return null;
    }
    const str = String(day).trim().toLowerCase();
    switch (str) {
        case '0':
        case 'sun':
        case 'sunday':
        case 'cn':
        case 'chủ nhật':
        case 'chu nhat':
            return 0;
        case '1':
        case 'mon':
        case 'monday':
        case 't2':
        case 'thứ 2':
        case 'thu 2':
        case 'thứ hai':
        case 'thu hai':
            return 1;
        case '2':
        case 'tue':
        case 'tuesday':
        case 't3':
        case 'thứ 3':
        case 'thu 3':
        case 'thứ ba':
        case 'thu ba':
            return 2;
        case '3':
        case 'wed':
        case 'wednesday':
        case 't4':
        case 'thứ 4':
        case 'thu 4':
        case 'thứ tư':
        case 'thu tu':
            return 3;
        case '4':
        case 'thu':
        case 'thursday':
        case 't5':
        case 'thứ 5':
        case 'thu 5':
        case 'thứ năm':
        case 'thu nam':
            return 4;
        case '5':
        case 'fri':
        case 'friday':
        case 't6':
        case 'thứ 6':
        case 'thu 6':
        case 'thứ sáu':
        case 'thu sau':
            return 5;
        case '6':
        case 'sat':
        case 'saturday':
        case 't7':
        case 'thứ 7':
        case 'thu 7':
        case 'thứ bảy':
        case 'thu bay':
            return 6;
        case '7':
            return 0;
        default:
            return null;
    }
}
function generateSessions(inputOrStartDate, schedulesArg, totalSessionsArg, durationMinutesArg, scheduleTimeArg, maxStudentsArg, courseIdArg) {
    let startDateRaw;
    let totalSessions;
    let schedulesRaw;
    let durationMinutes = 60;
    let scheduleTime;
    let maxStudents = 1;
    let courseId;
    if (typeof inputOrStartDate === 'object' &&
        inputOrStartDate !== null &&
        !(inputOrStartDate instanceof Date)) {
        const input = inputOrStartDate;
        startDateRaw = input.start_date;
        totalSessions = input.total_sessions;
        schedulesRaw = input.schedules;
        durationMinutes = input.duration_minutes ?? 60;
        scheduleTime = input.schedule_time;
        maxStudents = input.max_students ?? 1;
        courseId = input.course_id;
    }
    else {
        startDateRaw = inputOrStartDate;
        schedulesRaw = schedulesArg;
        totalSessions = totalSessionsArg;
        durationMinutes = durationMinutesArg ?? 60;
        scheduleTime = scheduleTimeArg;
        maxStudents = maxStudentsArg ?? 1;
        courseId = courseIdArg;
    }
    // 1. Validate total_sessions
    if (totalSessions === undefined ||
        totalSessions === null ||
        typeof totalSessions !== 'number' ||
        isNaN(totalSessions) ||
        totalSessions <= 0) {
        throw new Error('Khóa học phải có tổng số buổi (total_sessions) lớn hơn 0');
    }
    // 2. Validate schedules
    if (!Array.isArray(schedulesRaw) || schedulesRaw.length === 0) {
        throw new Error('Danh sách các thứ trong tuần (schedules) không được để trống');
    }
    const normalizedDays = new Set();
    for (const day of schedulesRaw) {
        const normalized = normalizeDayOfWeek(day);
        if (normalized !== null) {
            normalizedDays.add(normalized);
        }
    }
    if (normalizedDays.size === 0) {
        throw new Error('Không tìm thấy thứ trong tuần hợp lệ trong danh sách schedules');
    }
    // 3. Validate start_date
    if (!startDateRaw) {
        throw new Error('Ngày bắt đầu khóa học (start_date) là bắt buộc');
    }
    let startYear;
    let startMonth;
    let startDay;
    let startHour = 0;
    let startMinute = 0;
    if (typeof startDateRaw === 'string') {
        const trimmed = startDateRaw.trim();
        const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
        if (dateOnlyMatch) {
            startYear = parseInt(dateOnlyMatch[1], 10);
            startMonth = parseInt(dateOnlyMatch[2], 10) - 1;
            startDay = parseInt(dateOnlyMatch[3], 10);
        }
        else {
            const parsed = new Date(trimmed);
            if (isNaN(parsed.getTime())) {
                throw new Error('Ngày bắt đầu khóa học (start_date) không hợp lệ');
            }
            startYear = parsed.getFullYear();
            startMonth = parsed.getMonth();
            startDay = parsed.getDate();
            startHour = parsed.getHours();
            startMinute = parsed.getMinutes();
        }
    }
    else if (startDateRaw instanceof Date) {
        if (isNaN(startDateRaw.getTime())) {
            throw new Error('Ngày bắt đầu khóa học (start_date) không hợp lệ');
        }
        startYear = startDateRaw.getFullYear();
        startMonth = startDateRaw.getMonth();
        startDay = startDateRaw.getDate();
        startHour = startDateRaw.getHours();
        startMinute = startDateRaw.getMinutes();
    }
    else {
        throw new Error('Ngày bắt đầu khóa học (start_date) không hợp lệ');
    }
    // Parse schedule_time if provided
    if (scheduleTime && typeof scheduleTime === 'string') {
        const parts = scheduleTime.trim().split(':');
        if (parts.length >= 2) {
            const h = parseInt(parts[0], 10);
            const m = parseInt(parts[1], 10);
            if (!isNaN(h) && !isNaN(m)) {
                startHour = h;
                startMinute = m;
            }
        }
    }
    if (durationMinutes <= 0) {
        throw new Error('Thời lượng buổi học (duration_minutes) phải lớn hơn 0');
    }
    const currentDate = new Date(startYear, startMonth, startDay, startHour, startMinute, 0, 0);
    const sessions = [];
    const maxIterations = 365 * 5;
    let iterations = 0;
    while (sessions.length < totalSessions && iterations < maxIterations) {
        iterations++;
        const currentDayOfWeek = currentDate.getDay();
        if (normalizedDays.has(currentDayOfWeek)) {
            const sessionStart = new Date(currentDate);
            const sessionEnd = new Date(sessionStart.getTime() + durationMinutes * 60 * 1000);
            sessions.push({
                session_number: sessions.length + 1,
                start_time: sessionStart,
                end_time: sessionEnd,
                booked_count: 0,
                max_slot: maxStudents,
                status: 'upcoming',
                ...(courseId ? { course_id: courseId } : {})
            });
        }
        currentDate.setDate(currentDate.getDate() + 1);
    }
    if (sessions.length < totalSessions) {
        throw new Error('Không thể sinh đủ số buổi học trong khoảng thời gian cho phép');
    }
    return sessions;
}
async function getOrCreateSubjectId(subjectName) {
    const name = subjectName.trim();
    let subject = await prisma_1.prisma.subject.findUnique({
        where: { name }
    });
    if (!subject) {
        subject = await prisma_1.prisma.subject.create({
            data: { name }
        });
    }
    return subject.subject_id;
}
const syncGeneratedCourseSchedules = async (courseId, startDate, courseDays, totalSessions, durationMinutes, maxStudents, scheduleTime) => {
    if (!Array.isArray(courseDays) || courseDays.length === 0 || totalSessions <= 0) {
        return;
    }
    const generated = generateSessions({
        course_id: courseId,
        start_date: startDate,
        schedules: courseDays,
        total_sessions: totalSessions,
        duration_minutes: durationMinutes || 60,
        schedule_time: scheduleTime,
        max_students: maxStudents || 1
    });
    const schedulesPayload = generated.map((s) => ({
        course_id: courseId,
        session_number: s.session_number,
        title: `Buổi ${s.session_number}`,
        room_id: `room_${courseId}_s${s.session_number}`,
        start_time: s.start_time,
        end_time: s.end_time,
        max_slot: s.max_slot,
        booked_count: 0,
        status: 'upcoming'
    }));
    await course_repository_1.courseRepository.createManySchedules(schedulesPayload);
};
exports.courseService = {
    // Create a new course
    async createCourse(userId, courseData) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor) {
            throw new Error('Gia sư chưa thiết lập hồ sơ. Vui lòng tạo hồ sơ gia sư trước.');
        }
        const { title, subject, description, price, type, start_date, duration_minutes, max_students, total_sessions, level, thumbnail_url } = courseData;
        // Validations
        if (!title || !subject || price === undefined) {
            throw new Error('Tiêu đề, môn học và giá tiền không được để trống');
        }
        if (Number(price) < 0) {
            throw new Error('Giá tiền không được nhỏ hơn 0');
        }
        if (duration_minutes && Number(duration_minutes) <= 0) {
            throw new Error('Thời lượng buổi học phải lớn hơn 0');
        }
        if ((type || 'online') === 'video' && courseData.status === 'published') {
            throw new Error('Khóa học Video mới cần thêm ít nhất 1 bài giảng được Admin phê duyệt trước khi xuất bản công khai.');
        }
        const subjectId = await getOrCreateSubjectId(subject);
        const payload = {
            tutor_id: tutor.tutor_id,
            title,
            subject_id: subjectId,
            description,
            price: Number(price),
            type: type || 'online',
            status: (type || 'online') === 'video' ? 'draft' : courseData.status || undefined,
            start_date: start_date ? new Date(start_date) : null,
            duration_minutes: Number(duration_minutes) || 60,
            max_students: Number(max_students) || 1,
            total_sessions: Number(total_sessions) || 1,
            level,
            thumbnail_url
        };
        const createdCourse = await course_repository_1.courseRepository.insert(payload);
        const courseDays = courseData.course_days || courseData.courseDays;
        if (Array.isArray(courseDays)) {
            await course_repository_1.courseRepository.syncCourseDays(createdCourse.course_id, courseDays);
        }
        if (payload.type === 'online' && payload.start_date) {
            await syncGeneratedCourseSchedules(createdCourse.course_id, payload.start_date, courseDays, payload.total_sessions, payload.duration_minutes, payload.max_students, courseData.schedule_time || courseData.start_time);
        }
        (0, advisorIndexer_service_1.markDirty)('course', createdCourse.course_id);
        return await course_repository_1.courseRepository.findById(createdCourse.course_id);
    },
    // Update a course details
    async updateCourse(userId, courseId, courseData) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor) {
            throw new Error('Hồ sơ gia sư không tồn tại');
        }
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new Error('Không tìm thấy khóa học');
        }
        if (course.tutor_id !== tutor.tutor_id) {
            throw new Error('Bạn không có quyền chỉnh sửa khóa học này');
        }
        // Filter fields to update
        const updatePayload = {};
        const allowedFields = [
            'title', 'description', 'price', 'type', 'start_date',
            'duration_minutes', 'max_students', 'total_sessions',
            'level', 'status', 'thumbnail_url'
        ];
        if (courseData.subject !== undefined) {
            updatePayload.subject_id = await getOrCreateSubjectId(courseData.subject);
        }
        allowedFields.forEach(field => {
            if (courseData[field] !== undefined) {
                if (field === 'price' && Number(courseData[field]) < 0) {
                    throw new Error('Giá tiền không được nhỏ hơn 0');
                }
                if (field === 'start_date') {
                    updatePayload[field] = courseData[field] ? new Date(courseData[field]) : null;
                }
                else if (['duration_minutes', 'max_students', 'total_sessions'].includes(field)) {
                    updatePayload[field] = courseData[field] ? Number(courseData[field]) : null;
                }
                else {
                    updatePayload[field] = courseData[field];
                }
            }
        });
        const effectiveTypePreCheck = updatePayload.type ?? course.type;
        if (effectiveTypePreCheck === 'video' && updatePayload.status === 'published') {
            const approvedCount = await course_repository_1.courseRepository.countApprovedLessons(courseId);
            if (approvedCount === 0) {
                throw new Error('Khóa học Video phải có ít nhất 1 bài giảng được Admin phê duyệt mới có thể xuất bản công khai.');
            }
        }
        const updated = await course_repository_1.courseRepository.update(courseId, updatePayload);
        const courseDays = courseData.course_days || courseData.courseDays;
        if (courseDays !== undefined && Array.isArray(courseDays)) {
            await course_repository_1.courseRepository.syncCourseDays(courseId, courseDays);
        }
        const effectiveType = updatePayload.type ?? course.type;
        const effectiveStartDate = updatePayload.start_date ?? course.start_date;
        const effectiveTotalSessions = updatePayload.total_sessions ?? course.total_sessions;
        const effectiveDuration = updatePayload.duration_minutes ?? course.duration_minutes;
        const effectiveMaxStudents = updatePayload.max_students ?? course.max_students;
        const scheduleTime = courseData.schedule_time || courseData.start_time;
        if (course.status !== 'published' &&
            effectiveType === 'online' &&
            effectiveStartDate &&
            Array.isArray(courseDays) &&
            courseDays.length > 0 &&
            effectiveTotalSessions > 0 &&
            scheduleTime) {
            await course_repository_1.courseRepository.deleteCourseSchedules(courseId);
            await syncGeneratedCourseSchedules(courseId, effectiveStartDate, courseDays, Number(effectiveTotalSessions), Number(effectiveDuration) || 60, Number(effectiveMaxStudents) || 1, scheduleTime);
        }
        (0, advisorIndexer_service_1.markDirty)('course', courseId);
        return await course_repository_1.courseRepository.findById(courseId);
    },
    // Soft delete / archive a course
    async deleteCourse(userId, courseId) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor) {
            throw new Error('Hồ sơ gia sư không tồn tại');
        }
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new Error('Không tìm thấy khóa học');
        }
        if (course.tutor_id !== tutor.tutor_id) {
            throw new Error('Bạn không có quyền xóa khóa học này');
        }
        const deletedCourse = await course_repository_1.courseRepository.delete(courseId);
        (0, advisorIndexer_service_1.markDirty)('course', courseId);
        return deletedCourse;
    },
    // Add a schedule slot to a course
    async addSchedule(userId, courseId, scheduleData) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor) {
            throw new Error('Hồ sơ gia sư không tồn tại');
        }
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new Error('Không tìm thấy khóa học');
        }
        if (course.tutor_id !== tutor.tutor_id) {
            throw new Error('Bạn không có quyền quản lý lịch học cho khóa học này');
        }
        const { start_time, end_time, is_recurring, day_of_week, recurrence_end, max_slot } = scheduleData;
        // Time validation
        const start = new Date(start_time).getTime();
        const end = new Date(end_time).getTime();
        if (isNaN(start) || isNaN(end)) {
            throw new Error('Thời gian học bắt đầu hoặc kết thúc không hợp lệ');
        }
        if (start <= Date.now()) {
            throw new Error('Thời gian bắt đầu học phải ở trong tương lai');
        }
        if (end <= start) {
            throw new Error('Thời gian kết thúc phải lớn hơn thời gian bắt đầu');
        }
        // Check duration matches course duration
        const diffMinutes = Math.round((end - start) / 60000);
        if (diffMinutes !== course.duration_minutes) {
            throw new Error(`Thời lượng lịch học (${diffMinutes} phút) phải khớp với thời lượng của khóa học (${course.duration_minutes} phút)`);
        }
        // Check overlap with existing schedules of this tutor
        const existingSchedules = await course_repository_1.courseRepository.findSchedulesByTutor(tutor.tutor_id);
        const newStartDate = new Date(start_time);
        const newEndDate = new Date(end_time);
        const newStartMins = newStartDate.getHours() * 60 + newStartDate.getMinutes();
        const newEndMins = newEndDate.getHours() * 60 + newEndDate.getMinutes();
        for (const s of existingSchedules) {
            // If it's recurring and on the same day
            if (s.is_recurring && is_recurring && s.day_of_week === day_of_week) {
                const existStartDate = new Date(s.start_time);
                const existEndDate = new Date(s.end_time);
                const existStartMins = existStartDate.getHours() * 60 + existStartDate.getMinutes();
                const existEndMins = existEndDate.getHours() * 60 + existEndDate.getMinutes();
                if (existStartMins < newEndMins && existEndMins > newStartMins) {
                    throw new Error(`Khung giờ này đã bị trùng với khóa học: "${s.course.title}"`);
                }
            }
        }
        const payload = {
            course_id: courseId,
            start_time: new Date(start_time),
            end_time: new Date(end_time),
            max_slot: max_slot || course.max_students || 1,
            booked_count: 0
        };
        return await course_repository_1.courseRepository.addSchedule(payload);
    },
    // Delete all schedules of a course
    async deleteCourseSchedules(userId, courseId) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor)
            throw new Error('Hồ sơ gia sư không tồn tại');
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course)
            throw new Error('Không tìm thấy khóa học');
        if (course.tutor_id !== tutor.tutor_id) {
            throw new Error('Bạn không có quyền quản lý lịch của khóa học này');
        }
        if (course.status === 'published') {
            throw new Error('Không thể xóa lịch của khóa học đã xuất bản');
        }
        return await course_repository_1.courseRepository.deleteCourseSchedules(courseId);
    },
    async verifyTutorCourseOwnership(userId, courseId) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor) {
            throw new lessonSummary_types_1.CourseServiceError(403, 'Hồ sơ gia sư không tồn tại');
        }
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new lessonSummary_types_1.CourseServiceError(404, 'Không tìm thấy khóa học');
        }
        if (course.tutor_id !== tutor.tutor_id) {
            throw new lessonSummary_types_1.CourseServiceError(403, 'Bạn không có quyền quản lý bài học cho khóa học này');
        }
        return { tutor, course };
    },
    async verifyLessonBelongsToCourse(courseId, lessonId) {
        const lesson = await course_repository_1.courseRepository.findLessonById(lessonId);
        if (!lesson || lesson.course_id !== courseId) {
            throw new lessonSummary_types_1.CourseServiceError(404, 'Không tìm thấy bài giảng thuộc khóa học này');
        }
        return lesson;
    },
    /**
     * Kiểm tra quyền truy cập nội dung học/tóm tắt AI cho học sinh, gia sư chủ khóa, admin, hoặc khóa miễn phí [BE-SUM-02].
     */
    async verifyCourseAccessForUser(userId, userRole, courseId) {
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new lessonSummary_types_1.CourseServiceError(404, 'Không tìm thấy khóa học này');
        }
        if (userRole === 'admin') {
            return course;
        }
        if (userRole === 'tutor') {
            const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
            if (tutor && tutor.tutor_id === course.tutor_id) {
                return course;
            }
        }
        if (Number(course.price) <= 0) {
            return course;
        }
        const hasPaidAccess = await course_repository_1.courseRepository.hasStudentCourseAccess(userId, courseId);
        if (!hasPaidAccess) {
            throw new lessonSummary_types_1.CourseServiceError(403, 'Bạn cần đăng ký và thanh toán khóa học này để xem tóm tắt bài học hoặc làm bài tập theo bài.');
        }
        return course;
    },
    // CourseLesson methods
    async addLesson(userId, courseId, lessonData, uploadedFile) {
        const { course } = await this.verifyTutorCourseOwnership(userId, courseId);
        const title = typeof lessonData.title === 'string' ? lessonData.title.trim() : '';
        const videoUrl = typeof lessonData.video_url === 'string' ? lessonData.video_url.trim() : '';
        if (!title || !videoUrl) {
            throw new lessonSummary_types_1.CourseServiceError(400, 'Tiêu đề bài học và đường dẫn video là bắt buộc');
        }
        const tempFile = toTempMediaFile(uploadedFile);
        const shouldAutoSummarize = parseBooleanFlag(lessonData.auto_summarize) || Boolean(tempFile);
        const durationSeconds = lessonData.duration_seconds !== undefined && Number.isFinite(Number(lessonData.duration_seconds))
            ? Number(lessonData.duration_seconds)
            : undefined;
        const approvalStatus = course.type === 'video' ? 'pending' : 'approved';
        const created = await course_repository_1.courseRepository.addLesson({
            course_id: courseId,
            title,
            description: typeof lessonData.description === 'string' ? lessonData.description.trim() : undefined,
            video_url: videoUrl,
            order_index: lessonData.order_index ? Number(lessonData.order_index) : undefined,
            approval_status: approvalStatus,
            summary_status: shouldAutoSummarize ? 'processing' : 'none',
            summary_error: null
        });
        if (shouldAutoSummarize) {
            dispatchBackgroundLessonSummary({
                lessonId: created.lesson_id,
                title: created.title,
                videoUrl: created.video_url,
                tempFile,
                durationSeconds,
                expectedVideoUrl: created.video_url
            });
        }
        (0, advisorIndexer_service_1.markDirty)('course', courseId);
        return toPublicLessonView(created);
    },
    async updateLesson(userId, courseId, lessonId, lessonData, uploadedFile) {
        const { course } = await this.verifyTutorCourseOwnership(userId, courseId);
        const existingLesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);
        const tempFile = toTempMediaFile(uploadedFile);
        const shouldAutoSummarize = parseBooleanFlag(lessonData.auto_summarize) || Boolean(tempFile);
        const durationSeconds = lessonData.duration_seconds !== undefined && Number.isFinite(Number(lessonData.duration_seconds))
            ? Number(lessonData.duration_seconds)
            : undefined;
        const nextVideoUrl = lessonData.video_url !== undefined ? String(lessonData.video_url).trim() : undefined;
        if (nextVideoUrl !== undefined && !nextVideoUrl) {
            throw new lessonSummary_types_1.CourseServiceError(400, 'Đường dẫn video bài học không được để trống');
        }
        const videoUrlChanged = nextVideoUrl !== undefined && nextVideoUrl !== (existingLesson.video_url || '');
        const needsReapproval = course.type === 'video' &&
            (videoUrlChanged || Boolean(tempFile) || existingLesson.approval_status === 'rejected');
        const shouldResetOldSummary = (videoUrlChanged || Boolean(tempFile)) && !shouldAutoSummarize;
        const updated = await course_repository_1.courseRepository.updateLesson(lessonId, {
            ...(lessonData.title !== undefined ? { title: String(lessonData.title).trim() } : {}),
            ...(lessonData.description !== undefined
                ? { description: String(lessonData.description).trim() }
                : {}),
            ...(nextVideoUrl !== undefined ? { video_url: nextVideoUrl } : {}),
            ...(lessonData.order_index !== undefined
                ? { order_index: Number(lessonData.order_index) }
                : {}),
            ...(needsReapproval
                ? {
                    approval_status: 'pending',
                    rejection_reason: null,
                    reviewed_by: null,
                    reviewed_at: null
                }
                : {}),
            ...(shouldAutoSummarize
                ? { summary_status: 'processing', summary_error: null }
                : shouldResetOldSummary
                    ? {
                        summary_status: 'none',
                        ai_summary: null,
                        transcript: null,
                        summary_error: null,
                        summary_model: null,
                        summary_updated_at: null
                    }
                    : {})
        });
        if (needsReapproval) {
            await syncVideoCoursePublishEligibility(courseId);
        }
        if (shouldAutoSummarize) {
            dispatchBackgroundLessonSummary({
                lessonId: updated.lesson_id,
                title: updated.title || existingLesson.title,
                videoUrl: updated.video_url || existingLesson.video_url,
                tempFile,
                durationSeconds,
                expectedVideoUrl: updated.video_url
            });
        }
        (0, advisorIndexer_service_1.markDirty)('course', courseId);
        return toPublicLessonView(updated);
    },
    async deleteLesson(userId, courseId, lessonId) {
        await this.verifyTutorCourseOwnership(userId, courseId);
        await this.verifyLessonBelongsToCourse(courseId, lessonId);
        const deletedLesson = await course_repository_1.courseRepository.deleteLesson(lessonId);
        await syncVideoCoursePublishEligibility(courseId);
        (0, advisorIndexer_service_1.markDirty)('course', courseId);
        return deletedLesson;
    },
    /**
     * [BE-SUM-02] Gia sư kích hoạt hoặc tạo lại tóm tắt AI chạy nền cho bài học.
     */
    async triggerLessonSummary(userId, courseId, lessonId, options) {
        await this.verifyTutorCourseOwnership(userId, courseId);
        const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);
        const resolvedVideoUrl = options?.videoUrl?.trim() || lesson.video_url?.trim() || '';
        const tempFile = toTempMediaFile(options?.uploadedFile);
        if (!resolvedVideoUrl && !tempFile) {
            throw new lessonSummary_types_1.CourseServiceError(400, 'Bài học chưa có đường dẫn video hoặc tệp media để tóm tắt.');
        }
        await course_repository_1.courseRepository.updateLessonSummary(lessonId, {
            summary_status: 'processing',
            summary_error: null
        });
        dispatchBackgroundLessonSummary({
            lessonId,
            title: lesson.title,
            videoUrl: resolvedVideoUrl || undefined,
            tempFile,
            durationSeconds: options?.durationSeconds,
            expectedVideoUrl: lesson.video_url
        });
        return {
            lesson_id: lessonId,
            course_id: courseId,
            summary_status: 'processing'
        };
    },
    /**
     * [BE-SUM-02] Gia sư chỉnh sửa nội dung ai_summary / transcript cho bài giảng.
     */
    async updateLessonSummary(userId, courseId, lessonId, payload) {
        await this.verifyTutorCourseOwnership(userId, courseId);
        const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);
        const existingSummary = lesson.ai_summary ?? null;
        const normalized = normalizeManualSummaryPayload(payload, existingSummary);
        const updatedAt = new Date();
        const updated = await course_repository_1.courseRepository.updateLessonSummary(lessonId, {
            ...(normalized.ai_summary !== undefined ? { ai_summary: normalized.ai_summary } : {}),
            ...(normalized.transcript !== undefined ? { transcript: normalized.transcript } : {}),
            summary_status: 'completed',
            summary_error: null,
            summary_updated_at: updatedAt
        });
        const parsedSummary = updated.ai_summary ?? null;
        return {
            lesson_id: updated.lesson_id,
            course_id: updated.course_id,
            title: updated.title,
            summary_status: updated.summary_status,
            has_ai_summary: Boolean(parsedSummary),
            ai_summary: parsedSummary,
            transcript: updated.transcript ?? null,
            summary_error: updated.summary_error ?? null,
            summary_model: updated.summary_model ?? null,
            summary_updated_at: updated.summary_updated_at ?? null
        };
    },
    /**
     * [BE-SUM-02] Lấy chi tiết tóm tắt AI & transcript cho người có quyền hợp lệ.
     */
    async getLessonSummary(userId, userRole, courseId, lessonId) {
        const course = await this.verifyCourseAccessForUser(userId, userRole, courseId);
        const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);
        let isModeratorOrOwner = userRole === 'admin';
        if (!isModeratorOrOwner && userRole === 'tutor') {
            const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
            isModeratorOrOwner = Boolean(tutor && tutor.tutor_id === course.tutor_id);
        }
        if (!isModeratorOrOwner && lesson.approval_status && lesson.approval_status !== 'approved') {
            throw new lessonSummary_types_1.CourseServiceError(403, 'Bài giảng video này chưa được Admin phê duyệt hoặc đang chờ cập nhật.');
        }
        const parsedSummary = lesson.ai_summary ?? null;
        return {
            lesson_id: lesson.lesson_id,
            course_id: lesson.course_id,
            title: lesson.title,
            summary_status: lesson.summary_status,
            has_ai_summary: Boolean(parsedSummary),
            ai_summary: parsedSummary,
            transcript: lesson.transcript ?? null,
            summary_error: lesson.summary_error ?? null,
            summary_model: lesson.summary_model ?? null,
            summary_updated_at: lesson.summary_updated_at ?? null
        };
    },
    async getCourseLessonProgress(userId, courseId) {
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course) {
            throw new lessonSummary_types_1.CourseServiceError(404, 'Không tìm thấy khóa học này');
        }
        const rawLessons = Array.isArray(course.lessons)
            ? course.lessons
            : [];
        const lessons = filterApprovedLessons(rawLessons);
        const student = await course_repository_1.courseRepository.findStudentProfileByUserId(userId);
        if (!student) {
            return {
                ...computeVideoCourseProgressSummary(lessons, new Set()),
                lesson_progress_map: {}
            };
        }
        const details = await course_repository_1.courseRepository.getLessonProgressDetailsForCourse(student.student_id, courseId);
        const progressMap = {};
        const completedIds = [];
        for (const row of details) {
            progressMap[row.lesson_id] = row;
            if (row.is_completed) {
                completedIds.push(row.lesson_id);
            }
        }
        return {
            ...computeVideoCourseProgressSummary(lessons, new Set(completedIds)),
            lesson_progress_map: progressMap
        };
    },
    async recordLessonWatchProgress(userId, userRole, courseId, lessonId, payload) {
        await this.verifyCourseAccessForUser(userId, userRole, courseId);
        const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);
        if (lesson.approval_status && lesson.approval_status !== 'approved') {
            throw new lessonSummary_types_1.CourseServiceError(403, 'Bài giảng video này chưa được Admin phê duyệt nên chưa thể lưu tiến độ.');
        }
        const student = await course_repository_1.courseRepository.findStudentProfileByUserId(userId);
        if (!student) {
            throw new lessonSummary_types_1.CourseServiceError(403, 'Chỉ tài khoản học viên mới có thể lưu tiến độ bài học');
        }
        const existing = await course_repository_1.courseRepository.findLessonProgressByStudentAndLesson(student.student_id, lessonId);
        const metrics = computeLessonWatchProgressMetrics({
            currentWatchedSeconds: existing?.watched_seconds ?? 0,
            currentDurationSeconds: existing?.video_duration_seconds ?? 0,
            currentProgressPercent: existing?.video_progress_percent ?? 0,
            currentVideoQualified: existing?.video_qualified ?? false,
            reportedWatchedSeconds: payload.watchedSeconds,
            reportedDurationSeconds: payload.durationSeconds,
            quizPassed: existing?.quiz_passed ?? false
        });
        const saved = await course_repository_1.courseRepository.upsertLessonWatchProgress(student.student_id, lessonId, {
            watched_seconds: metrics.watched_seconds,
            video_duration_seconds: metrics.video_duration_seconds,
            video_progress_percent: metrics.video_progress_percent,
            video_qualified: metrics.video_qualified,
            is_completed: metrics.is_completed,
            completed_at: metrics.is_completed ? (existing?.completed_at ?? new Date()) : null
        });
        const progressSummary = await this.getCourseLessonProgress(userId, courseId);
        return {
            lesson_progress: saved,
            ...progressSummary
        };
    },
    async updateLessonProgress(_userId, _userRole, _courseId, _lessonId, _isCompleted) {
        throw new lessonSummary_types_1.CourseServiceError(400, 'Hệ thống không còn hỗ trợ đánh dấu hoàn thành thủ công. Học viên cần xem tối thiểu 80% thời lượng video và làm bài Quiz đạt điểm tối thiểu.');
    },
    // List all courses with filtering
    async listCourses(query) {
        const filters = {
            type: query.type,
            subject: query.subject,
            level: query.level,
            min_price: query.min_price ? Number(query.min_price) : undefined,
            max_price: query.max_price ? Number(query.max_price) : undefined,
            tutor_id: query.tutor_id,
            status: 'published',
            is_public_api: true,
            search: query.search,
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10
        };
        const { data, count } = await course_repository_1.courseRepository.findAll(filters);
        return { data, total: count, page: filters.page, limit: filters.limit };
    },
    // List courses for a specific tutor
    async listMyCourses(userId, query) {
        const tutor = await tutor_repository_1.tutorRepository.findByUserId(userId);
        if (!tutor) {
            throw new Error('Hồ sơ gia sư không tồn tại');
        }
        const filters = {
            type: query.type,
            subject: query.subject,
            level: query.level,
            min_price: query.min_price ? Number(query.min_price) : undefined,
            max_price: query.max_price ? Number(query.max_price) : undefined,
            tutor_id: tutor.tutor_id,
            status: query.status,
            exclude_archived: !query.status,
            search: query.search,
            page: Number(query.page) || 1,
            limit: Math.min(Math.max(Number(query.limit) || 100, 1), 200)
        };
        const { data, count } = await course_repository_1.courseRepository.findAll(filters);
        return { data, total: count, page: filters.page, limit: filters.limit };
    },
    // Get detailed course by id (áp dụng ẩn bài chưa duyệt & che video_url theo quyền người xem)
    async getCourseDetail(courseId, viewer) {
        const course = await course_repository_1.courseRepository.findById(courseId);
        if (!course)
            return null;
        let isModeratorOrOwner = viewer?.role === 'admin';
        if (!isModeratorOrOwner && viewer?.userId && viewer?.role === 'tutor') {
            const tutor = await tutor_repository_1.tutorRepository.findByUserId(viewer.userId);
            isModeratorOrOwner = Boolean(tutor && tutor.tutor_id === course.tutor_id);
        }
        let visibilityOptions;
        if (isModeratorOrOwner) {
            visibilityOptions = {
                includeUnapproved: true,
                canViewApprovedVideoUrl: true,
                canViewUnapprovedVideoUrl: true
            };
        }
        else {
            const isFreeCourse = Number(course.price) <= 0;
            const hasPaidAccess = viewer?.userId
                ? await course_repository_1.courseRepository.hasStudentCourseAccess(viewer.userId, courseId)
                : false;
            if (isFreeCourse || hasPaidAccess) {
                visibilityOptions = {
                    includeUnapproved: true,
                    canViewApprovedVideoUrl: true,
                    canViewUnapprovedVideoUrl: false
                };
            }
            else {
                visibilityOptions = {
                    includeUnapproved: false,
                    canViewApprovedVideoUrl: false,
                    canViewUnapprovedVideoUrl: false
                };
            }
        }
        // Tài liệu khóa trả phí: chỉ người có quyền xem nội dung mới nhận được link tải
        const canViewMaterials = isModeratorOrOwner || visibilityOptions.canViewApprovedVideoUrl;
        return {
            ...course,
            documents: canViewMaterials ? course.documents : hideDocumentFileUrls(course.documents),
            lessons: (0, course_repository_1.sanitizeCourseLessonsForListing)(course.lessons, visibilityOptions)
        };
    },
    /** Quyền xem tài liệu/nội dung khóa học: Admin, gia sư chủ khóa, khóa miễn phí, hoặc học viên đã có quyền học. */
    async canViewCourseMaterials(courseId, viewer) {
        const course = await prisma_1.prisma.course.findUnique({
            where: { course_id: courseId },
            select: { tutor_id: true, price: true }
        });
        if (!course)
            return null;
        if (viewer?.role === 'admin')
            return true;
        if (viewer?.userId && viewer.role === 'tutor') {
            const tutor = await tutor_repository_1.tutorRepository.findByUserId(viewer.userId);
            if (tutor && tutor.tutor_id === course.tutor_id)
                return true;
        }
        if (Number(course.price) <= 0)
            return true;
        return viewer?.userId ? course_repository_1.courseRepository.hasStudentCourseAccess(viewer.userId, courseId) : false;
    },
    // Generate teaching sessions
    generateSessions(inputOrStartDate, schedulesArg, totalSessionsArg, durationMinutesArg, scheduleTimeArg, maxStudentsArg, courseIdArg) {
        if (typeof inputOrStartDate === 'object' && !(inputOrStartDate instanceof Date)) {
            return generateSessions(inputOrStartDate);
        }
        return generateSessions(inputOrStartDate, schedulesArg ?? [], totalSessionsArg ?? 0, durationMinutesArg, scheduleTimeArg, maxStudentsArg, courseIdArg);
    },
    // Calculate course progress
    async calculateCourseProgress(courseId, studentId) {
        return calculateCourseProgress(courseId, studentId);
    }
};
/**
 * Tính phần trăm tiến độ học thật của học sinh trong khóa học
 * Công thức: (buổi đã học / tổng số buổi) * 100
 * @param courseId ID của khóa học
 * @param studentId ID của học sinh (tùy chọn)
 * @returns Tỷ lệ phần trăm tiến độ hoàn thành (0 - 100)
 */
exports.LESSON_VIDEO_QUALIFY_PERCENT = 80;
function computeLessonWatchProgressMetrics(params) {
    const safeCurrentWatched = Number.isFinite(params.currentWatchedSeconds)
        ? Math.max(0, Math.floor(params.currentWatchedSeconds))
        : 0;
    const safeCurrentDuration = Number.isFinite(params.currentDurationSeconds)
        ? Math.max(0, Math.floor(params.currentDurationSeconds))
        : 0;
    const safeReportedWatched = Number.isFinite(params.reportedWatchedSeconds)
        ? Math.max(0, Math.floor(params.reportedWatchedSeconds))
        : 0;
    const safeReportedDuration = Number.isFinite(params.reportedDurationSeconds)
        ? Math.max(0, Math.floor(params.reportedDurationSeconds))
        : 0;
    const durationSeconds = Math.max(safeCurrentDuration, safeReportedDuration);
    const rawWatched = Math.max(safeCurrentWatched, safeReportedWatched);
    const watchedSeconds = durationSeconds > 0 ? Math.min(durationSeconds, rawWatched) : rawWatched;
    const computedPercent = durationSeconds > 0
        ? Math.min(100, Math.round((watchedSeconds / durationSeconds) * 10000) / 100)
        : 0;
    const priorPercent = Number.isFinite(params.currentProgressPercent)
        ? Math.max(0, Number(params.currentProgressPercent))
        : 0;
    const videoProgressPercent = params.currentVideoQualified
        ? Math.max(exports.LESSON_VIDEO_QUALIFY_PERCENT, priorPercent, computedPercent)
        : Math.max(priorPercent, computedPercent);
    const videoQualified = Boolean(params.currentVideoQualified ||
        (durationSeconds > 0 && videoProgressPercent >= exports.LESSON_VIDEO_QUALIFY_PERCENT));
    return {
        watched_seconds: watchedSeconds,
        video_duration_seconds: durationSeconds,
        video_progress_percent: videoProgressPercent,
        video_qualified: videoQualified,
        is_completed: Boolean(videoQualified && params.quizPassed)
    };
}
function computeVideoCourseProgressSummary(lessons, completedLessonIds) {
    const completedInCourse = lessons
        .filter((lesson) => completedLessonIds.has(lesson.lesson_id))
        .map((lesson) => lesson.lesson_id);
    const totalLessons = lessons.length;
    const completedLessons = completedInCourse.length;
    const progress = totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 10000) / 100 : 0;
    return {
        completed_lesson_ids: completedInCourse,
        total_lessons: totalLessons,
        completed_lessons: completedLessons,
        progress
    };
}
async function calculateCourseProgress(courseId, studentId) {
    if (!courseId)
        return 0;
    // 1. Nếu có studentId và prisma.booking hỗ trợ findFirst, kiểm tra đơn đăng ký hợp lệ
    if (studentId && prisma_1.prisma?.booking?.findFirst) {
        const booking = await prisma_1.prisma.booking.findFirst({
            where: {
                course_id: courseId,
                student_id: studentId,
                status: { in: ['confirmed', 'completed'] }
            }
        });
        if (!booking) {
            return 0; // Học sinh chưa đăng ký hoặc booking chưa hợp lệ
        }
    }
    // 2. Lấy danh sách các buổi học của khóa học từ course_schedules
    const sessions = await prisma_1.prisma.courseSchedule.findMany({
        where: { course_id: courseId }
    });
    const totalSessions = Array.isArray(sessions) ? sessions.length : 0;
    // 3. Xử lý trường hợp khóa học 0 buổi (tránh lỗi chia cho 0 -> NaN)
    if (totalSessions === 0) {
        return 0;
    }
    // 4. Đếm số buổi đã học (status = 'completed')
    const completedSessions = sessions.filter((s) => s.status === 'completed').length;
    if (completedSessions === 0) {
        return 0;
    }
    // 5. Tính theo công thức (buổi đã học / tổng số buổi) * 100
    const progress = (completedSessions / totalSessions) * 100;
    return Math.round(progress * 100) / 100;
}
