import type { Response } from 'express';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthenticatedRequest } from '../../middlewares/auth.middleware';

const {
  mockCourseFindUnique,
  mockStudentProfileFindUnique,
  mockBookingFindFirst,
  mockCreateComment,
  mockFindCommentsByCourseId
} = vi.hoisted(() => ({
  mockCourseFindUnique: vi.fn(),
  mockStudentProfileFindUnique: vi.fn(),
  mockBookingFindFirst: vi.fn(),
  mockCreateComment: vi.fn(),
  mockFindCommentsByCourseId: vi.fn()
}));

vi.mock('../../config/prisma', () => ({
  prisma: {
    course: { findUnique: mockCourseFindUnique },
    studentProfile: { findUnique: mockStudentProfileFindUnique },
    booking: { findFirst: mockBookingFindFirst }
  }
}));

vi.mock('../../repositories/courseComment.repository', () => ({
  courseCommentRepository: {
    findByCourseId: mockFindCommentsByCourseId,
    create: mockCreateComment
  }
}));

import { courseCommentController } from '../courseComment.controller';

type MockRes = Response & {
  _status: number;
  _json: Record<string, any>;
};

function createMockRes(): MockRes {
  const res = {
    _status: 0,
    _json: {}
  } as unknown as MockRes;

  res.status = vi.fn().mockImplementation((code: number) => {
    res._status = code;
    return res;
  }) as unknown as MockRes['status'];

  res.json = vi.fn().mockImplementation((payload: Record<string, any>) => {
    res._json = payload;
    return res;
  }) as unknown as MockRes['json'];

  return res;
}

function createReq(options: {
  userId?: string;
  role?: string;
  courseId?: string;
  body?: Record<string, unknown>;
}): AuthenticatedRequest {
  return {
    user: options.userId
      ? { id: options.userId, role: options.role || 'student' }
      : undefined,
    params: { courseId: options.courseId || 'course-1' },
    body: options.body || {}
  } as unknown as AuthenticatedRequest;
}

describe('courseCommentController role & Q&A vs Review rules', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockCourseFindUnique.mockResolvedValue({
      course_id: 'course-1',
      type: 'video',
      price: 300000
    });
  });

  it('chặn 403 khi Tutor hoặc Admin gửi bình luận/đánh giá', async () => {
    const tutorRes = createMockRes();
    await courseCommentController.create(
      createReq({ userId: 'u-tutor', role: 'tutor', body: { content: 'Hay quá', rating: 5 } }),
      tutorRes
    );
    expect(tutorRes._status).toBe(403);
    expect(mockCreateComment).not.toHaveBeenCalled();

    const adminRes = createMockRes();
    await courseCommentController.create(
      createReq({ userId: 'u-admin', role: 'admin', body: { content: 'Thử comment' } }),
      adminRes
    );
    expect(adminRes._status).toBe(403);
    expect(mockCreateComment).not.toHaveBeenCalled();
  });

  it('cho phép Học viên chưa mua khóa học gửi bình luận Hỏi đáp (không có rating)', async () => {
    mockStudentProfileFindUnique.mockResolvedValue({ student_id: 'stu-1' });
    mockCreateComment.mockResolvedValue({
      comment_id: 'cmt-qa-1',
      content: 'Khóa này có bài tập thực hành không ạ?',
      rating: null
    });

    const res = createMockRes();
    await courseCommentController.create(
      createReq({
        userId: 'u-stu-1',
        role: 'student',
        body: { content: 'Khóa này có bài tập thực hành không ạ?' }
      }),
      res
    );

    expect(res._status).toBe(201);
    expect(res._json.success).toBe(true);
    expect(mockCreateComment).toHaveBeenCalledWith({
      course_id: 'course-1',
      user_id: 'u-stu-1',
      content: 'Khóa này có bài tập thực hành không ạ?'
    });
  });

  it('chặn 403 khi Học viên chưa mua khóa học gửi Đánh giá có sao', async () => {
    mockStudentProfileFindUnique.mockResolvedValue({ student_id: 'stu-1' });
    mockBookingFindFirst.mockResolvedValue(null);

    const res = createMockRes();
    await courseCommentController.create(
      createReq({
        userId: 'u-stu-1',
        role: 'student',
        body: { content: 'Rất tốt!', rating: 5 }
      }),
      res
    );

    expect(res._status).toBe(403);
    expect(res._json.error).toContain('chưa đăng ký mua khóa học');
    expect(mockCreateComment).not.toHaveBeenCalled();
  });

  it('cho phép Học viên đã thanh toán khóa Video gửi Đánh giá có sao', async () => {
    mockStudentProfileFindUnique.mockResolvedValue({ student_id: 'stu-1' });
    mockBookingFindFirst.mockResolvedValue({
      booking_id: 'bk-1',
      payment_status: 'paid',
      status: 'confirmed'
    });
    mockCreateComment.mockResolvedValue({
      comment_id: 'cmt-rev-1',
      content: 'Bài giảng dễ hiểu!',
      rating: 5
    });

    const res = createMockRes();
    await courseCommentController.create(
      createReq({
        userId: 'u-stu-1',
        role: 'student',
        body: { content: 'Bài giảng dễ hiểu!', rating: 5 }
      }),
      res
    );

    expect(res._status).toBe(201);
    expect(mockCreateComment).toHaveBeenCalledWith({
      course_id: 'course-1',
      user_id: 'u-stu-1',
      content: 'Bài giảng dễ hiểu!',
      rating: 5
    });
  });
});

