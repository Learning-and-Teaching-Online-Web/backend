import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { Response } from 'express';
import type { SessionAttendance } from '@prisma/client';
import type { AuthenticatedRequest } from '../../middlewares/auth.middleware';

// Mock Prisma & attendanceRepository hoàn toàn độc lập, không chạm DB thật
const { mockCourseScheduleFindUnique, mockCourseScheduleUpdate, mockTutorProfileFindUnique } =
  vi.hoisted(() => ({
    mockCourseScheduleFindUnique: vi.fn(),
    mockCourseScheduleUpdate: vi.fn(),
    mockTutorProfileFindUnique: vi.fn()
  }));

vi.mock('../../config/prisma', () => ({
  prisma: {
    courseSchedule: {
      findUnique: mockCourseScheduleFindUnique,
      update: mockCourseScheduleUpdate
    },
    tutorProfile: {
      findUnique: mockTutorProfileFindUnique
    }
  }
}));

vi.mock('../../repositories/attendance.repository', () => ({
  attendanceRepository: {
    findScheduleContext: vi.fn(),
    findScheduleWithCourseDetails: vi.fn(),
    findTutorProfileByUserId: vi.fn(),
    findStudentProfileByUserId: vi.fn(),
    findValidBookingForStudent: vi.fn(),
    findEnrolledStudentsForCourse: vi.fn(),
    findByScheduleAndStudent: vi.fn(),
    findAllBySchedule: vi.fn(),
    create: vi.fn(),
    update: vi.fn(),
    findCourseSessionSummary: vi.fn(),
    markCourseBookingsCompleted: vi.fn()
  }
}));

import {
  attendanceRepository,
  type EnrolledStudentInfo,
  type ScheduleAttendanceWithCourse
} from '../../repositories/attendance.repository';
import { classroomController } from '../classroom.controller';
import {
  attendanceService,
  isStudentCurrentlyInRoom
} from '../../services/attendance.service';
import type {
  RollCallAttendanceResult,
  SessionAttendanceOverview,
  StudentAttendanceDetailItem
} from '../../types/classroom.types';

interface ApiJsonPayload<T> {
  success: boolean;
  message?: string;
  data?: T;
  error?: string;
}

type MockRes<T> = Response & {
  _status: number;
  _json: ApiJsonPayload<T>;
};

function createMockResponse<T>(): MockRes<T> {
  const res = {
    _status: 0,
    _json: { success: false } as ApiJsonPayload<T>
  } as unknown as MockRes<T>;

  res.status = vi.fn().mockImplementation((code: number) => {
    res._status = code;
    return res;
  }) as unknown as MockRes<T>['status'];

  res.json = vi.fn().mockImplementation((payload: ApiJsonPayload<T>) => {
    res._json = payload;
    return res;
  }) as unknown as MockRes<T>['json'];

  return res;
}

const SCHEDULE_ID = 'sched-group-001';
const COURSE_ID = 'course-group-001';
const TUTOR_USER_ID = 'user-tutor-owner';
const TUTOR_ID = 'tutor-owner-001';
const OTHER_TUTOR_USER_ID = 'user-tutor-other';
const OTHER_TUTOR_ID = 'tutor-other-002';

const STUDENT_1: EnrolledStudentInfo = {
  student_id: 'student-1',
  user_id: 'user-student-1',
  student_code: 'HV100001',
  full_name: 'Nguyễn Văn A',
  avatar_url: null
};
const STUDENT_2: EnrolledStudentInfo = {
  student_id: 'student-2',
  user_id: 'user-student-2',
  student_code: 'HV100002',
  full_name: 'Trần Thị B',
  avatar_url: null
};
const STUDENT_3: EnrolledStudentInfo = {
  student_id: 'student-3',
  user_id: 'user-student-3',
  student_code: 'HV100003',
  full_name: 'Lê Văn C',
  avatar_url: null
};

const START_TIME = new Date('2026-12-01T02:00:00.000Z');
const END_TIME = new Date('2026-12-01T03:30:00.000Z');

const MOCK_SCHEDULE_DETAILS: ScheduleAttendanceWithCourse = {
  schedule_id: SCHEDULE_ID,
  course_id: COURSE_ID,
  session_number: 1,
  title: 'Buổi 1: Ôn tập Hàm số',
  start_time: START_TIME,
  end_time: END_TIME,
  status: 'ongoing',
  course: {
    course_id: COURSE_ID,
    tutor_id: TUTOR_ID,
    title: 'Toán 12 Nâng Cao'
  }
};

function makeAttendanceRow(
  studentId: string,
  overrides: Partial<SessionAttendance> = {}
): SessionAttendance {
  return {
    attendance_id: `att-${studentId}`,
    schedule_id: SCHEDULE_ID,
    student_id: studentId,
    marked_by_tutor_id: null,
    status: 'present',
    first_joined_at: START_TIME,
    last_left_at: null,
    last_seen_at: START_TIME,
    total_duration_seconds: 0,
    join_count: 1,
    access_logs: [],
    is_manual_override: false,
    note: null,
    created_at: START_TIME,
    updated_at: START_TIME,
    ...overrides
  };
}

describe('Attendance Review, Finalize & Ownership Security [BE-ATT-02]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(attendanceRepository.findScheduleWithCourseDetails).mockResolvedValue(
      MOCK_SCHEDULE_DETAILS
    );
    vi.mocked(attendanceRepository.findTutorProfileByUserId).mockResolvedValue({
      tutor_id: TUTOR_ID,
      user_id: TUTOR_USER_ID
    });
    vi.mocked(attendanceRepository.findEnrolledStudentsForCourse).mockResolvedValue([
      STUDENT_1,
      STUDENT_2,
      STUDENT_3
    ]);
    vi.mocked(attendanceRepository.findCourseSessionSummary).mockResolvedValue({
      total_sessions: 8,
      completed_count: 2,
      active_remaining_count: 6
    });
    vi.mocked(attendanceRepository.markCourseBookingsCompleted).mockResolvedValue(1);
  });

  // =========================================================================
  // Test Case 1: Lớp nhóm 3 học viên & Chốt completed
  // =========================================================================
  it('Test Case 1: Kết thúc buổi học (completed) tự đóng phiên mở & chốt absent cho học viên không vào; GET trả đủ 3 học viên', async () => {
    const s1Join = new Date('2026-12-01T02:00:00.000Z');
    const s1Leave = new Date('2026-12-01T03:15:00.000Z'); // 4500s
    const s2Join = new Date('2026-12-01T02:20:00.000Z'); // Muộn -> late
    const s2LastSeen = new Date('2026-12-01T03:05:00.000Z'); // Phiên treo chưa leave: 2700s

    const s1Row = makeAttendanceRow(STUDENT_1.student_id, {
      status: 'present',
      first_joined_at: s1Join,
      last_left_at: s1Leave,
      last_seen_at: s1Leave,
      total_duration_seconds: 4500,
      join_count: 1,
      access_logs: [
        { joined_at: s1Join.toISOString(), left_at: s1Leave.toISOString(), duration_seconds: 4500 }
      ]
    });

    const s2OpenRow = makeAttendanceRow(STUDENT_2.student_id, {
      status: 'late',
      first_joined_at: s2Join,
      last_left_at: null,
      last_seen_at: s2LastSeen,
      total_duration_seconds: 2700,
      join_count: 1,
      access_logs: [{ joined_at: s2Join.toISOString(), left_at: null, duration_seconds: 2700 }]
    });

    // Mô phỏng store DB trong bộ nhớ cho 1 luồng complete -> GET
    const dbRows: SessionAttendance[] = [s1Row, s2OpenRow];

    mockCourseScheduleFindUnique.mockResolvedValue({
      schedule_id: SCHEDULE_ID,
      course_id: COURSE_ID,
      status: 'ongoing',
      course: { course_id: COURSE_ID, tutor_id: TUTOR_ID, title: 'Toán 12 Nâng Cao' }
    });
    mockTutorProfileFindUnique.mockResolvedValue({
      tutor_id: TUTOR_ID,
      user_id: TUTOR_USER_ID
    });
    mockCourseScheduleUpdate.mockResolvedValue({
      schedule_id: SCHEDULE_ID,
      course_id: COURSE_ID,
      status: 'completed'
    });

    vi.mocked(attendanceRepository.findAllBySchedule).mockImplementation(async () => [...dbRows]);
    vi.mocked(attendanceRepository.update).mockImplementation(async (id, data) => {
      const target = dbRows.find((r) => r.attendance_id === id);
      if (!target) throw new Error('Not found');
      Object.assign(target, data);
      return target;
    });
    vi.mocked(attendanceRepository.create).mockImplementation(async (data) => {
      const created = makeAttendanceRow(data.student_id, {
        status: data.status,
        first_joined_at: data.first_joined_at ?? null,
        last_left_at: data.last_left_at ?? null,
        last_seen_at: data.last_seen_at ?? null,
        total_duration_seconds: data.total_duration_seconds,
        join_count: data.join_count,
        access_logs: data.access_logs as SessionAttendance['access_logs']
      });
      dbRows.push(created);
      return created;
    });

    // Bước 1: Gia sư bấm Kết thúc buổi học -> ongoing -> completed
    const completeReq = {
      user: { id: TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID },
      body: { status: 'completed' }
    } as unknown as AuthenticatedRequest;
    const completeRes = createMockResponse<{ new_status: string }>();

    await classroomController.updateStatus(completeReq, completeRes);
    expect(completeRes._status).toBe(200);
    expect(completeRes._json.data?.new_status).toBe('completed');

    // HV2 được đóng phiên theo last_seen_at, HV3 tự động được tạo record absent
    expect(dbRows).toHaveLength(3);
    const finalizedS2 = dbRows.find((r) => r.student_id === STUDENT_2.student_id);
    expect(finalizedS2?.last_left_at).toEqual(s2LastSeen);
    expect(finalizedS2?.total_duration_seconds).toBe(2700);

    const finalizedS3 = dbRows.find((r) => r.student_id === STUDENT_3.student_id);
    expect(finalizedS3?.status).toBe('absent');
    expect(finalizedS3?.first_joined_at).toBeNull();
    expect(finalizedS3?.join_count).toBe(0);

    // Bước 2: Gia sư gọi GET /api/classroom/:scheduleId/attendance -> nhận đủ 3 học viên
    const getReq = {
      user: { id: TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID }
    } as unknown as AuthenticatedRequest;
    const getRes = createMockResponse<SessionAttendanceOverview>();

    await classroomController.getAttendance(getReq, getRes);
    expect(getRes._status).toBe(200);
    expect(getRes._json.data?.students).toHaveLength(3);
    expect(getRes._json.data?.students.map((s) => s.status)).toEqual([
      'present',
      'late',
      'absent'
    ]);
    expect(getRes._json.data?.students[0].total_duration_seconds).toBe(4500);
    expect(getRes._json.data?.students[1].total_duration_seconds).toBe(2700);
  });

  // =========================================================================
  // Test Case 2: Gia sư chỉnh tay không làm mất log giờ vào/ra gốc
  // =========================================================================
  it('Test Case 2: Gia sư PATCH đổi từ late sang present kèm ghi chú ➜ giữ nguyên first_joined_at, last_left_at, access_logs gốc', async () => {
    const originalJoin = new Date('2026-12-01T19:20:00.000Z');
    const originalLeave = new Date('2026-12-01T20:30:00.000Z');
    const originalLogs = [
      {
        joined_at: originalJoin.toISOString(),
        left_at: originalLeave.toISOString(),
        duration_seconds: 4200
      }
    ];

    const existingRow = makeAttendanceRow(STUDENT_2.student_id, {
      status: 'late',
      first_joined_at: originalJoin,
      last_left_at: originalLeave,
      last_seen_at: originalLeave,
      total_duration_seconds: 4200,
      join_count: 1,
      access_logs: originalLogs
    });

    vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValue(existingRow);
    vi.mocked(attendanceRepository.update).mockImplementation(async (_id, data) => ({
      ...existingRow,
      status: data.status ?? existingRow.status,
      is_manual_override: data.is_manual_override ?? existingRow.is_manual_override,
      marked_by_tutor_id: data.marked_by_tutor_id ?? existingRow.marked_by_tutor_id,
      note: data.note !== undefined ? data.note : existingRow.note
    }));

    const patchReq = {
      user: { id: TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID, studentId: STUDENT_2.student_id },
      body: {
        status: 'present',
        note: 'Học viên có xin phép vào trễ do kẹt xe'
      }
    } as unknown as AuthenticatedRequest;
    const patchRes = createMockResponse<StudentAttendanceDetailItem>();

    await classroomController.overrideAttendance(patchReq, patchRes);

    expect(patchRes._status).toBe(200);
    expect(patchRes._json.success).toBe(true);
    expect(patchRes._json.data?.status).toBe('present');
    expect(patchRes._json.data?.is_manual_override).toBe(true);
    expect(patchRes._json.data?.marked_by_tutor_id).toBe(TUTOR_ID);
    expect(patchRes._json.data?.note).toBe('Học viên có xin phép vào trễ do kẹt xe');

    // Kiểm tra log gốc phải còn nguyên vẹn
    expect(patchRes._json.data?.first_joined_at).toEqual(originalJoin);
    expect(patchRes._json.data?.last_left_at).toEqual(originalLeave);
    expect(patchRes._json.data?.total_duration_seconds).toBe(4200);
    expect(patchRes._json.data?.access_logs).toEqual(originalLogs);

    // Đảm bảo lệnh update không ghi đè vào các trường timing/log
    expect(attendanceRepository.update).toHaveBeenCalledWith(existingRow.attendance_id, {
      status: 'present',
      is_manual_override: true,
      marked_by_tutor_id: TUTOR_ID,
      note: 'Học viên có xin phép vào trễ do kẹt xe'
    });
  });

  // =========================================================================
  // Test Case 3: Bảo mật 403 Forbidden
  // =========================================================================
  it('Test Case 3a: Học viên cố gọi PATCH sửa điểm danh ➜ bị chặn 403 Forbidden', async () => {
    const req = {
      user: { id: STUDENT_1.user_id, role: 'student' },
      params: { scheduleId: SCHEDULE_ID, studentId: STUDENT_1.student_id },
      body: { status: 'present' }
    } as unknown as AuthenticatedRequest;
    const res = createMockResponse<StudentAttendanceDetailItem>();

    await classroomController.overrideAttendance(req, res);

    expect(res._status).toBe(403);
    expect(res._json.success).toBe(false);
    expect(attendanceRepository.update).not.toHaveBeenCalled();
  });

  it('Test Case 3b: Học viên gọi GET attendance chỉ xem được log của chính mình (ẩn các học viên khác)', async () => {
    vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: STUDENT_1.student_id,
      user_id: STUDENT_1.user_id,
      student_code: STUDENT_1.student_code ?? null,
      full_name: STUDENT_1.full_name,
      avatar_url: null
    });
    vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([
      makeAttendanceRow(STUDENT_1.student_id, { status: 'present' }),
      makeAttendanceRow(STUDENT_2.student_id, { status: 'late' })
    ]);

    const req = {
      user: { id: STUDENT_1.user_id, role: 'student' },
      params: { scheduleId: SCHEDULE_ID }
    } as unknown as AuthenticatedRequest;
    const res = createMockResponse<SessionAttendanceOverview>();

    await classroomController.getAttendance(req, res);

    expect(res._status).toBe(200);
    expect(res._json.data?.students).toHaveLength(1);
    expect(res._json.data?.students[0].student_id).toBe(STUDENT_1.student_id);
  });

  it('Test Case 3c: Học viên chưa mua khóa học cố xem GET attendance ➜ bị chặn 403 Forbidden', async () => {
    vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: 'outsider-student-id',
      user_id: 'user-outsider',
      student_code: null,
      full_name: 'Người Ngoài',
      avatar_url: null
    });
    vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue(null);
    vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([]);

    const req = {
      user: { id: 'user-outsider', role: 'student' },
      params: { scheduleId: SCHEDULE_ID }
    } as unknown as AuthenticatedRequest;
    const res = createMockResponse<SessionAttendanceOverview>();

    await classroomController.getAttendance(req, res);

    expect(res._status).toBe(403);
    expect(res._json.success).toBe(false);
  });

  it('Test Case 3d: Gia sư khác (không sở hữu khóa học) xem hoặc sửa điểm danh ➜ bị chặn 403 Forbidden', async () => {
    vi.mocked(attendanceRepository.findTutorProfileByUserId).mockResolvedValue({
      tutor_id: OTHER_TUTOR_ID,
      user_id: OTHER_TUTOR_USER_ID
    });

    const getReq = {
      user: { id: OTHER_TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID }
    } as unknown as AuthenticatedRequest;
    const getRes = createMockResponse<SessionAttendanceOverview>();

    await classroomController.getAttendance(getReq, getRes);
    expect(getRes._status).toBe(403);

    const patchReq = {
      user: { id: OTHER_TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID, studentId: STUDENT_1.student_id },
      body: { status: 'excused' }
    } as unknown as AuthenticatedRequest;
    const patchRes = createMockResponse<StudentAttendanceDetailItem>();

    await classroomController.overrideAttendance(patchReq, patchRes);
    expect(patchRes._status).toBe(403);
  });

  // =========================================================================
  // Auto-complete Course Bookings khi kết thúc đủ toàn bộ số buổi dạy
  // =========================================================================
  it('Chưa đủ số buổi completed (2/8 buổi) ➜ course_completed = false và KHÔNG chuyển Booking sang completed', async () => {
    mockCourseScheduleFindUnique.mockResolvedValue({
      schedule_id: SCHEDULE_ID,
      course_id: COURSE_ID,
      status: 'ongoing',
      course: { course_id: COURSE_ID, tutor_id: TUTOR_ID, title: 'Toán 12 Nâng Cao' }
    });
    mockTutorProfileFindUnique.mockResolvedValue({
      tutor_id: TUTOR_ID,
      user_id: TUTOR_USER_ID
    });
    mockCourseScheduleUpdate.mockResolvedValue({
      schedule_id: SCHEDULE_ID,
      course_id: COURSE_ID,
      status: 'completed'
    });
    vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([]);
    vi.mocked(attendanceRepository.create).mockImplementation(async (data) =>
      makeAttendanceRow(data.student_id, { status: data.status })
    );
    vi.mocked(attendanceRepository.findCourseSessionSummary).mockResolvedValue({
      total_sessions: 8,
      completed_count: 2,
      active_remaining_count: 6
    });

    const req = {
      user: { id: TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID },
      body: { status: 'completed' }
    } as unknown as AuthenticatedRequest;
    const res = createMockResponse<{ new_status: string; course_completed?: boolean }>();

    await classroomController.updateStatus(req, res);

    expect(res._status).toBe(200);
    expect(res._json.data?.new_status).toBe('completed');
    expect(res._json.data?.course_completed).toBe(false);
    expect(attendanceRepository.markCourseBookingsCompleted).not.toHaveBeenCalled();
  });

  it('Đã dạy đủ toàn bộ số buổi (8/8 buổi completed, còn 0 buổi upcoming/ongoing) ➜ trigger Booking sang completed để học viên được đánh giá', async () => {
    mockCourseScheduleFindUnique.mockResolvedValue({
      schedule_id: SCHEDULE_ID,
      course_id: COURSE_ID,
      status: 'ongoing',
      course: { course_id: COURSE_ID, tutor_id: TUTOR_ID, title: 'Toán 12 Nâng Cao' }
    });
    mockTutorProfileFindUnique.mockResolvedValue({
      tutor_id: TUTOR_ID,
      user_id: TUTOR_USER_ID
    });
    mockCourseScheduleUpdate.mockResolvedValue({
      schedule_id: SCHEDULE_ID,
      course_id: COURSE_ID,
      status: 'completed'
    });
    vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([]);
    vi.mocked(attendanceRepository.create).mockImplementation(async (data) =>
      makeAttendanceRow(data.student_id, { status: data.status })
    );
    vi.mocked(attendanceRepository.findCourseSessionSummary).mockResolvedValue({
      total_sessions: 8,
      completed_count: 8,
      active_remaining_count: 0
    });

    const req = {
      user: { id: TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID },
      body: { status: 'completed' }
    } as unknown as AuthenticatedRequest;
    const res = createMockResponse<{ new_status: string; course_completed?: boolean }>();

    await classroomController.updateStatus(req, res);

    expect(res._status).toBe(200);
    expect(res._json.data?.new_status).toBe('completed');
    expect(res._json.data?.course_completed).toBe(true);
    expect(attendanceRepository.markCourseBookingsCompleted).toHaveBeenCalledTimes(1);
    expect(attendanceRepository.markCourseBookingsCompleted).toHaveBeenCalledWith(COURSE_ID);
  });

  // =========================================================================
  // [BE-ATT-03] Điểm danh trực tiếp trong phòng học (Option A3)
  // =========================================================================
  it('Gia sư bấm điểm danh trực tiếp trong phòng ➜ online thành present, đã out/chưa vào thành absent, giữ excused & access_logs', async () => {
    const now = new Date('2026-12-01T02:25:00.000Z');
    const freshJoin = new Date('2026-12-01T02:20:00.000Z'); // vào trễ 20 phút -> ban đầu late
    const freshHeartbeat = new Date('2026-12-01T02:24:30.000Z'); // cách now 30s -> đang trong phòng
    const staleJoin = new Date('2026-12-01T02:00:00.000Z');
    const staleHeartbeat = new Date('2026-12-01T02:20:00.000Z'); // cách now 5 phút -> đã mất kết nối / out

    const s1InRoomLogs = [
      { joined_at: freshJoin.toISOString(), left_at: null, duration_seconds: 270 }
    ];
    const s2OutLogs = [
      { joined_at: staleJoin.toISOString(), left_at: null, duration_seconds: 1200 }
    ];
    const s1Row = makeAttendanceRow(STUDENT_1.student_id, {
      status: 'late',
      first_joined_at: freshJoin,
      last_seen_at: freshHeartbeat,
      total_duration_seconds: 270,
      join_count: 1,
      access_logs: s1InRoomLogs
    });
    const s2StaleRow = makeAttendanceRow(STUDENT_2.student_id, {
      status: 'present',
      first_joined_at: staleJoin,
      last_seen_at: staleHeartbeat,
      total_duration_seconds: 1200,
      join_count: 1,
      access_logs: s2OutLogs
    });

    expect(isStudentCurrentlyInRoom(s1Row, now)).toBe(true);
    expect(isStudentCurrentlyInRoom(s2StaleRow, now)).toBe(false);
    expect(isStudentCurrentlyInRoom(undefined, now)).toBe(false);

    vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([s1Row, s2StaleRow]);
    vi.mocked(attendanceRepository.update).mockImplementation(async (id, data) => {
      const base = id === s1Row.attendance_id ? s1Row : s2StaleRow;
      return {
        ...base,
        status: data.status ?? base.status,
        marked_by_tutor_id: data.marked_by_tutor_id ?? base.marked_by_tutor_id
      };
    });
    vi.mocked(attendanceRepository.create).mockImplementation(async (data) =>
      makeAttendanceRow(data.student_id, {
        status: data.status,
        first_joined_at: data.first_joined_at ?? null,
        last_left_at: data.last_left_at ?? null,
        last_seen_at: data.last_seen_at ?? null,
        total_duration_seconds: data.total_duration_seconds,
        join_count: data.join_count,
        access_logs: data.access_logs as SessionAttendance['access_logs'],
        marked_by_tutor_id: data.marked_by_tutor_id ?? null
      })
    );

    const result = await attendanceService.recordTutorRollCall(
      SCHEDULE_ID,
      TUTOR_USER_ID,
      'tutor',
      now
    );

    expect(result.present_count).toBe(1);
    expect(result.absent_count).toBe(2);
    expect(result.present_student_ids).toEqual([STUDENT_1.student_id]);
    expect(result.absent_student_ids).toEqual([STUDENT_2.student_id, STUDENT_3.student_id]);
    expect(result.total_enrolled).toBe(3);

    // HV1 đang trong phòng -> present, giữ nguyên access_logs
    expect(attendanceRepository.update).toHaveBeenCalledWith(s1Row.attendance_id, {
      status: 'present',
      marked_by_tutor_id: TUTOR_ID
    });
    // HV2 từng vào rồi out -> hạ từ present xuống absent, giữ nguyên access_logs gốc
    expect(attendanceRepository.update).toHaveBeenCalledWith(s2StaleRow.attendance_id, {
      status: 'absent',
      marked_by_tutor_id: TUTOR_ID
    });
    // HV3 chưa từng vào -> tạo bản ghi absent
    expect(attendanceRepository.create).toHaveBeenCalledTimes(1);

    expect(result.overview.students[0].status).toBe('present');
    expect(result.overview.students[0].access_logs).toEqual(s1InRoomLogs);
    expect(result.overview.students[0].is_currently_in_room).toBe(true);
    expect(result.overview.students[1].status).toBe('absent');
    expect(result.overview.students[1].access_logs).toEqual(s2OutLogs);
    expect(result.overview.students[1].is_currently_in_room).toBe(false);
    expect(result.overview.students[2].status).toBe('absent');
  });

  it('recordTutorRollCall giữ nguyên trạng thái excused (Có phép) khi học viên không ở trong phòng', async () => {
    const now = new Date('2026-12-01T02:25:00.000Z');
    const excusedRow = makeAttendanceRow(STUDENT_1.student_id, {
      status: 'excused',
      first_joined_at: null,
      last_seen_at: null,
      join_count: 0,
      access_logs: [],
      is_manual_override: true
    });

    vi.mocked(attendanceRepository.findEnrolledStudentsForCourse).mockResolvedValueOnce([STUDENT_1]);
    vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValueOnce([excusedRow]);

    const result = await attendanceService.recordTutorRollCall(
      SCHEDULE_ID,
      TUTOR_USER_ID,
      'tutor',
      now
    );

    expect(result.present_count).toBe(0);
    expect(result.absent_count).toBe(0);
    expect(result.overview.students[0].status).toBe('excused');
    expect(attendanceRepository.update).not.toHaveBeenCalled();
    expect(attendanceRepository.create).not.toHaveBeenCalled();
  });

  it('rollCallAttendance controller chặn học viên (403) và chặn buổi đã kết thúc (400)', async () => {
    const studentReq = {
      user: { id: STUDENT_1.user_id, role: 'student' },
      params: { scheduleId: SCHEDULE_ID }
    } as unknown as AuthenticatedRequest;
    const studentRes = createMockResponse<RollCallAttendanceResult>();

    await classroomController.rollCallAttendance(studentReq, studentRes);
    expect(studentRes._status).toBe(403);

    vi.mocked(attendanceRepository.findScheduleWithCourseDetails).mockResolvedValueOnce({
      ...MOCK_SCHEDULE_DETAILS,
      status: 'completed'
    });
    const completedReq = {
      user: { id: TUTOR_USER_ID, role: 'tutor' },
      params: { scheduleId: SCHEDULE_ID }
    } as unknown as AuthenticatedRequest;
    const completedRes = createMockResponse<RollCallAttendanceResult>();

    await classroomController.rollCallAttendance(completedReq, completedRes);
    expect(completedRes._status).toBe(400);
  });
});
