import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock hoàn toàn: không đụng DB thật
vi.mock('../../config/prisma', () => ({
  prisma: { quiz: { findUnique: vi.fn() } },
}));
vi.mock('../../repositories/quiz.repository', () => ({
  quizRepository: {
    findQuizWithQuestionsById: vi.fn(),
    findStudentProfileByUserId: vi.fn(),
    createStudentProfile: vi.fn(),
  },
}));
vi.mock('../../services/course.service', () => ({
  courseService: { verifyCourseAccessForUser: vi.fn() },
}));
vi.mock('../../services/quiz.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../../services/quiz.service')>();
  return { ...actual, quizService: { ...actual.quizService, submitQuiz: vi.fn() } };
});

import { prisma } from '../../config/prisma';
import { quizRepository } from '../../repositories/quiz.repository';
import { courseService } from '../../services/course.service';
import { quizService } from '../../services/quiz.service';
import { CourseServiceError } from '../../types/lessonSummary.types';
import { quizController } from '../quiz.controller';

const verifyAccess = courseService.verifyCourseAccessForUser as unknown as ReturnType<typeof vi.fn>;
const repo = quizRepository as unknown as Record<string, ReturnType<typeof vi.fn>>;

function mockRes() {
  const res: { statusCode: number; body: any; status: (c: number) => any; json: (b: any) => any } = {
    statusCode: 200,
    body: undefined,
    status(code: number) { res.statusCode = code; return res; },
    json(body: any) { res.body = body; return res; },
  };
  return res;
}

const QUIZ = { quiz_id: 'q1', course_id: 'c-paid', title: 'Đề 1', questions: [] };
const student = { id: 'stu-u', role: 'student' };

beforeEach(() => {
  vi.clearAllMocks();
  repo.findQuizWithQuestionsById.mockResolvedValue(QUIZ);
  repo.findStudentProfileByUserId.mockResolvedValue({ student_id: 'st1' });
  (prisma as any).quiz.findUnique.mockResolvedValue({ course_id: 'c-paid' });
});

describe('GET /quizzes/:id: lấy đề', () => {
  it('học viên chưa thanh toán khóa ➜ 403, không trả đề', async () => {
    verifyAccess.mockRejectedValue(new CourseServiceError(403, 'Bạn cần đăng ký và thanh toán khóa học này'));
    const res = mockRes();
    await quizController.getQuizForTaking({ user: student, params: { id: 'q1' } } as never, res as never);
    expect(res.statusCode).toBe(403);
    expect(res.body.data).toBeUndefined();
    expect(verifyAccess).toHaveBeenCalledWith('stu-u', 'student', 'c-paid');
  });

  it('học viên đã có quyền học ➜ 200', async () => {
    verifyAccess.mockResolvedValue({ course_id: 'c-paid' });
    const res = mockRes();
    await quizController.getQuizForTaking({ user: student, params: { id: 'q1' } } as never, res as never);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true);
  });
});

describe('POST /quizzes/:id/submit: nộp bài', () => {
  it('không có quyền học khóa ➜ 403, không chấm điểm', async () => {
    verifyAccess.mockRejectedValue(new CourseServiceError(403, 'Bạn cần đăng ký và thanh toán khóa học này'));
    const res = mockRes();
    await quizController.submitQuiz({ user: student, params: { id: 'q1' }, body: { answers: [] } } as never, res as never);
    expect(res.statusCode).toBe(403);
    expect(quizService.submitQuiz).not.toHaveBeenCalled();
  });

  it('quiz không tồn tại ➜ 404', async () => {
    (prisma as any).quiz.findUnique.mockResolvedValue(null);
    const res = mockRes();
    await quizController.submitQuiz({ user: student, params: { id: 'nope' }, body: { answers: [] } } as never, res as never);
    expect(res.statusCode).toBe(404);
    expect(quizService.submitQuiz).not.toHaveBeenCalled();
  });
});
