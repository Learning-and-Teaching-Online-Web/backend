import type { AttendanceStatus, Prisma, SessionAttendance } from '@prisma/client';
import {
  attendanceRepository,
  type ScheduleAttendanceContext
} from '../repositories/attendance.repository';
import type {
  AttendanceAccessLogItem,
  AttendanceTrackingResult
} from '../types/classroom.types';

export const LATE_GRACE_MINUTES = 15;
const LATE_GRACE_MS = LATE_GRACE_MINUTES * 60 * 1000;

export class AttendanceError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode: number = 400) {
    super(message);
    this.name = 'AttendanceError';
    this.statusCode = statusCode;
  }
}

export function parseAccessLogs(raw: Prisma.JsonValue | null): AttendanceAccessLogItem[] {
  if (!Array.isArray(raw)) {
    return [];
  }

  const logs: AttendanceAccessLogItem[] = [];
  for (const item of raw) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }
    const record = item as Record<string, unknown>;
    if (typeof record.joined_at !== 'string') {
      continue;
    }

    const leftAt = typeof record.left_at === 'string' ? record.left_at : null;
    const durationSeconds =
      typeof record.duration_seconds === 'number' && Number.isFinite(record.duration_seconds)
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

function computeElapsedSeconds(startIso: string, end: Date): number {
  const startMs = new Date(startIso).getTime();
  if (!Number.isFinite(startMs)) return 0;
  return Math.max(0, Math.floor((end.getTime() - startMs) / 1000));
}

function sumLogDurations(logs: AttendanceAccessLogItem[]): number {
  return logs.reduce((sum, item) => sum + Math.max(0, Math.floor(item.duration_seconds)), 0);
}

function determineInitialStatus(scheduleStartTime: Date, joinedAt: Date): AttendanceStatus {
  return joinedAt.getTime() > scheduleStartTime.getTime() + LATE_GRACE_MS ? 'late' : 'present';
}

function mapToTrackingResult(
  record: SessionAttendance,
  logs: AttendanceAccessLogItem[]
): AttendanceTrackingResult {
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

async function validateStudentSessionContext(
  scheduleId: string,
  userId: string
): Promise<{
  schedule: ScheduleAttendanceContext;
  student: { student_id: string; user_id: string };
}> {
  if (!scheduleId || scheduleId.trim() === '') {
    throw new AttendanceError('Mã buổi học (scheduleId) là bắt buộc', 400);
  }
  if (!userId || userId.trim() === '') {
    throw new AttendanceError('Mã người dùng (userId) là bắt buộc', 401);
  }

  const schedule = await attendanceRepository.findScheduleContext(scheduleId.trim());
  if (!schedule) {
    throw new AttendanceError('Không tìm thấy lịch học này', 404);
  }

  if (schedule.status === 'cancelled' || schedule.status === 'completed') {
    throw new AttendanceError(
      'Buổi học đã kết thúc hoặc bị hủy, không thể ghi nhận điểm danh',
      400
    );
  }

  const student = await attendanceRepository.findStudentProfileByUserId(userId.trim());
  if (!student) {
    throw new AttendanceError('Học sinh chưa tạo hồ sơ học viên', 403);
  }

  const validBooking = await attendanceRepository.findValidBookingForStudent(
    student.student_id,
    schedule.course_id
  );
  if (!validBooking) {
    throw new AttendanceError('Học sinh chưa mua hoặc chưa thanh toán khóa học', 403);
  }

  return { schedule, student };
}

export const attendanceService = {
  /**
   * [BE-ATT-01] Ghi nhận mốc giờ vào phòng học Jitsi của học sinh.
   * - Lần đầu: gán first_joined_at, join_count = 1, tự xác định present/late (trễ > 15 phút).
   * - Vào lại / 2 tab: giữ nguyên first_joined_at & status ban đầu, đóng phiên cũ theo last_seen_at nếu còn mở.
   */
  async recordJoin(
    scheduleId: string,
    userId: string,
    now: Date = new Date()
  ): Promise<AttendanceTrackingResult> {
    const { schedule, student } = await validateStudentSessionContext(scheduleId, userId);
    const existing = await attendanceRepository.findByScheduleAndStudent(
      schedule.schedule_id,
      student.student_id
    );

    if (!existing) {
      const initialStatus = determineInitialStatus(schedule.start_time, now);
      const initialLogs: AttendanceAccessLogItem[] = [
        {
          joined_at: now.toISOString(),
          left_at: null,
          duration_seconds: 0
        }
      ];

      const created = await attendanceRepository.create({
        schedule_id: schedule.schedule_id,
        student_id: student.student_id,
        status: initialStatus,
        first_joined_at: now,
        last_seen_at: now,
        total_duration_seconds: 0,
        join_count: 1,
        access_logs: initialLogs as unknown as Prisma.InputJsonValue
      });

      return mapToTrackingResult(created, initialLogs);
    }

    const logs = parseAccessLogs(existing.access_logs);
    let updatedLastLeftAt = existing.last_left_at;

    // Nếu học viên rớt mạng / đóng tab đột ngột khiến phiên trước vẫn mở, đóng theo last_seen_at
    const lastLog = logs.length > 0 ? logs[logs.length - 1] : null;
    if (lastLog && lastLog.left_at === null) {
      const fallbackCloseDate = existing.last_seen_at ?? new Date(lastLog.joined_at);
      const closeDate =
        fallbackCloseDate.getTime() <= now.getTime() ? fallbackCloseDate : now;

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
        : determineInitialStatus(schedule.start_time, firstJoinedAt);

    const totalDuration = sumLogDurations(logs);

    const updated = await attendanceRepository.update(existing.attendance_id, {
      status: resolvedStatus,
      first_joined_at: firstJoinedAt,
      last_left_at: updatedLastLeftAt,
      last_seen_at: now,
      total_duration_seconds: totalDuration,
      join_count: existing.join_count + 1,
      access_logs: logs as unknown as Prisma.InputJsonValue
    });

    return mapToTrackingResult(updated, logs);
  },

  /**
   * [BE-ATT-01] Cập nhật last_seen_at và cộng dồn thời gian học định kỳ khi đang trong phòng Jitsi.
   */
  async recordHeartbeat(
    scheduleId: string,
    userId: string,
    now: Date = new Date()
  ): Promise<AttendanceTrackingResult> {
    const { schedule, student } = await validateStudentSessionContext(scheduleId, userId);
    const existing = await attendanceRepository.findByScheduleAndStudent(
      schedule.schedule_id,
      student.student_id
    );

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

    const updated = await attendanceRepository.update(existing.attendance_id, {
      last_seen_at: now,
      total_duration_seconds: totalDuration,
      access_logs: logs as unknown as Prisma.InputJsonValue
    });

    return mapToTrackingResult(updated, logs);
  },

  /**
   * [BE-ATT-01] Đóng phiên hiện tại khi học sinh rời phòng họp (Jitsi leave / nút thoát / pagehide).
   */
  async recordLeave(
    scheduleId: string,
    userId: string,
    now: Date = new Date()
  ): Promise<AttendanceTrackingResult> {
    const { schedule, student } = await validateStudentSessionContext(scheduleId, userId);
    const existing = await attendanceRepository.findByScheduleAndStudent(
      schedule.schedule_id,
      student.student_id
    );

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

    const updated = await attendanceRepository.update(existing.attendance_id, {
      last_left_at: now,
      last_seen_at: now,
      total_duration_seconds: totalDuration,
      access_logs: logs as unknown as Prisma.InputJsonValue
    });

    return mapToTrackingResult(updated, logs);
  }
};
