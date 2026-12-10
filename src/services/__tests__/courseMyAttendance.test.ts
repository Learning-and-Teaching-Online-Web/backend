import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionAttendance } from '@prisma/client';
import { attendanceRepository } from '../../repositories/attendance.repository';
import { attendanceService, AttendanceError } from '../attendance.service';

vi.mock('../../repositories/attendance.repository', () => ({
  attendanceRepository: {
    findCourseWithSchedulesByCourseId: vi.fn(),
    findStudentProfileByUserId: vi.fn(),
    findValidBookingForStudent: vi.fn(),
    findByStudentAndScheduleIds: vi.fn()
  }
}));

const COURSE_ID = 'course-online-001';
const USER_ID = 'user-student-001';
const STUDENT_ID = 'student-profile-001';

describe('attendanceService.getMyCourseAttendance [Option A2]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('trả về 403 nếu người dùng không phải student', async () => {
    await expect(
      attendanceService.getMyCourseAttendance(COURSE_ID, USER_ID, 'tutor')
    ).rejects.toThrow(AttendanceError);
  });

  it('trả về 404 nếu khóa học không tồn tại', async () => {
    vi.mocked(attendanceRepository.findCourseWithSchedulesByCourseId).mockResolvedValue(null);

    await expect(
      attendanceService.getMyCourseAttendance(COURSE_ID, USER_ID, 'student')
    ).rejects.toMatchObject({ statusCode: 404 });
  });

  it('trả về 403 nếu học viên chưa đăng ký hoặc chưa thanh toán khóa học', async () => {
    vi.mocked(attendanceRepository.findCourseWithSchedulesByCourseId).mockResolvedValue({
      course_id: COURSE_ID,
      type: 'online',
      schedules: []
    });
    vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: STUDENT_ID,
      user_id: USER_ID,
      full_name: 'Học viên Test',
      avatar_url: null
    });
    vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue(null);

    await expect(
      attendanceService.getMyCourseAttendance(COURSE_ID, USER_ID, 'student')
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('trả về map điểm danh cho các buổi đã hoàn thành và mặc định absent nếu chưa có record', async () => {
    vi.mocked(attendanceRepository.findCourseWithSchedulesByCourseId).mockResolvedValue({
      course_id: COURSE_ID,
      type: 'online',
      schedules: [
        { schedule_id: 'sch-1', status: 'completed' },
        { schedule_id: 'sch-2', status: 'completed' },
        { schedule_id: 'sch-3', status: 'upcoming' }
      ]
    });
    vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: STUDENT_ID,
      user_id: USER_ID,
      full_name: 'Học viên Test',
      avatar_url: null
    });
    vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue({
      booking_id: 'booking-1'
    });

    const joinedAt = new Date('2026-12-01T12:30:00.000Z');
    const mockRecord: SessionAttendance = {
      attendance_id: 'att-1',
      schedule_id: 'sch-1',
      student_id: STUDENT_ID,
      marked_by_tutor_id: null,
      status: 'present',
      first_joined_at: joinedAt,
      last_left_at: null,
      last_seen_at: joinedAt,
      total_duration_seconds: 5400,
      join_count: 1,
      access_logs: [],
      is_manual_override: false,
      note: null,
      created_at: joinedAt,
      updated_at: joinedAt
    };

    vi.mocked(attendanceRepository.findByStudentAndScheduleIds).mockResolvedValue([mockRecord]);

    const result = await attendanceService.getMyCourseAttendance(COURSE_ID, USER_ID, 'student');

    expect(attendanceRepository.findByStudentAndScheduleIds).toHaveBeenCalledWith(STUDENT_ID, [
      'sch-1',
      'sch-2'
    ]);
    expect(result.course_id).toBe(COURSE_ID);
    expect(Object.keys(result.attendances)).toEqual(['sch-1', 'sch-2']);
    expect(result.attendances['sch-1']).toMatchObject({
      schedule_id: 'sch-1',
      status: 'present',
      total_duration_seconds: 5400
    });
    expect(result.attendances['sch-2']).toMatchObject({
      schedule_id: 'sch-2',
      status: 'absent',
      total_duration_seconds: 0
    });
    expect(result.attendances['sch-3']).toBeUndefined();
  });

  it('không query SessionAttendance nếu khóa học chưa có buổi completed nào', async () => {
    vi.mocked(attendanceRepository.findCourseWithSchedulesByCourseId).mockResolvedValue({
      course_id: COURSE_ID,
      type: 'online',
      schedules: [{ schedule_id: 'sch-1', status: 'upcoming' }]
    });
    vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: STUDENT_ID,
      user_id: USER_ID,
      full_name: 'Học viên Test',
      avatar_url: null
    });
    vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue({
      booking_id: 'booking-1'
    });

    const result = await attendanceService.getMyCourseAttendance(COURSE_ID, USER_ID, 'student');

    expect(attendanceRepository.findByStudentAndScheduleIds).not.toHaveBeenCalled();
    expect(result.attendances).toEqual({});
  });
});

