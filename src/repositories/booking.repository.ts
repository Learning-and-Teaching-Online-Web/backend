import { prisma } from '../config/prisma';
import { withUniqueStudentCodeRetry } from '../utils/studentCode.util';

export const bookingRepository = {
  // Find student profile by user_id
  async findStudentProfileByUserId(userId: string) {
    const data = await prisma.studentProfile.findUnique({
      where: { user_id: userId }
    });

    return data;
  },

  // Create student profile for user
  async createStudentProfile(userId: string) {
    return await withUniqueStudentCodeRetry((studentCode) =>
      prisma.studentProfile.create({
        data: { user_id: userId, student_code: studentCode }
      })
    );
  },

  // Insert new booking
  async insert(bookingData: any) {
    const data = await prisma.booking.create({
      data: bookingData
    });

    return data;
  },

  // Find bookings by studentId, joining courses and tutor profile/user info
  async findByStudentId(studentId: string) {
    const bookings = await prisma.booking.findMany({
      where: { student_id: studentId },
      include: {
        course: {
          include: {
            subject_relation: {
              select: {
                name: true
              }
            },
            lessons: {
              where: { approval_status: 'approved' },
              select: {
                lesson_id: true
              },
              orderBy: { order_index: 'asc' }
            },
            schedules: {
              orderBy: [
                { session_number: 'asc' },
                { start_time: 'asc' }
              ]
            },
            tutor: {
              include: {
                user: {
                  select: {
                    email: true
                  }
                }
              }
            }
          }
        }
      },
      orderBy: { created_at: 'desc' }
    });

    return bookings.map((b: any) => {
      if (b.course?.tutor?.user) {
        b.course.tutor.user.full_name = b.course.tutor.full_name || '';
        b.course.tutor.user.avatar_url = b.course.tutor.avatar_url || null;
      }
      return b;
    });
  },

  async findCompletedLessonIdsByStudentId(studentId: string): Promise<string[]> {
    const rows = await prisma.lessonProgress.findMany({
      where: {
        student_id: studentId,
        is_completed: true
      },
      select: { lesson_id: true }
    });
    return rows.map((r) => r.lesson_id);
  },

  // Check if student already enrolled in a specific course
  async findByStudentIdAndCourse(studentId: string, courseId: string) {
    const data = await prisma.booking.findFirst({
      where: {
        student_id: studentId,
        course_id: courseId,
        status: { notIn: ['cancelled', 'refunded'] }
      },
      select: { booking_id: true }
    });

    return data;
  },

  // Mark schedule as booked
  async markScheduleBooked(scheduleId: string, isBooked: boolean) {
    const data = await (prisma as any).courseSchedule.update({
      where: { schedule_id: scheduleId },
      data: { status: isBooked ? 'completed' : 'upcoming' }
    });

    return data;
  },

  // Insert multiple ClassSessions (Bảng class_sessions đã loại bỏ)
  async insertClassSessions(_sessions: any[]) {
    return { count: 0 };
  }
};

