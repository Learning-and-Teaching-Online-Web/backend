import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { prisma } from '../../config/prisma';
import { courseRepository, sanitizeCourseLessonsForListing } from '../../repositories/course.repository';
import { tutorRepository } from '../../repositories/tutor.repository';
import { userRepository } from '../../repositories/user.repository';
import { bookingRepository } from '../../repositories/booking.repository';
import { adminRepository } from '../../repositories/admin.repository';
import { courseService } from '../course.service';
import { adminService } from '../admin.service';
import { bookingService } from '../booking.service';

beforeEach(() => {
  vi.clearAllMocks();
});

afterEach(() => {
  vi.restoreAllMocks();
});

describe('Video Lesson Moderation & Protection (Option 1)', () => {
  const sampleLessons = [
    {
      lesson_id: 'les-approved',
      course_id: 'course-v1',
      title: 'Bài 1: Đã duyệt',
      description: 'Nội dung chuẩn',
      video_url: 'https://youtu.be/approved123',
      order_index: 1,
      approval_status: 'approved' as const,
      rejection_reason: null,
      reviewed_at: new Date('2026-12-09T10:00:00Z'),
      summary_status: 'completed' as const,
      ai_summary: { overview: 'Tóm tắt' },
      transcript: 'Lời giảng'
    },
    {
      lesson_id: 'les-pending',
      course_id: 'course-v1',
      title: 'Bài 2: Chờ duyệt',
      description: null,
      video_url: 'https://youtu.be/pending456',
      order_index: 2,
      approval_status: 'pending' as const,
      rejection_reason: null,
      reviewed_at: null,
      summary_status: 'none' as const,
      ai_summary: null,
      transcript: null
    },
    {
      lesson_id: 'les-rejected',
      course_id: 'course-v1',
      title: 'Bài 3: Bị từ chối',
      description: null,
      video_url: 'https://youtu.be/rejected789',
      order_index: 3,
      approval_status: 'rejected' as const,
      rejection_reason: 'Video mất tiếng ở phút thứ 5',
      reviewed_at: new Date('2026-12-09T11:00:00Z'),
      summary_status: 'none' as const,
      ai_summary: null,
      transcript: null
    }
  ];

  it('che toàn bộ video_url và ẩn bài chưa duyệt với khách / học viên chưa mua', () => {
    const guestView = sanitizeCourseLessonsForListing(sampleLessons, {
      includeUnapproved: false,
      canViewApprovedVideoUrl: false,
      canViewUnapprovedVideoUrl: false
    });

    expect(guestView).toHaveLength(1);
    expect(guestView[0].lesson_id).toBe('les-approved');
    expect(guestView[0].video_url).toBeNull();
    expect(guestView[0]).not.toHaveProperty('ai_summary');
  });

  it('cho học viên đã mua xem video_url bài đã duyệt và che video_url bài chờ duyệt/từ chối', () => {
    const studentView = sanitizeCourseLessonsForListing(sampleLessons, {
      includeUnapproved: true,
      canViewApprovedVideoUrl: true,
      canViewUnapprovedVideoUrl: false
    });

    expect(studentView).toHaveLength(3);
    expect(studentView[0].video_url).toBe('https://youtu.be/approved123');
    expect(studentView[1].video_url).toBeNull();
    expect(studentView[2].video_url).toBeNull();
    expect(studentView[2].rejection_reason).toBeNull();
  });

  it('hiển thị đầy đủ video_url và rejection_reason cho gia sư chủ khóa / admin', () => {
    const ownerView = sanitizeCourseLessonsForListing(sampleLessons, {
      includeUnapproved: true,
      canViewApprovedVideoUrl: true,
      canViewUnapprovedVideoUrl: true
    });

    expect(ownerView).toHaveLength(3);
    expect(ownerView[1].video_url).toBe('https://youtu.be/pending456');
    expect(ownerView[2].video_url).toBe('https://youtu.be/rejected789');
    expect(ownerView[2].rejection_reason).toBe('Video mất tiếng ở phút thứ 5');
  });

  it('addLesson trên khóa video luôn khởi tạo với approval_status = pending', async () => {
    vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
    vi.spyOn(courseRepository, 'findById').mockResolvedValue({
      course_id: 'course-v1',
      tutor_id: 'tutor-1',
      type: 'video',
      status: 'draft'
    } as never);
    const addSpy = vi.spyOn(courseRepository, 'addLesson').mockResolvedValue({
      ...sampleLessons[1],
      approval_status: 'pending'
    } as never);

    const created = await courseService.addLesson('user-tutor', 'course-v1', {
      title: 'Bài 2: Chờ duyệt',
      video_url: 'https://youtu.be/pending456',
      auto_summarize: false
    });

    expect(addSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        course_id: 'course-v1',
        approval_status: 'pending'
      })
    );
    expect(created.approval_status).toBe('pending');
  });

  it('updateLesson đổi video_url sẽ đưa về pending và tự đưa khóa published về draft nếu hết bài approved', async () => {
    vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
    vi.spyOn(courseRepository, 'findById').mockResolvedValue({
      course_id: 'course-v1',
      tutor_id: 'tutor-1',
      type: 'video',
      status: 'published'
    } as never);
    vi.spyOn(courseRepository, 'findLessonById').mockResolvedValue({
      ...sampleLessons[0],
      approval_status: 'approved'
    } as never);
    const updateLessonSpy = vi.spyOn(courseRepository, 'updateLesson').mockResolvedValue({
      ...sampleLessons[0],
      video_url: 'https://youtu.be/newvideo999',
      approval_status: 'pending',
      rejection_reason: null
    } as never);

    vi.spyOn(prisma.course, 'findUnique').mockResolvedValue({
      type: 'video',
      status: 'published'
    } as never);
    vi.spyOn(courseRepository, 'countApprovedLessons').mockResolvedValue(0);
    const courseUpdateSpy = vi.spyOn(prisma.course, 'update').mockResolvedValue({} as never);

    await courseService.updateLesson('user-tutor', 'course-v1', 'les-approved', {
      video_url: 'https://youtu.be/newvideo999',
      auto_summarize: false
    });

    expect(updateLessonSpy).toHaveBeenCalledWith(
      'les-approved',
      expect.objectContaining({
        video_url: 'https://youtu.be/newvideo999',
        approval_status: 'pending',
        rejection_reason: null,
        summary_status: 'none'
      })
    );
    expect(courseUpdateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { course_id: 'course-v1' },
        data: expect.objectContaining({ status: 'draft' })
      })
    );
  });

  it('chặn xuất bản hoặc mở bán khóa Video khi chưa có bài giảng nào được duyệt', async () => {
    vi.spyOn(tutorRepository, 'findByUserId').mockResolvedValue({ tutor_id: 'tutor-1' } as never);
    await expect(
      courseService.createCourse('user-tutor', {
        title: 'Khóa video mới',
        subject: 'Toán học',
        price: 300000,
        type: 'video',
        status: 'published'
      })
    ).rejects.toThrow(/ít nhất 1 bài giảng được Admin phê duyệt/);

    vi.spyOn(prisma.course, 'findUnique').mockResolvedValue({ type: 'video' } as never);
    vi.spyOn(prisma.courseLesson, 'count').mockResolvedValue(0);
    await expect(adminService.updateCourseStatus('course-v1', 'published')).rejects.toThrow(
      /ít nhất 1 bài giảng/
    );

    vi.spyOn(userRepository, 'findById').mockResolvedValue({ role: 'student' } as never);
    vi.spyOn(bookingRepository, 'findStudentProfileByUserId').mockResolvedValue({
      student_id: 'stu-1'
    } as never);
    vi.spyOn(courseRepository, 'findById').mockResolvedValue({
      course_id: 'course-v1',
      type: 'video',
      status: 'published',
      price: 300000,
      lessons: [sampleLessons[1]]
    } as never);
    await expect(bookingService.createBooking('user-stu', 'course-v1')).rejects.toThrow(
      /chưa có bài giảng nào được Admin phê duyệt/
    );
  });

  it('adminService.reviewLesson yêu cầu lý do khi từ chối và chuyển khóa về draft nếu không còn bài duyệt', async () => {
    await expect(adminService.reviewLesson('les-1', 'rejected', '   ')).rejects.toThrow(
      /lý do từ chối/
    );

    vi.spyOn(prisma.courseLesson, 'findUnique').mockResolvedValue({
      lesson_id: 'les-approved',
      course_id: 'course-v1'
    } as never);
    vi.spyOn(adminRepository, 'reviewLesson').mockResolvedValue({
      ...sampleLessons[0],
      approval_status: 'rejected',
      rejection_reason: 'Nội dung sai kiến thức'
    } as never);
    vi.spyOn(prisma.course, 'findUnique').mockResolvedValue({
      type: 'video',
      status: 'published'
    } as never);
    vi.spyOn(courseRepository, 'countApprovedLessons').mockResolvedValue(0);
    vi.spyOn(prisma.course, 'update').mockResolvedValue({} as never);

    const res = await adminService.reviewLesson(
      'les-approved',
      'rejected',
      'Nội dung sai kiến thức',
      'admin-1'
    );

    expect(res.course_reverted_to_draft).toBe(true);
    expect(res.lesson.approval_status).toBe('rejected');
  });
});

