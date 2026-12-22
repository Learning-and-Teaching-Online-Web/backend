import { describe, it, expect, vi, afterEach } from 'vitest';
import { CourseServiceError, courseService, findScheduleOverlap } from '../course.service';
import { bookingService } from '../booking.service';
import { tutorRepository } from '../../repositories/tutor.repository';
import { courseRepository } from '../../repositories/course.repository';
import { bookingRepository } from '../../repositories/booking.repository';
import { userRepository } from '../../repositories/user.repository';
import { prisma } from '../../config/prisma';

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Schedule conflict detection (Chặn trùng lịch)', () => {
  describe('findScheduleOverlap', () => {
    it('phát hiện trùng một phần khoảng thời gian [start_time, end_time)', () => {
      const conflict = findScheduleOverlap(
        [{ start_time: '2027-03-10T19:30:00.000Z', end_time: '2027-03-10T20:30:00.000Z' }],
        [
          {
            start_time: '2027-03-10T19:00:00.000Z',
            end_time: '2027-03-10T20:00:00.000Z',
            status: 'upcoming',
            course: { title: 'Toán 10 nâng cao' }
          }
        ]
      );

      expect(conflict).not.toBeNull();
      expect(conflict?.courseTitle).toBe('Toán 10 nâng cao');
    });

    it('không báo trùng khi hai buổi liền kề nhau (end_time === start_time)', () => {
      const conflict = findScheduleOverlap(
        [{ start_time: '2027-03-10T20:00:00.000Z', end_time: '2027-03-10T21:00:00.000Z' }],
        [
          {
            start_time: '2027-03-10T19:00:00.000Z',
            end_time: '2027-03-10T20:00:00.000Z',
            status: 'upcoming',
            course: { title: 'Toán 10 nâng cao' }
          }
        ]
      );

      expect(conflict).toBeNull();
    });

    it('bỏ qua các buổi đã bị hủy (status = cancelled)', () => {
      const conflict = findScheduleOverlap(
        [{ start_time: '2027-03-10T19:00:00.000Z', end_time: '2027-03-10T20:00:00.000Z' }],
        [
          {
            start_time: '2027-03-10T19:00:00.000Z',
            end_time: '2027-03-10T20:00:00.000Z',
            status: 'cancelled',
            course: { title: 'Khóa đã hủy buổi' }
          }
        ]
      );

      expect(conflict).toBeNull();
    });
  });

  describe('courseService.addSchedule', () => {
    it('chặn 409 khi gia sư thêm buổi trùng khung giờ với buổi đã có', async () => {
      vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
      vi.spyOn(courseRepository, 'findById').mockResolvedValue({
        course_id: 'course-2',
        tutor_id: 'tutor-1',
        duration_minutes: 60,
        max_students: 5
      } as never);
      vi.spyOn(courseRepository, 'findSchedulesByTutor').mockResolvedValue([
        {
          schedule_id: 'sched-1',
          start_time: new Date('2028-05-10T19:00:00.000Z'),
          end_time: new Date('2028-05-10T20:00:00.000Z'),
          status: 'upcoming',
          course: { title: 'Vật lý 11' }
        }
      ] as never);
      const addSpy = vi.spyOn(courseRepository, 'addSchedule');

      await expect(
        courseService.addSchedule('user-tutor-1', 'course-2', {
          start_time: '2028-05-10T19:30:00.000Z',
          end_time: '2028-05-10T20:30:00.000Z'
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('Vật lý 11')
      });

      expect(addSpy).not.toHaveBeenCalled();
    });

    it('cho phép thêm buổi khi không trùng khung giờ', async () => {
      vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
      vi.spyOn(courseRepository, 'findById').mockResolvedValue({
        course_id: 'course-2',
        tutor_id: 'tutor-1',
        duration_minutes: 60,
        max_students: 5
      } as never);
      vi.spyOn(courseRepository, 'findSchedulesByTutor').mockResolvedValue([
        {
          schedule_id: 'sched-1',
          start_time: new Date('2028-05-10T19:00:00.000Z'),
          end_time: new Date('2028-05-10T20:00:00.000Z'),
          status: 'upcoming',
          course: { title: 'Vật lý 11' }
        }
      ] as never);
      const addSpy = vi.spyOn(courseRepository, 'addSchedule').mockResolvedValue({
        schedule_id: 'sched-new'
      } as never);

      const res = await courseService.addSchedule('user-tutor-1', 'course-2', {
        start_time: '2028-05-10T20:00:00.000Z',
        end_time: '2028-05-10T21:00:00.000Z'
      });

      expect(res).toEqual({ schedule_id: 'sched-new' });
      expect(addSpy).toHaveBeenCalledTimes(1);
    });
  });

  describe('courseService.createCourse & updateCourse', () => {
    it('chặn 409 ngay trước khi insert khóa học nếu lịch tự sinh trùng khóa khác của gia sư', async () => {
      vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
      vi.spyOn(prisma.subject, 'findUnique').mockResolvedValue({
        subject_id: 'sub-1',
        name: 'Toán'
      } as never);
      // 2028-05-08 là Thứ 2 (Monday)
      vi.spyOn(courseRepository, 'findSchedulesByTutor').mockResolvedValue([
        {
          schedule_id: 'existing-1',
          start_time: new Date(2028, 4, 8, 19, 0, 0),
          end_time: new Date(2028, 4, 8, 20, 30, 0),
          status: 'upcoming',
          course: { title: 'Toán 12 luyện đề' }
        }
      ] as never);
      const insertSpy = vi.spyOn(courseRepository, 'insert');

      await expect(
        courseService.createCourse('user-tutor-1', {
          title: 'Toán 10 cơ bản',
          subject: 'Toán',
          price: 500000,
          type: 'online',
          start_date: '2028-05-08',
          course_days: ['mon', 'wed'],
          schedule_time: '19:30',
          duration_minutes: 60,
          total_sessions: 4
        })
      ).rejects.toBeInstanceOf(CourseServiceError);

      expect(insertSpy).not.toHaveBeenCalled();
    });

    it('chặn 409 khi updateCourse đổi lịch khóa nháp trùng với khóa khác của gia sư', async () => {
      vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
      vi.spyOn(courseRepository, 'findById').mockResolvedValue({
        course_id: 'course-draft',
        tutor_id: 'tutor-1',
        type: 'online',
        status: 'draft',
        start_date: new Date(2028, 4, 8),
        duration_minutes: 60,
        max_students: 5,
        total_sessions: 2
      } as never);
      vi.spyOn(courseRepository, 'findSchedulesByTutor').mockResolvedValue([
        {
          schedule_id: 'other-course-sched',
          start_time: new Date(2028, 4, 8, 19, 0, 0),
          end_time: new Date(2028, 4, 8, 20, 0, 0),
          status: 'upcoming',
          course: { title: 'Hóa 11' }
        }
      ] as never);
      const updateSpy = vi.spyOn(courseRepository, 'update');
      const deleteSchedSpy = vi.spyOn(courseRepository, 'deleteCourseSchedules');

      await expect(
        courseService.updateCourse('user-tutor-1', 'course-draft', {
          course_days: ['mon'],
          schedule_time: '19:30'
        })
      ).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('Hóa 11')
      });

      expect(updateSpy).not.toHaveBeenCalled();
      expect(deleteSchedSpy).not.toHaveBeenCalled();
    });
  });

  describe('bookingService.createBooking', () => {
    it('chặn 409 khi học viên đăng ký khóa Online trùng lịch với khóa Online đã đăng ký', async () => {
      vi.spyOn(userRepository, 'findById').mockResolvedValue({
        user_id: 'user-stu-1',
        role: 'student'
      } as never);
      vi.spyOn(bookingRepository, 'findStudentProfileByUserId').mockResolvedValue({
        student_id: 'stu-1'
      } as never);
      vi.spyOn(courseRepository, 'findById').mockResolvedValue({
        course_id: 'course-new',
        title: 'Tiếng Anh giao tiếp',
        type: 'online',
        status: 'published',
        price: 300000,
        tutor: { user: { status: 'active' } },
        schedules: [
          {
            schedule_id: 'new-s1',
            start_time: new Date('2028-06-01T19:00:00.000Z'),
            end_time: new Date('2028-06-01T20:30:00.000Z'),
            status: 'upcoming',
            booked_count: 0,
            max_slot: 10
          }
        ]
      } as never);
      vi.spyOn(bookingRepository, 'findByStudentIdAndCourse').mockResolvedValue(null);
      vi.spyOn(bookingRepository, 'findActiveOnlineSchedulesByStudentId').mockResolvedValue([
        {
          schedule_id: 'old-s1',
          course_id: 'course-old',
          course_title: 'Toán 10 Live',
          start_time: new Date('2028-06-01T19:30:00.000Z'),
          end_time: new Date('2028-06-01T21:00:00.000Z'),
          status: 'upcoming'
        }
      ]);
      const insertSpy = vi.spyOn(bookingRepository, 'insert');

      await expect(
        bookingService.createBooking('user-stu-1', 'course-new')
      ).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('Toán 10 Live')
      });

      expect(insertSpy).not.toHaveBeenCalled();
    });

    const setupTwoSessionCourse = (secondSessionStatus: string) => {
      vi.spyOn(userRepository, 'findById').mockResolvedValue({ user_id: 'user-stu-1', role: 'student' } as never);
      vi.spyOn(bookingRepository, 'findStudentProfileByUserId').mockResolvedValue({ student_id: 'stu-1' } as never);
      vi.spyOn(courseRepository, 'findById').mockResolvedValue({
        course_id: 'course-new',
        type: 'online',
        status: 'published',
        price: 300000,
        tutor: { user: { status: 'active' } },
        schedules: [
          {
            schedule_id: 'new-s1',
            start_time: new Date('2028-06-01T19:00:00.000Z'),
            end_time: new Date('2028-06-01T20:30:00.000Z'),
            status: 'upcoming',
            booked_count: 0,
            max_slot: 10
          },
          {
            schedule_id: 'new-s2',
            start_time: new Date('2028-06-08T19:00:00.000Z'),
            end_time: new Date('2028-06-08T20:30:00.000Z'),
            status: secondSessionStatus,
            booked_count: 0,
            max_slot: 10
          }
        ]
      } as never);
      vi.spyOn(bookingRepository, 'findByStudentIdAndCourse').mockResolvedValue(null);
      vi.spyOn(bookingRepository, 'findActiveOnlineSchedulesByStudentId').mockResolvedValue([
        {
          schedule_id: 'old-s1',
          course_id: 'course-old',
          course_title: 'Toán 10 Live',
          start_time: new Date('2028-06-08T19:30:00.000Z'),
          end_time: new Date('2028-06-08T21:00:00.000Z'),
          status: 'upcoming'
        }
      ]);
      return vi.spyOn(bookingRepository, 'insert').mockResolvedValue({ booking_id: 'booking-1' } as never);
    };

    it('chặn 409 khi buổi trùng không phải là buổi được gửi trong scheduleId', async () => {
      const insertSpy = setupTwoSessionCourse('upcoming');

      await expect(
        bookingService.createBooking('user-stu-1', 'course-new', 'new-s1')
      ).rejects.toMatchObject({
        statusCode: 409,
        message: expect.stringContaining('Toán 10 Live')
      });

      expect(insertSpy).not.toHaveBeenCalled();
    });

    it('cho đăng ký khi buổi duy nhất bị trùng đã hủy và không đổi trạng thái buổi học', async () => {
      const insertSpy = setupTwoSessionCourse('cancelled');
      const scheduleUpdateSpy = vi.spyOn(prisma.courseSchedule, 'update').mockResolvedValue({} as never);

      await expect(
        bookingService.createBooking('user-stu-1', 'course-new', 'new-s1')
      ).resolves.toEqual({ booking_id: 'booking-1' });

      expect(insertSpy).toHaveBeenCalledTimes(1);
      expect(scheduleUpdateSpy).not.toHaveBeenCalled();
    });
  });
});
