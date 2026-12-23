"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.attendanceService = exports.AttendanceError = exports.ACTIVE_PRESENCE_WINDOW_SECONDS = exports.LATE_GRACE_MINUTES = exports.VALID_ATTENDANCE_STATUSES = void 0;
exports.parseAccessLogs = parseAccessLogs;
exports.determineInitialStatus = determineInitialStatus;
exports.isStudentCurrentlyInRoom = isStudentCurrentlyInRoom;
const attendance_repository_1 = require("../repositories/attendance.repository");
const systemConfig_service_1 = require("./systemConfig.service");
exports.VALID_ATTENDANCE_STATUSES = [
    'present',
    'late',
    'absent',
    'excused'
];
exports.LATE_GRACE_MINUTES = 15;
exports.ACTIVE_PRESENCE_WINDOW_SECONDS = 90;
const ACTIVE_PRESENCE_WINDOW_MS = exports.ACTIVE_PRESENCE_WINDOW_SECONDS * 1000;
class AttendanceError extends Error {
    statusCode;
    constructor(message, statusCode = 400) {
        super(message);
        this.name = 'AttendanceError';
        this.statusCode = statusCode;
    }
}
exports.AttendanceError = AttendanceError;
function parseAccessLogs(raw) {
    if (!Array.isArray(raw)) {
        return [];
    }
    const logs = [];
    for (const item of raw) {
        if (typeof item !== 'object' || item === null || Array.isArray(item)) {
            continue;
        }
        const record = item;
        if (typeof record.joined_at !== 'string') {
            continue;
        }
        const leftAt = typeof record.left_at === 'string' ? record.left_at : null;
        const durationSeconds = typeof record.duration_seconds === 'number' && Number.isFinite(record.duration_seconds)
            ? Math.max(0, Math.floor(record.duration_seconds))
            : 0;
        logs.push({
            joined_at: record.joined_at,
            left_at: leftAt,
            duration_seconds: durationSeconds
        });
    }
    return logs;
}
function computeElapsedSeconds(startIso, end) {
    const startMs = new Date(startIso).getTime();
    if (!Number.isFinite(startMs))
        return 0;
    return Math.max(0, Math.floor((end.getTime() - startMs) / 1000));
}
function sumLogDurations(logs) {
    return logs.reduce((sum, item) => sum + Math.max(0, Math.floor(item.duration_seconds)), 0);
}
function determineInitialStatus(scheduleStartTime, joinedAt, lateGraceMinutes = exports.LATE_GRACE_MINUTES) {
    const lateGraceMs = lateGraceMinutes * 60 * 1000;
    return joinedAt.getTime() > scheduleStartTime.getTime() + lateGraceMs ? 'late' : 'present';
}
function mapToTrackingResult(record, logs) {
    return {
        attendance_id: record.attendance_id,
        schedule_id: record.schedule_id,
        student_id: record.student_id,
        status: record.status,
        first_joined_at: record.first_joined_at,
        last_left_at: record.last_left_at,
        last_seen_at: record.last_seen_at,
        total_duration_seconds: record.total_duration_seconds,
        join_count: record.join_count,
        access_logs: logs,
        is_manual_override: record.is_manual_override,
        note: record.note
    };
}
/**
 * Xác định học viên có đang thực sự ở trong phòng học trực tuyến tại mốc `now` hay không
 * dựa trên phiên chưa đóng (`left_at === null`) và heartbeat gần nhất trong cửa sổ 90 giây.
 */
function isStudentCurrentlyInRoom(record, now = new Date()) {
    if (!record)
        return false;
    const logs = parseAccessLogs(record.access_logs);
    const hasOpenSession = logs.some((item) => item.left_at === null);
    if (!hasOpenSession)
        return false;
    const lastActivity = record.last_seen_at ?? record.first_joined_at;
    if (!lastActivity)
        return false;
    const elapsedMs = now.getTime() - lastActivity.getTime();
    return elapsedMs <= ACTIVE_PRESENCE_WINDOW_MS;
}
function mapToStudentDetailItem(scheduleId, student, record, now = new Date()) {
    if (!record) {
        return {
            attendance_id: null,
            schedule_id: scheduleId,
            student_id: student.student_id,
            student_code: student.student_code ?? null,
            student_name: student.full_name,
            student_avatar: student.avatar_url,
            status: 'absent',
            first_joined_at: null,
            last_left_at: null,
            last_seen_at: null,
            total_duration_seconds: 0,
            join_count: 0,
            access_logs: [],
            is_manual_override: false,
            marked_by_tutor_id: null,
            note: null,
            is_currently_in_room: false
        };
    }
    const logs = parseAccessLogs(record.access_logs);
    return {
        attendance_id: record.attendance_id,
        schedule_id: record.schedule_id,
        student_id: record.student_id,
        student_code: student.student_code ?? null,
        student_name: student.full_name,
        student_avatar: student.avatar_url,
        status: record.status,
        first_joined_at: record.first_joined_at,
        last_left_at: record.last_left_at,
        last_seen_at: record.last_seen_at,
        total_duration_seconds: record.total_duration_seconds,
        join_count: record.join_count,
        access_logs: logs,
        is_manual_override: record.is_manual_override,
        marked_by_tutor_id: record.marked_by_tutor_id,
        note: record.note,
        is_currently_in_room: isStudentCurrentlyInRoom(record, now)
    };
}
async function validateStudentSessionContext(scheduleId, userId) {
    if (!scheduleId || scheduleId.trim() === '') {
        throw new AttendanceError('Mã buổi học (scheduleId) là bắt buộc', 400);
    }
    if (!userId || userId.trim() === '') {
        throw new AttendanceError('Mã người dùng (userId) là bắt buộc', 401);
    }
    const schedule = await attendance_repository_1.attendanceRepository.findScheduleContext(scheduleId.trim());
    if (!schedule) {
        throw new AttendanceError('Không tìm thấy lịch học này', 404);
    }
    if (schedule.status === 'cancelled' || schedule.status === 'completed') {
        throw new AttendanceError('Buổi học đã kết thúc hoặc bị hủy, không thể ghi nhận điểm danh', 400);
    }
    const student = await attendance_repository_1.attendanceRepository.findStudentProfileByUserId(userId.trim());
    if (!student) {
        throw new AttendanceError('Học sinh chưa tạo hồ sơ học viên', 403);
    }
    const validBooking = await attendance_repository_1.attendanceRepository.findValidBookingForStudent(student.student_id, schedule.course_id);
    if (!validBooking) {
        throw new AttendanceError('Học sinh chưa mua hoặc chưa thanh toán khóa học', 403);
    }
    return { schedule, student };
}
async function verifyTutorScheduleOwnership(scheduleId, userId, actionDeniedMessage) {
    const schedule = await attendance_repository_1.attendanceRepository.findScheduleWithCourseDetails(scheduleId.trim());
    if (!schedule) {
        throw new AttendanceError('Không tìm thấy lịch học này', 404);
    }
    const tutor = await attendance_repository_1.attendanceRepository.findTutorProfileByUserId(userId);
    if (!tutor) {
        throw new AttendanceError('Hồ sơ gia sư không tồn tại', 403);
    }
    if (schedule.course.tutor_id !== tutor.tutor_id) {
        throw new AttendanceError(actionDeniedMessage, 403);
    }
    return { schedule, tutor };
}
exports.attendanceService = {
    /**
     * [BE-ATT-01] Ghi nhận mốc giờ vào phòng học Jitsi của học sinh.
     * - Lần đầu: gán first_joined_at, join_count = 1, tự xác định present/late (trễ > 15 phút).
     * - Vào lại / 2 tab: giữ nguyên first_joined_at & status ban đầu, đóng phiên cũ theo last_seen_at nếu còn mở.
     */
    async recordJoin(scheduleId, userId, now = new Date()) {
        const { schedule, student } = await validateStudentSessionContext(scheduleId, userId);
        const policy = await (0, systemConfig_service_1.getPolicySettings)();
        const existing = await attendance_repository_1.attendanceRepository.findByScheduleAndStudent(schedule.schedule_id, student.student_id);
        if (!existing) {
            const initialStatus = determineInitialStatus(schedule.start_time, now, policy.attendanceLateGraceMinutes);
            const initialLogs = [
                {
                    joined_at: now.toISOString(),
                    left_at: null,
                    duration_seconds: 0
                }
            ];
            const created = await attendance_repository_1.attendanceRepository.create({
                schedule_id: schedule.schedule_id,
                student_id: student.student_id,
                status: initialStatus,
                first_joined_at: now,
                last_seen_at: now,
                total_duration_seconds: 0,
                join_count: 1,
                access_logs: initialLogs
            });
            return mapToTrackingResult(created, initialLogs);
        }
        const logs = parseAccessLogs(existing.access_logs);
        let updatedLastLeftAt = existing.last_left_at;
        // Nếu học viên rớt mạng / đóng tab đột ngột khiến phiên trước vẫn mở, đóng theo last_seen_at
        const lastLog = logs.length > 0 ? logs[logs.length - 1] : null;
        if (lastLog && lastLog.left_at === null) {
            const fallbackCloseDate = existing.last_seen_at ?? new Date(lastLog.joined_at);
            const closeDate = fallbackCloseDate.getTime() <= now.getTime() ? fallbackCloseDate : now;
            lastLog.left_at = closeDate.toISOString();
            lastLog.duration_seconds = computeElapsedSeconds(lastLog.joined_at, closeDate);
            updatedLastLeftAt = closeDate;
        }
        logs.push({
            joined_at: now.toISOString(),
            left_at: null,
            duration_seconds: 0
        });
        const firstJoinedAt = existing.first_joined_at ?? now;
        const resolvedStatus = existing.first_joined_at
            ? existing.status
            : existing.is_manual_override
                ? existing.status
                : determineInitialStatus(schedule.start_time, firstJoinedAt, policy.attendanceLateGraceMinutes);
        const totalDuration = sumLogDurations(logs);
        const updated = await attendance_repository_1.attendanceRepository.update(existing.attendance_id, {
            status: resolvedStatus,
            first_joined_at: firstJoinedAt,
            last_left_at: updatedLastLeftAt,
            last_seen_at: now,
            total_duration_seconds: totalDuration,
            join_count: existing.join_count + 1,
            access_logs: logs
        });
        return mapToTrackingResult(updated, logs);
    },
    /**
     * [BE-ATT-01] Cập nhật last_seen_at và cộng dồn thời gian học định kỳ khi đang trong phòng Jitsi.
     */
    async recordHeartbeat(scheduleId, userId, now = new Date()) {
        const { schedule, student } = await validateStudentSessionContext(scheduleId, userId);
        const existing = await attendance_repository_1.attendanceRepository.findByScheduleAndStudent(schedule.schedule_id, student.student_id);
        if (!existing) {
            throw new AttendanceError('Chưa có lượt vào phòng học để cập nhật heartbeat', 400);
        }
        const logs = parseAccessLogs(existing.access_logs);
        const openLog = [...logs].reverse().find((item) => item.left_at === null);
        if (!openLog) {
            throw new AttendanceError('Không có phiên học đang mở để cập nhật heartbeat', 400);
        }
        openLog.duration_seconds = computeElapsedSeconds(openLog.joined_at, now);
        const totalDuration = sumLogDurations(logs);
        const updated = await attendance_repository_1.attendanceRepository.update(existing.attendance_id, {
            last_seen_at: now,
            total_duration_seconds: totalDuration,
            access_logs: logs
        });
        return mapToTrackingResult(updated, logs);
    },
    /**
     * [BE-ATT-01] Đóng phiên hiện tại khi học sinh rời phòng họp (Jitsi leave / nút thoát / pagehide).
     */
    async recordLeave(scheduleId, userId, now = new Date()) {
        const { schedule, student } = await validateStudentSessionContext(scheduleId, userId);
        const existing = await attendance_repository_1.attendanceRepository.findByScheduleAndStudent(schedule.schedule_id, student.student_id);
        if (!existing) {
            throw new AttendanceError('Chưa ghi nhận lượt vào phòng học của học viên', 400);
        }
        const logs = parseAccessLogs(existing.access_logs);
        const openLog = [...logs].reverse().find((item) => item.left_at === null);
        // Nếu phiên cuối đã được đóng trước đó, trả về idempotent không làm sai lệch duration
        if (!openLog) {
            return mapToTrackingResult(existing, logs);
        }
        openLog.left_at = now.toISOString();
        openLog.duration_seconds = computeElapsedSeconds(openLog.joined_at, now);
        const totalDuration = sumLogDurations(logs);
        const updated = await attendance_repository_1.attendanceRepository.update(existing.attendance_id, {
            last_left_at: now,
            last_seen_at: now,
            total_duration_seconds: totalDuration,
            access_logs: logs
        });
        return mapToTrackingResult(updated, logs);
    },
    /**
     * [BE-ATT-02] Khi buổi học kết thúc (completed):
     * - Đóng các phiên học vẫn đang mở theo last_seen_at (hoặc now) và tính lại tổng thời lượng.
     * - Tự động tạo bản ghi status = 'absent' cho học viên đã thanh toán nhưng chưa từng vào lớp.
     */
    async finalizeSessionAttendance(scheduleId, courseId, now = new Date()) {
        const [existingAttendances, enrolledStudents] = await Promise.all([
            attendance_repository_1.attendanceRepository.findAllBySchedule(scheduleId),
            attendance_repository_1.attendanceRepository.findEnrolledStudentsForCourse(courseId)
        ]);
        const attendanceByStudent = new Map();
        for (const record of existingAttendances) {
            attendanceByStudent.set(record.student_id, record);
            const logs = parseAccessLogs(record.access_logs);
            const openLog = [...logs].reverse().find((item) => item.left_at === null);
            if (openLog) {
                const candidateClose = record.last_seen_at ?? now;
                const closeDate = candidateClose.getTime() <= now.getTime() ? candidateClose : now;
                openLog.left_at = closeDate.toISOString();
                openLog.duration_seconds = computeElapsedSeconds(openLog.joined_at, closeDate);
                const totalDuration = sumLogDurations(logs);
                await attendance_repository_1.attendanceRepository.update(record.attendance_id, {
                    last_left_at: closeDate,
                    last_seen_at: closeDate,
                    total_duration_seconds: totalDuration,
                    access_logs: logs
                });
            }
        }
        for (const student of enrolledStudents) {
            if (!attendanceByStudent.has(student.student_id)) {
                await attendance_repository_1.attendanceRepository.create({
                    schedule_id: scheduleId,
                    student_id: student.student_id,
                    status: 'absent',
                    first_joined_at: null,
                    last_left_at: null,
                    last_seen_at: null,
                    total_duration_seconds: 0,
                    join_count: 0,
                    access_logs: []
                });
            }
        }
    },
    /**
     * Kiểm tra nếu tất cả buổi dạy của khóa học đã completed và đủ số buổi total_sessions
     * thì tự động chuyển Booking (paid + confirmed) sang completed để học viên được đánh giá khóa học.
     */
    async checkAndCompleteCourseBookings(courseId) {
        const summary = await attendance_repository_1.attendanceRepository.findCourseSessionSummary(courseId);
        const hasCompletedAllActive = summary.completed_count > 0 && summary.active_remaining_count === 0;
        const meetsTotalSessions = summary.total_sessions <= 0 || summary.completed_count >= summary.total_sessions;
        if (!hasCompletedAllActive || !meetsTotalSessions) {
            return false;
        }
        await attendance_repository_1.attendanceRepository.markCourseBookingsCompleted(courseId);
        return true;
    },
    /**
     * [BE-ATT-02] Xem danh sách/chi tiết log điểm danh buổi học:
     * - Gia sư sở hữu khóa học: xem toàn bộ học viên đã đăng ký.
     * - Học viên đã thanh toán khóa học: chỉ xem log điểm danh của chính mình.
     */
    async getSessionAttendance(scheduleId, userId, userRole) {
        if (!scheduleId || scheduleId.trim() === '') {
            throw new AttendanceError('Mã buổi học (scheduleId) là bắt buộc', 400);
        }
        if (!userId || !userRole) {
            throw new AttendanceError('Thông tin xác thực người dùng không hợp lệ', 401);
        }
        const schedule = await attendance_repository_1.attendanceRepository.findScheduleWithCourseDetails(scheduleId.trim());
        if (!schedule) {
            throw new AttendanceError('Không tìm thấy lịch học này', 404);
        }
        const [enrolledStudents, existingAttendances] = await Promise.all([
            attendance_repository_1.attendanceRepository.findEnrolledStudentsForCourse(schedule.course_id),
            attendance_repository_1.attendanceRepository.findAllBySchedule(schedule.schedule_id)
        ]);
        const attendanceByStudent = new Map();
        for (const record of existingAttendances) {
            attendanceByStudent.set(record.student_id, record);
        }
        if (userRole === 'tutor') {
            const tutor = await attendance_repository_1.attendanceRepository.findTutorProfileByUserId(userId);
            if (!tutor) {
                throw new AttendanceError('Hồ sơ gia sư không tồn tại', 403);
            }
            if (schedule.course.tutor_id !== tutor.tutor_id) {
                throw new AttendanceError('Bạn không có quyền xem điểm danh buổi học này (không phải gia sư của khóa học)', 403);
            }
            const students = enrolledStudents.map((student) => mapToStudentDetailItem(schedule.schedule_id, student, attendanceByStudent.get(student.student_id)));
            return {
                schedule_id: schedule.schedule_id,
                course_id: schedule.course_id,
                course_title: schedule.course.title,
                session_number: schedule.session_number,
                session_title: schedule.title,
                session_status: schedule.status,
                start_time: schedule.start_time,
                end_time: schedule.end_time,
                students
            };
        }
        if (userRole === 'student') {
            const student = await attendance_repository_1.attendanceRepository.findStudentProfileByUserId(userId);
            if (!student) {
                throw new AttendanceError('Học sinh chưa tạo hồ sơ học viên', 403);
            }
            const enrolledSelf = enrolledStudents.find((s) => s.student_id === student.student_id);
            if (!enrolledSelf) {
                const validBooking = await attendance_repository_1.attendanceRepository.findValidBookingForStudent(student.student_id, schedule.course_id);
                if (!validBooking) {
                    throw new AttendanceError('Học sinh chưa mua hoặc chưa thanh toán khóa học', 403);
                }
            }
            const selfInfo = enrolledSelf ?? {
                student_id: student.student_id,
                user_id: student.user_id,
                student_code: student.student_code ?? null,
                full_name: student.full_name || 'Học viên',
                avatar_url: student.avatar_url
            };
            return {
                schedule_id: schedule.schedule_id,
                course_id: schedule.course_id,
                course_title: schedule.course.title,
                session_number: schedule.session_number,
                session_title: schedule.title,
                session_status: schedule.status,
                start_time: schedule.start_time,
                end_time: schedule.end_time,
                students: [
                    mapToStudentDetailItem(schedule.schedule_id, selfInfo, attendanceByStudent.get(student.student_id))
                ]
            };
        }
        throw new AttendanceError('Vai trò người dùng không có quyền xem điểm danh', 403);
    },
    /**
     * [BE-ATT-02] Gia sư duyệt/sửa tay trạng thái điểm danh mà vẫn giữ nguyên log giờ vào/ra gốc.
     */
    async overrideAttendanceStatus(input) {
        if (!input.scheduleId || input.scheduleId.trim() === '') {
            throw new AttendanceError('Mã buổi học (scheduleId) là bắt buộc', 400);
        }
        if (!input.studentId || input.studentId.trim() === '') {
            throw new AttendanceError('Mã học viên (studentId) là bắt buộc', 400);
        }
        if (!input.tutorUserId) {
            throw new AttendanceError('Thông tin xác thực người dùng không hợp lệ', 401);
        }
        if (input.tutorRole !== 'tutor') {
            throw new AttendanceError('Chỉ gia sư mới có quyền chỉnh sửa trạng thái điểm danh', 403);
        }
        if (!exports.VALID_ATTENDANCE_STATUSES.includes(input.status)) {
            throw new AttendanceError('Trạng thái điểm danh không hợp lệ (chỉ chấp nhận: present, late, absent, excused)', 400);
        }
        const { schedule, tutor } = await verifyTutorScheduleOwnership(input.scheduleId, input.tutorUserId, 'Bạn không có quyền chỉnh sửa điểm danh buổi học này (không phải gia sư của khóa học)');
        const trimmedStudentId = input.studentId.trim();
        const enrolledStudents = await attendance_repository_1.attendanceRepository.findEnrolledStudentsForCourse(schedule.course_id);
        const enrolledStudent = enrolledStudents.find((s) => s.student_id === trimmedStudentId);
        if (!enrolledStudent) {
            const validBooking = await attendance_repository_1.attendanceRepository.findValidBookingForStudent(trimmedStudentId, schedule.course_id);
            if (!validBooking) {
                throw new AttendanceError('Học viên không thuộc danh sách đăng ký hợp lệ của khóa học', 404);
            }
        }
        const trimmedNote = typeof input.note === 'string' && input.note.trim() !== '' ? input.note.trim() : null;
        const existing = await attendance_repository_1.attendanceRepository.findByScheduleAndStudent(schedule.schedule_id, trimmedStudentId);
        const saved = existing
            ? await attendance_repository_1.attendanceRepository.update(existing.attendance_id, {
                status: input.status,
                is_manual_override: true,
                marked_by_tutor_id: tutor.tutor_id,
                note: trimmedNote
            })
            : await attendance_repository_1.attendanceRepository.create({
                schedule_id: schedule.schedule_id,
                student_id: trimmedStudentId,
                status: input.status,
                first_joined_at: null,
                last_left_at: null,
                last_seen_at: null,
                total_duration_seconds: 0,
                join_count: 0,
                access_logs: [],
                is_manual_override: true,
                marked_by_tutor_id: tutor.tutor_id,
                note: trimmedNote
            });
        const studentInfo = enrolledStudent ?? {
            student_id: trimmedStudentId,
            user_id: '',
            student_code: null,
            full_name: 'Học viên',
            avatar_url: null
        };
        return mapToStudentDetailItem(schedule.schedule_id, studentInfo, saved);
    },
    /**
     * [BE-ATT-03] Gia sư điểm danh trực tiếp ngay trong phòng học tại thời điểm bất kỳ:
     * Ghi nhận trạng thái 'present' cho các học viên đang thực sự ở trong phòng (heartbeat còn tươi),
     * giữ nguyên các học viên chưa vào để cuối buổi chốt tự động nếu vẫn vắng, và không làm mất log vào/ra.
     */
    async recordTutorRollCall(scheduleId, tutorUserId, tutorRole, now = new Date()) {
        if (!scheduleId || scheduleId.trim() === '') {
            throw new AttendanceError('Mã buổi học (scheduleId) là bắt buộc', 400);
        }
        if (!tutorUserId) {
            throw new AttendanceError('Thông tin xác thực người dùng không hợp lệ', 401);
        }
        if (tutorRole !== 'tutor') {
            throw new AttendanceError('Chỉ gia sư mới có quyền điểm danh trong phòng học', 403);
        }
        const { schedule, tutor } = await verifyTutorScheduleOwnership(scheduleId, tutorUserId, 'Bạn không có quyền điểm danh buổi học này (không phải gia sư của khóa học)');
        if (schedule.status === 'cancelled' || schedule.status === 'completed') {
            throw new AttendanceError('Buổi học đã kết thúc hoặc bị hủy, không thể điểm danh trực tiếp', 400);
        }
        const [enrolledStudents, existingAttendances] = await Promise.all([
            attendance_repository_1.attendanceRepository.findEnrolledStudentsForCourse(schedule.course_id),
            attendance_repository_1.attendanceRepository.findAllBySchedule(schedule.schedule_id)
        ]);
        const attendanceByStudent = new Map();
        for (const record of existingAttendances) {
            attendanceByStudent.set(record.student_id, record);
        }
        const presentStudentIds = [];
        const absentStudentIds = [];
        for (const student of enrolledStudents) {
            const existing = attendanceByStudent.get(student.student_id);
            const isInRoom = Boolean(existing && isStudentCurrentlyInRoom(existing, now));
            if (isInRoom && existing) {
                presentStudentIds.push(student.student_id);
                const updated = await attendance_repository_1.attendanceRepository.update(existing.attendance_id, {
                    status: 'present',
                    marked_by_tutor_id: tutor.tutor_id
                });
                attendanceByStudent.set(student.student_id, updated);
                continue;
            }
            // Giữ nguyên trạng thái Có phép (excused) nếu gia sư đã duyệt trước đó
            if (existing?.status === 'excused') {
                continue;
            }
            absentStudentIds.push(student.student_id);
            if (existing) {
                const updated = await attendance_repository_1.attendanceRepository.update(existing.attendance_id, {
                    status: 'absent',
                    marked_by_tutor_id: tutor.tutor_id
                });
                attendanceByStudent.set(student.student_id, updated);
            }
            else {
                const created = await attendance_repository_1.attendanceRepository.create({
                    schedule_id: schedule.schedule_id,
                    student_id: student.student_id,
                    status: 'absent',
                    first_joined_at: null,
                    last_left_at: null,
                    last_seen_at: null,
                    total_duration_seconds: 0,
                    join_count: 0,
                    access_logs: [],
                    is_manual_override: false,
                    marked_by_tutor_id: tutor.tutor_id
                });
                attendanceByStudent.set(student.student_id, created);
            }
        }
        const students = enrolledStudents.map((student) => mapToStudentDetailItem(schedule.schedule_id, student, attendanceByStudent.get(student.student_id), now));
        return {
            schedule_id: schedule.schedule_id,
            checked_at: now,
            present_student_ids: presentStudentIds,
            absent_student_ids: absentStudentIds,
            present_count: presentStudentIds.length,
            absent_count: absentStudentIds.length,
            total_enrolled: enrolledStudents.length,
            overview: {
                schedule_id: schedule.schedule_id,
                course_id: schedule.course_id,
                course_title: schedule.course.title,
                session_number: schedule.session_number,
                session_title: schedule.title,
                session_status: schedule.status,
                start_time: schedule.start_time,
                end_time: schedule.end_time,
                students
            }
        };
    },
    /**
     * Lấy toàn bộ trạng thái điểm danh các buổi học đã hoàn thành (completed) của học viên trong 1 khóa học.
     */
    async getMyCourseAttendance(courseId, userId, userRole) {
        if (!courseId || courseId.trim() === '') {
            throw new AttendanceError('Thiếu mã khóa học (courseId)', 400);
        }
        if (!userId) {
            throw new AttendanceError('Thông tin xác thực người dùng không hợp lệ', 401);
        }
        if (userRole !== 'student') {
            throw new AttendanceError('Chỉ học viên mới có thể xem lịch sử điểm danh cá nhân của khóa học', 403);
        }
        const course = await attendance_repository_1.attendanceRepository.findCourseWithSchedulesByCourseId(courseId.trim());
        if (!course) {
            throw new AttendanceError('Không tìm thấy khóa học này', 404);
        }
        const student = await attendance_repository_1.attendanceRepository.findStudentProfileByUserId(userId);
        if (!student) {
            throw new AttendanceError('Học sinh chưa tạo hồ sơ học viên', 403);
        }
        const validBooking = await attendance_repository_1.attendanceRepository.findValidBookingForStudent(student.student_id, course.course_id);
        if (!validBooking) {
            throw new AttendanceError('Học sinh chưa mua hoặc chưa thanh toán khóa học', 403);
        }
        const completedSchedules = course.schedules.filter((s) => s.status === 'completed');
        const attendances = {};
        if (completedSchedules.length === 0) {
            return {
                course_id: course.course_id,
                attendances
            };
        }
        const records = await attendance_repository_1.attendanceRepository.findByStudentAndScheduleIds(student.student_id, completedSchedules.map((s) => s.schedule_id));
        const recordBySchedule = new Map();
        for (const record of records) {
            recordBySchedule.set(record.schedule_id, record);
        }
        for (const schedule of completedSchedules) {
            const record = recordBySchedule.get(schedule.schedule_id);
            attendances[schedule.schedule_id] = record
                ? {
                    schedule_id: schedule.schedule_id,
                    status: record.status,
                    first_joined_at: record.first_joined_at,
                    last_left_at: record.last_left_at,
                    total_duration_seconds: record.total_duration_seconds,
                    is_manual_override: record.is_manual_override,
                    note: record.note
                }
                : {
                    schedule_id: schedule.schedule_id,
                    status: 'absent',
                    first_joined_at: null,
                    last_left_at: null,
                    total_duration_seconds: 0,
                    is_manual_override: false,
                    note: null
                };
        }
        return {
            course_id: course.course_id,
            attendances
        };
    }
};
