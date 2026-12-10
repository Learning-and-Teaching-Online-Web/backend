import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SessionAttendance } from '@prisma/client';
import {
  attendanceRepository,
  type EnrolledStudentInfo,
  type ScheduleAttendanceWithCourse
} from '../../repositories/attendance.repository';
import { attendanceService } from '../attendance.service';
import { adminRepository } from '../../repositories/admin.repository';
import { prisma } from '../../config/prisma';

vi.mock('../../repositories/attendance.repository', () => ({
  attendanceRepository: {
    findScheduleWithCourseDetails: vi.fn(),
    findTutorProfileByUserId: vi.fn(),
    findStudentProfileByUserId: vi.fn(),
    findValidBookingForStudent: vi.fn(),
    findEnrolledStudentsForCourse: vi.fn(),
    findAllBySchedule: vi.fn(),
    findByScheduleAndStudent: vi.fn(),
    create: vi.fn(),
    update: vi.fn()
  }
}));

vi.mock('../../config/prisma', () => ({
  prisma: {
    user: {
      findMany: vi.fn(),
      count: vi.fn()
    }
  }
}));

const SCHEDULE_ID = 'sched-stu-code-001';
const COURSE_ID = 'course-stu-code-001';
const TUTOR_ID = 'tutor-profile-001';
const TUTOR_USER_ID = 'user-tutor-001';
const START_TIME = new Date('2026-12-10T19:00:00.000Z');
const END_TIME = new Date('2026-12-10T20:30:00.000Z');

function makeScheduleWithCourse(
  overrides: Partial<ScheduleAttendanceWithCourse> = {}
): ScheduleAttendanceWithCourse {
  return {
    schedule_id: SCHEDULE_ID,
    course_id: COURSE_ID,
    session_number: 1,
    title: 'Buổi 1: Ôn tập kiến thức',
    start_time: START_TIME,
    end_time: END_TIME,
    status: 'ongoing',
    course: {
      course_id: COURSE_ID,
      tutor_id: TUTOR_ID,
      title: 'Toán nâng cao 12'
    },
    ...overrides
  };
}

function makeAttendanceRecord(
  overrides: Partial<SessionAttendance> = {}
): SessionAttendance {
  return {
    attendance_id: 'att-stu-code-001',
    schedule_id: SCHEDULE_ID,
    student_id: 'student-001',
    marked_by_tutor_id: null,
    status: 'present',
    first_joined_at: START_TIME,
    last_left_at: null,
    last_seen_at: START_TIME,
    total_duration_seconds: 600,
    join_count: 1,
    access_logs: [
      {
        joined_at: START_TIME.toISOString(),
        left_at: null,
        duration_seconds: 600
      }
    ],
    is_manual_override: false,
    note: null,
    created_at: START_TIME,
    updated_at: START_TIME,
    ...overrides
  };
}

describe('[BE-STU-02] student_code trong Điểm danh & Tìm kiếm Admin', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Test Case 1: getSessionAttendance, recordTutorRollCall & overrideAttendanceStatus
  // =========================================================================
  describe('Test Case 1: attendanceService trả về đúng student_code (và null an toàn nếu chưa có mã)', () => {
    it('getSessionAttendance (tutor) trả đúng student_code cho học viên có mã, học viên chưa vào lớp, và null an toàn cho mock chưa có mã', async () => {
      const legacyMockWithoutCode = {
        student_id: 'student-003',
        user_id: 'user-student-003',
        full_name: 'Lê Văn C',
        avatar_url: null
      } as EnrolledStudentInfo;

      const enrolledStudents: EnrolledStudentInfo[] = [
        {
          student_id: 'student-001',
          user_id: 'user-student-001',
          student_code: 'HV482910',
          full_name: 'Nguyễn Văn A',
          avatar_url: 'https://cdn.example.com/a.png'
        },
        {
          student_id: 'student-002',
          user_id: 'user-student-002',
          student_code: 'HV102938',
          full_name: 'Trần Thị B',
          avatar_url: null
        },
        legacyMockWithoutCode
      ];

      vi.mocked(attendanceRepository.findScheduleWithCourseDetails).mockResolvedValue(
        makeScheduleWithCourse()
      );
      vi.mocked(attendanceRepository.findTutorProfileByUserId).mockResolvedValue({
        tutor_id: TUTOR_ID,
        user_id: TUTOR_USER_ID
      });
      vi.mocked(attendanceRepository.findEnrolledStudentsForCourse).mockResolvedValue(
        enrolledStudents
      );
      vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([
        makeAttendanceRecord({ student_id: 'student-001', status: 'present' })
      ]);

      const overview = await attendanceService.getSessionAttendance(
        SCHEDULE_ID,
        TUTOR_USER_ID,
        'tutor'
      );

      expect(overview.students).toHaveLength(3);
      expect(overview.students[0]).toMatchObject({
        student_id: 'student-001',
        student_code: 'HV482910',
        student_name: 'Nguyễn Văn A',
        status: 'present'
      });
      expect(overview.students[1]).toMatchObject({
        student_id: 'student-002',
        student_code: 'HV102938',
        student_name: 'Trần Thị B',
        status: 'absent'
      });
      expect(overview.students[2]).toMatchObject({
        student_id: 'student-003',
        student_code: null,
        student_name: 'Lê Văn C',
        status: 'absent'
      });
    });

    it('getSessionAttendance (student) trả đúng student_code kể cả khi fallback từ findStudentProfileByUserId', async () => {
      vi.mocked(attendanceRepository.findScheduleWithCourseDetails).mockResolvedValue(
        makeScheduleWithCourse()
      );
      vi.mocked(attendanceRepository.findEnrolledStudentsForCourse).mockResolvedValue([]);
      vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([]);
      vi.mocked(attendanceRepository.findStudentProfileByUserId).mockResolvedValue({
        student_id: 'student-009',
        user_id: 'user-student-009',
        student_code: 'HV909090',
        full_name: 'Phạm Minh D',
        avatar_url: null
      });
      vi.mocked(attendanceRepository.findValidBookingForStudent).mockResolvedValue({
        booking_id: 'booking-009'
      });

      const overview = await attendanceService.getSessionAttendance(
        SCHEDULE_ID,
        'user-student-009',
        'student'
      );

      expect(overview.students).toHaveLength(1);
      expect(overview.students[0]).toMatchObject({
        student_id: 'student-009',
        student_code: 'HV909090',
        student_name: 'Phạm Minh D',
        status: 'absent'
      });
    });

    it('recordTutorRollCall trả về overview.students có đúng student_code và null an toàn nếu chưa có mã', async () => {
      const rollCallNow = new Date('2026-12-10T19:10:00.000Z');
      const freshHeartbeat = new Date('2026-12-10T19:09:30.000Z');

      const enrolledStudents: EnrolledStudentInfo[] = [
        {
          student_id: 'student-001',
          user_id: 'user-student-001',
          student_code: 'HV482910',
          full_name: 'Nguyễn Văn A',
          avatar_url: null
        },
        {
          student_id: 'student-002',
          user_id: 'user-student-002',
          student_code: null,
          full_name: 'Học viên chưa có mã',
          avatar_url: null
        }
      ];

      const inRoomRecord = makeAttendanceRecord({
        attendance_id: 'att-in-room-001',
        student_id: 'student-001',
        status: 'present',
        last_seen_at: freshHeartbeat
      });

      vi.mocked(attendanceRepository.findScheduleWithCourseDetails).mockResolvedValue(
        makeScheduleWithCourse()
      );
      vi.mocked(attendanceRepository.findTutorProfileByUserId).mockResolvedValue({
        tutor_id: TUTOR_ID,
        user_id: TUTOR_USER_ID
      });
      vi.mocked(attendanceRepository.findEnrolledStudentsForCourse).mockResolvedValue(
        enrolledStudents
      );
      vi.mocked(attendanceRepository.findAllBySchedule).mockResolvedValue([inRoomRecord]);
      vi.mocked(attendanceRepository.update).mockResolvedValue({
        ...inRoomRecord,
        status: 'present',
        marked_by_tutor_id: TUTOR_ID
      });
      vi.mocked(attendanceRepository.create).mockResolvedValue(
        makeAttendanceRecord({
          attendance_id: 'att-absent-002',
          student_id: 'student-002',
          status: 'absent',
          first_joined_at: null,
          last_left_at: null,
          last_seen_at: null,
          total_duration_seconds: 0,
          join_count: 0,
          access_logs: [],
          marked_by_tutor_id: TUTOR_ID
        })
      );

      const result = await attendanceService.recordTutorRollCall(
        SCHEDULE_ID,
        TUTOR_USER_ID,
        'tutor',
        rollCallNow
      );

      expect(result.present_count).toBe(1);
      expect(result.absent_count).toBe(1);
      expect(result.overview.students).toHaveLength(2);
      expect(result.overview.students[0]).toMatchObject({
        student_id: 'student-001',
        student_code: 'HV482910',
        status: 'present',
        is_currently_in_room: true
      });
      expect(result.overview.students[1]).toMatchObject({
        student_id: 'student-002',
        student_code: null,
        status: 'absent',
        is_currently_in_room: false
      });
    });

    it('overrideAttendanceStatus giữ nguyên student_code khi gia sư chỉnh sửa điểm danh sau buổi', async () => {
      const existingRecord = makeAttendanceRecord({
        student_id: 'student-001',
        status: 'absent'
      });

      vi.mocked(attendanceRepository.findScheduleWithCourseDetails).mockResolvedValue(
        makeScheduleWithCourse({ status: 'completed' })
      );
      vi.mocked(attendanceRepository.findTutorProfileByUserId).mockResolvedValue({
        tutor_id: TUTOR_ID,
        user_id: TUTOR_USER_ID
      });
      vi.mocked(attendanceRepository.findEnrolledStudentsForCourse).mockResolvedValue([
        {
          student_id: 'student-001',
          user_id: 'user-student-001',
          student_code: 'HV482910',
          full_name: 'Nguyễn Văn A',
          avatar_url: null
        }
      ]);
      vi.mocked(attendanceRepository.findByScheduleAndStudent).mockResolvedValue(existingRecord);
      vi.mocked(attendanceRepository.update).mockResolvedValue({
        ...existingRecord,
        status: 'excused',
        is_manual_override: true,
        marked_by_tutor_id: TUTOR_ID,
        note: 'Xin phép nghỉ ốm'
      });

      const updated = await attendanceService.overrideAttendanceStatus({
        scheduleId: SCHEDULE_ID,
        studentId: 'student-001',
        status: 'excused',
        note: 'Xin phép nghỉ ốm',
        tutorUserId: TUTOR_USER_ID,
        tutorRole: 'tutor'
      });

      expect(updated).toMatchObject({
        student_id: 'student-001',
        student_code: 'HV482910',
        status: 'excused',
        is_manual_override: true,
        note: 'Xin phép nghỉ ốm'
      });
    });
  });

  // =========================================================================
  // Test Case 2: adminRepository.getUsers hỗ trợ search theo student_code (case-insensitive)
  // =========================================================================
  describe('Test Case 2: adminRepository.getUsers tìm kiếm theo student_code không phân biệt hoa thường', () => {
    it('truyền điều kiện OR khớp student_profile.student_code (mode: insensitive) và trả student_code trên user', async () => {
      const mockUserRow = {
        user_id: 'user-student-001',
        email: 'hocvien@example.com',
        role: 'student',
        status: 'active',
        admin_profile: null,
        tutor_profile: null,
        student_profile: {
          student_id: 'student-001',
          user_id: 'user-student-001',
          student_code: 'HV482910',
          full_name: 'Nguyễn Văn A',
          phone: '0901234567',
          avatar_url: null,
          date_of_birth: null,
          gender: 'male'
        }
      };

      vi.mocked(prisma.user.findMany).mockResolvedValue([mockUserRow] as never);
      vi.mocked(prisma.user.count).mockResolvedValue(1);

      const result = await adminRepository.getUsers({
        search: 'hv482910',
        role: 'student',
        page: 1,
        limit: 10
      });

      expect(prisma.user.findMany).toHaveBeenCalledTimes(1);
      const findManyArg = vi.mocked(prisma.user.findMany).mock.calls[0]?.[0] as {
        where?: { OR?: unknown[]; role?: string };
      };
      expect(findManyArg?.where?.role).toBe('student');
      expect(findManyArg?.where?.OR).toEqual(
        expect.arrayContaining([
          {
            student_profile: {
              student_code: {
                contains: 'hv482910',
                mode: 'insensitive'
              }
            }
          }
        ])
      );

      expect(prisma.user.count).toHaveBeenCalledWith({
        where: findManyArg?.where
      });

      expect(result.total).toBe(1);
      expect(result.users[0]).toMatchObject({
        user_id: 'user-student-001',
        student_code: 'HV482910',
        full_name: 'Nguyễn Văn A'
      });
    });
  });
});
