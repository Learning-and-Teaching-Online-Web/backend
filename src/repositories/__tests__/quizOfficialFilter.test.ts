import { beforeEach, describe, expect, it, vi } from 'vitest';

// Prisma giả lập: không đụng DB thật
vi.mock('../../config/prisma', () => ({
  prisma: { quiz: { findFirst: vi.fn(async () => null), findMany: vi.fn(async () => []), updateMany: vi.fn(async () => ({ count: 0 })) } },
}));

import { prisma } from '../../config/prisma';
import { quizRepository } from '../quiz.repository';

const quiz = (prisma as unknown as { quiz: Record<string, ReturnType<typeof vi.fn>> }).quiz;

beforeEach(() => vi.clearAllMocks());

describe('Đề Quiz chung chính thức không lẫn với đề luyện tập học viên tự sinh', () => {
  it('lấy đề chung của bài học chỉ xét đề chính thức (max_attempts = 0)', async () => {
    await quizRepository.findPublishedQuizByLessonId('lesson-1');
    expect(quiz.findFirst.mock.calls[0][0].where).toEqual({ lesson_id: 'lesson-1', status: 'published', max_attempts: 0 });
  });

  it('danh sách đề chung theo khóa chỉ xét đề chính thức', async () => {
    await quizRepository.findPublishedLessonQuizzesByCourseId('course-1');
    expect(quiz.findMany.mock.calls[0][0].where).toMatchObject({ course_id: 'course-1', max_attempts: 0 });
  });

  it('gia sư tạo lại đề chỉ lưu trữ đề chính thức cũ, không đụng đề luyện tập của học viên', async () => {
    await quizRepository.archiveQuizzesByLessonId('lesson-1');
    expect(quiz.updateMany.mock.calls[0][0].where).toEqual({ lesson_id: 'lesson-1', status: 'published', max_attempts: 0 });
  });
});
