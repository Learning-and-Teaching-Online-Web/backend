import type { AttendanceStatus, Prisma, SessionAttendance, SessionStatus } from '@prisma/client';
import { prisma } from '../config/prisma';

export interface ScheduleAttendanceContext {
  schedule_id: string;
  course_id: string;
  start_time: Date;
  end_time: Date;
  status: SessionStatus;
}

export interface ScheduleAttendanceWithCourse extends ScheduleAttendanceContext {
  session_number: number;
  title: string | null;
  course: {
    course_id: string;
    tutor_id: string;
    title: string;
  };
}

export interface EnrolledStudentInfo {
  student_id: string;
  user_id: string;
  student_code?: string | null;
  full_name: string;
  avatar_url: string | null;
}

export interface CreateAttendanceData {
  schedule_id: string;
  student_id: string;
  status: AttendanceStatus;
  first_joined_at?: Date | null;
  last_left_at?: Date | null;
  last_seen_at?: Date | null;
  total_duration_seconds: number;
  join_count: number;
  access_logs: Prisma.InputJsonValue;
  is_manual_override?: boolean;
  marked_by_tutor_id?: string | null;
  note?: string | null;
}

export interface UpdateAttendanceData {
  status?: AttendanceStatus;
  first_joined_at?: Date | null;
  last_left_at?: Date | null;
  last_seen_at?: Date | null;
  total_duration_seconds?: number;
  join_count?: number;
  access_logs?: Prisma.InputJsonValue;
  is_manual_override?: boolean;
  marked_by_tutor_id?: string | null;
  note?: string | null;
}

export const attendanceRepository = {
  async findScheduleContext(scheduleId: string): Promise<ScheduleAttendanceContext | null> {
    return await prisma.courseSchedule.findUnique({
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

  async findScheduleWithCourseDetails(
    scheduleId: string
  ): Promise<ScheduleAttendanceWithCourse | null> {
    return await prisma.courseSchedule.findUnique({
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

  async findTutorProfileByUserId(userId: string): Promise<{ tutor_id: string; user_id: string } | null> {
    return await prisma.tutorProfile.findUnique({
      where: { user_id: userId },
      select: {
        tutor_id: true,
        user_id: true
      }
    });
  },

  async findStudentProfileByUserId(userId: string): Promise<{ student_id: string; user_id: string; student_code: string | null; full_name: string; avatar_url: string | null } | null> {
    return await prisma.studentProfile.findUnique({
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

  async findValidBookingForStudent(
    studentId: string,
    courseId: string
  ): Promise<{ booking_id: string } | null> {
    return await prisma.booking.findFirst({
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

  async findEnrolledStudentsForCourse(courseId: string): Promise<EnrolledStudentInfo[]> {
    const bookings = await prisma.booking.findMany({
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

    const uniqueStudents = new Map<string, EnrolledStudentInfo>();
    for (const booking of bookings) {
      const st = booking.student;
      if (!st || uniqueStudents.has(st.student_id)) continue;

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

  async findByScheduleAndStudent(
    scheduleId: string,
    studentId: string
  ): Promise<SessionAttendance | null> {
    return await prisma.sessionAttendance.findUnique({
      where: {
        schedule_id_student_id: {
          schedule_id: scheduleId,
          student_id: studentId
        }
      }
    });
  },

  async findAllBySchedule(scheduleId: string): Promise<SessionAttendance[]> {
    return await prisma.sessionAttendance.findMany({
      where: { schedule_id: scheduleId },
      orderBy: { created_at: 'asc' }
    });
  },

  async create(data: CreateAttendanceData): Promise<SessionAttendance> {
    return await prisma.sessionAttendance.create({
      data
    });
  },

  async update(attendanceId: string, data: UpdateAttendanceData): Promise<SessionAttendance> {
    return await prisma.sessionAttendance.update({
      where: { attendance_id: attendanceId },
      data
    });
  },

  async findCourseSessionSummary(courseId: string): Promise<{
    total_sessions: number;
    completed_count: number;
    active_remaining_count: number;
  }> {
    const [course, completedCount, activeRemainingCount] = await Promise.all([
      prisma.course.findUnique({
        where: { course_id: courseId },
        select: { total_sessions: true }
      }),
      prisma.courseSchedule.count({
        where: { course_id: courseId, status: 'completed' }
      }),
      prisma.courseSchedule.count({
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

  async markCourseBookingsCompleted(courseId: string): Promise<number> {
    const res = await prisma.booking.updateMany({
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

  async findCourseWithSchedulesByCourseId(courseId: string): Promise<{
    course_id: string;
    type: string;
    schedules: Array<{ schedule_id: string; status: SessionStatus }>;
  } | null> {
    return await prisma.course.findUnique({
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

  async findByStudentAndScheduleIds(
    studentId: string,
    scheduleIds: string[]
  ): Promise<SessionAttendance[]> {
    if (scheduleIds.length === 0) {
      return [];
    }
    return await prisma.sessionAttendance.findMany({
      where: {
        student_id: studentId,
        schedule_id: { in: scheduleIds }
      }
    });
  }
};
