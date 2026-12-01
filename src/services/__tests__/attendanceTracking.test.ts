import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { SessionAttendance } from '@prisma/client';
import {
  attendanceRepository,
  type ScheduleAttendanceContext
} from '../../repositories/attendance.repository';
import { attendanceService, AttendanceError } from '../attendance.service';

vi.mock('../../repositories/attendance.repository', () => ({
  attendanceRepository: {
    findScheduleContext: vi.fn(),
    findStudentProfileByUserId: vi.fn(),
    findValidBookingForStudent: vi.fn(),
    findByScheduleAndStudent: vi.fn(),
    create: vi.fn(),
    update: vi.fn()
  }
}));

const MOCK_SCHEDULE_ID = 'sched-uuid-001';
const MOCK_COURSE_ID = 'course-uuid-001';
const MOCK_USER_ID = 'user-student-001';
const MOCK_STUDENT_ID = 'student-profile-001';
const SCHEDULE_START = new Date('2026-12-01T19:00:00.000Z');
const SCHEDULE_END = new Date('2026-12-01T20:30:00.000Z');

function makeSchedule(
  overrides: Partial<ScheduleAttendanceContext> = {}
): ScheduleAttendanceContext {
  return {
    schedule_id: MOCK_SCHEDULE_ID,
    course_id: MOCK_COURSE_ID,
    start_time: SCHEDULE_START,
    end_time: SCHEDULE_END,
    status: 'ongoing',
    ...overrides
  };
}

function makeAttendanceRecord(
  overrides: Partial<SessionAttendance> = {}
): SessionAttendance {
  return {
    attendance_id: 'att-uuid-001',
    schedule_id: MOCK_SCHEDULE_ID,
    student_id: MOCK_STUDENT_ID,
    marked_by_tutor_id: null,
    status: 'present',
    first_joined_at: SCHEDULE_START,
    last_left_at: null,
    last_seen_at: SCHEDULE_START,
    total_duration_seconds: 0,
    join_count: 1,
    access_logs: [
      {
        joined_at: SCHEDULE_START.toISOString(),
        left_at: null,
        duration_seconds: 0
      }
    ],
    is_manual_override: false,
    note: null,
    created_at: SCHEDULE_START,
    updated_at: SCHEDULE_START,
    ...overrides
  };
}

describe('attendanceService — Log giờ vào/ra & Heartbeat [BE-ATT-01]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(attendanceRepository.findScheduleContext).mockResolvedValue(makeSchedule());
    vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: MOCK_STUDENT_ID,
      user_id: MOCK_USER_ID
    });
    vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue({
      booking_id: 'booking-uuid-001'
    });
  });

  // =========================================================================
  // Test Case 1: Vào đúng giờ / vào sớm ➜ present, first_joined_at, join_count = 1
  // =========================================================================
  it('Test Case 1: Vào đúng giờ hoặc sớm ➜ Tạo bản ghi first_joined_at, join_count = 1, status = present', async () => {
    const joinTime = new Date('2026-12-01T18:55:00.000Z'); // Sớm 5 phút
    vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValue(null);
    vi.mocked(attendanceRepository.create).mockImplementation(async (data) =>
      makeAttendanceRecord({
        status: data.status,
        first_joined_at: data.first_joined_at,
        last_seen_at: data.last_seen_at,
        total_duration_seconds: data.total_duration_seconds,
        join_count: data.join_count,
        access_logs: data.access_logs as SessionAttendance['access_logs']
      })
    );

    const result = await attendanceService.recordJoin(MOCK_SCHEDULE_ID, MOCK_USER_ID, joinTime);

    expect(attendanceRepository.create).toHaveBeenCalledTimes(1);
    expect(result.status).toBe('present');
    expect(result.first_joined_at).toEqual(joinTime);
    expect(result.join_count).toBe(1);
    expect(result.access_logs).toEqual([
      {
        joined_at: joinTime.toISOString(),
        left_at: null,
        duration_seconds: 0
      }
    ]);
  });

  // =========================================================================
  // Test Case 2: Vào muộn quá 15 phút ➜ tự động gắn status = 'late'
  // =========================================================================
  it('Test Case 2: Vào sau start_time + 15 phút ➜ Tự động gắn status = late', async () => {
    const lateJoinTime = new Date('2026-12-01T19:16:00.000Z'); // Trễ 16 phút
    vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValue(null);
    vi.mocked(attendanceRepository.create).mockImplementation(async (data) =>
      makeAttendanceRecord({
        status: data.status,
        first_joined_at: data.first_joined_at,
        last_seen_at: data.last_seen_at,
        join_count: data.join_count,
        access_logs: data.access_logs as SessionAttendance['access_logs']
      })
    );

    const result = await attendanceService.recordJoin(MOCK_SCHEDULE_ID, MOCK_USER_ID, lateJoinTime);

    expect(result.status).toBe('late');
    expect(result.first_joined_at).toEqual(lateJoinTime);
    expect(result.join_count).toBe(1);
  });

  // =========================================================================
  // Test Case 3: Rớt mạng / vào lại nhiều lần ➜ giữ nguyên first_joined_at & đóng phiên cũ theo last_seen_at
  // =========================================================================
  it('Test Case 3: Vào lại lần 2 khi còn phiên mở ➜ Giữ nguyên first_joined_at & status, đóng phiên cũ theo last_seen_at và tăng join_count', async () => {
    const firstJoin = new Date('2026-12-01T19:02:00.000Z'); // Đúng giờ (present)
    const lastHeartbeat = new Date('2026-12-01T19:12:00.000Z'); // Học được 10 phút = 600s trước khi rớt mạng
    const reconnectTime = new Date('2026-12-01T19:25:00.000Z'); // Vào lại ở phút 25 (không được ghi đè thành late!)

    vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValue(
      makeAttendanceRecord({
        status: 'present',
        first_joined_at: firstJoin,
        last_left_at: null,
        last_seen_at: lastHeartbeat,
        total_duration_seconds: 600,
        join_count: 1,
        access_logs: [
          {
            joined_at: firstJoin.toISOString(),
            left_at: null,
            duration_seconds: 600
          }
        ]
      })
    );

    vi.mocked(attendanceRepository.update).mockImplementation(async (_id, data) =>
      makeAttendanceRecord({
        status: data.status ?? 'present',
        first_joined_at: data.first_joined_at ?? firstJoin,
        last_left_at: data.last_left_at ?? null,
        last_seen_at: data.last_seen_at ?? reconnectTime,
        total_duration_seconds: data.total_duration_seconds ?? 0,
        join_count: data.join_count ?? 2,
        access_logs: data.access_logs as SessionAttendance['access_logs']
      })
    );

    const result = await attendanceService.recordJoin(
      MOCK_SCHEDULE_ID,
      MOCK_USER_ID,
      reconnectTime
    );

    expect(result.first_joined_at).toEqual(firstJoin);
    expect(result.status).toBe('present');
    expect(result.join_count).toBe(2);
    expect(result.last_left_at).toEqual(lastHeartbeat);
    expect(result.total_duration_seconds).toBe(600);
    expect(result.access_logs).toEqual([
      {
        joined_at: firstJoin.toISOString(),
        left_at: lastHeartbeat.toISOString(),
        duration_seconds: 600
      },
      {
        joined_at: reconnectTime.toISOString(),
        left_at: null,
        duration_seconds: 0
      }
    ]);
  });

  // =========================================================================
  // Test Case 4: heartbeat & leave cập nhật last_seen_at, last_left_at và total_duration_seconds chính xác
  // =========================================================================
  it('Test Case 4: heartbeat cập nhật last_seen_at + thời lượng và leave đóng phiên cuối không cộng đúp', async () => {
    const joinTime = new Date('2026-12-01T19:00:00.000Z');
    const heartbeatTime = new Date('2026-12-01T19:05:00.000Z'); // +300s
    const leaveTime = new Date('2026-12-01T19:20:00.000Z'); // Tổng phiên = 1200s

    // Step 1: Heartbeat tại +5 phút
    vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValueOnce(
      makeAttendanceRecord({
        first_joined_at: joinTime,
        last_seen_at: joinTime,
        total_duration_seconds: 0,
        access_logs: [
          {
            joined_at: joinTime.toISOString(),
            left_at: null,
            duration_seconds: 0
          }
        ]
      })
    );
    vi.mocked(attendanceRepository.update).mockImplementationOnce(async (_id, data) =>
      makeAttendanceRecord({
        first_joined_at: joinTime,
        last_seen_at: data.last_seen_at ?? heartbeatTime,
        total_duration_seconds: data.total_duration_seconds ?? 300,
        access_logs: data.access_logs as SessionAttendance['access_logs']
      })
    );

    const hbResult = await attendanceService.recordHeartbeat(
      MOCK_SCHEDULE_ID,
      MOCK_USER_ID,
      heartbeatTime
    );
    expect(hbResult.last_seen_at).toEqual(heartbeatTime);
    expect(hbResult.total_duration_seconds).toBe(300);

    // Step 2: Leave tại +20 phút
    vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValueOnce(
      makeAttendanceRecord({
        first_joined_at: joinTime,
        last_seen_at: heartbeatTime,
        total_duration_seconds: 300,
        access_logs: [
          {
            joined_at: joinTime.toISOString(),
            left_at: null,
            duration_seconds: 300
          }
        ]
      })
    );
    vi.mocked(attendanceRepository.update).mockImplementationOnce(async (_id, data) =>
      makeAttendanceRecord({
        first_joined_at: joinTime,
        last_left_at: data.last_left_at ?? leaveTime,
        last_seen_at: data.last_seen_at ?? leaveTime,
        total_duration_seconds: data.total_duration_seconds ?? 1200,
        access_logs: data.access_logs as SessionAttendance['access_logs']
      })
    );

    const leaveResult = await attendanceService.recordLeave(
      MOCK_SCHEDULE_ID,
      MOCK_USER_ID,
      leaveTime
    );
    expect(leaveResult.last_left_at).toEqual(leaveTime);
    expect(leaveResult.total_duration_seconds).toBe(1200);
    expect(leaveResult.access_logs).toEqual([
      {
        joined_at: joinTime.toISOString(),
        left_at: leaveTime.toISOString(),
        duration_seconds: 1200
      }
    ]);
  });

  // =========================================================================
  // Test Case 5: Chặn sai quyền (403) / sai trạng thái buổi học (400) / 404
  // =========================================================================
  it('Test Case 5a: Học sinh chưa mua hoặc chưa thanh toán khóa học ➜ Ném lỗi 403', async () => {
    vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue(null);

    await expect(
      attendanceService.recordJoin(MOCK_SCHEDULE_ID, MOCK_USER_ID)
    ).rejects.toMatchObject<Partial<AttendanceError>>({
      statusCode: 403
    });

    expect(attendanceRepository.create).not.toHaveBeenCalled();
  });

  it('Test Case 5b: Buổi học đã cancelled hoặc completed ➜ Ném lỗi 400', async () => {
    vi.mocked(attendanceRepository.findScheduleContext).mockResolvedValue(
      makeSchedule({ status: 'completed' })
    );

    await expect(
      attendanceService.recordJoin(MOCK_SCHEDULE_ID, MOCK_USER_ID)
    ).rejects.toMatchObject<Partial<AttendanceError>>({
      statusCode: 400
    });

    vi.mocked(attendanceRepository.findScheduleContext).mockResolvedValue(
      makeSchedule({ status: 'cancelled' })
    );

    await expect(
      attendanceService.recordJoin(MOCK_SCHEDULE_ID, MOCK_USER_ID)
    ).rejects.toMatchObject<Partial<AttendanceError>>({
      statusCode: 400
    });
  });

  it('Test Case 5c: Buổi học không tồn tại ➜ Ném lỗi 404', async () => {
    vi.mocked(attendanceRepository.findScheduleContext).mockResolvedValue(null);

    await expect(
      attendanceService.recordJoin('missing-schedule', MOCK_USER_ID)
    ).rejects.toMatchObject<Partial<AttendanceError>>({
      statusCode: 404
    });
  });
});
