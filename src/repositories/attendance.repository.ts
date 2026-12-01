import type { AttendanceStatus, Prisma, SessionAttendance, SessionStatus } from '@prisma/client';
import { prisma } from '../config/prisma';

export interface ScheduleAttendanceContext {
  schedule_id: string;
  course_id: string;
  start_time: Date;
  end_time: Date;
  status: SessionStatus;
}

export interface CreateAttendanceData {
  schedule_id: string;
  student_id: string;
  status: AttendanceStatus;
  first_joined_at: Date;
  last_seen_at: Date;
  total_duration_seconds: number;
  join_count: number;
  access_logs: Prisma.InputJsonValue;
}

export interface UpdateAttendanceData {
  status?: AttendanceStatus;
  first_joined_at?: Date | null;
  last_left_at?: Date | null;
  last_seen_at?: Date | null;
  total_duration_seconds?: number;
  join_count?: number;
  access_logs?: Prisma.InputJsonValue;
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

  async findStudentProfileByUserId(userId: string): Promise<{ student_id: string; user_id: string } | null> {
    return await prisma.studentProfile.findUnique({
      where: { user_id: userId },
      select: {
        student_id: true,
        user_id: true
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
  }
};
