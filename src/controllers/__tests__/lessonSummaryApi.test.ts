import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import type { Response } from 'express';
import { describe, it, expect, vi, beforeEach } from 'vitest';
import type { AuthenticatedRequest } from '../../middlewares/auth.middleware';

const {
  mockFindTutorByUserId,
  mockFindCourseById,
  mockAddLesson,
  mockFindLessonById,
  mockUpdateLesson,
  mockUpdateLessonSummary,
  mockHasStudentCourseAccess,
  mockProcessLessonSummary,
  mockQuizFindCourseById,
  mockQuizFindLessonForQuizById,
  mockSaveQuizWithQuestions,
  mockGenerateQuizRawJson,
  mockParseQuizAiResponse
} = vi.hoisted(() => ({
  mockFindTutorByUserId: vi.fn(),
  mockFindCourseById: vi.fn(),
  mockAddLesson: vi.fn(),
  mockFindLessonById: vi.fn(),
  mockUpdateLesson: vi.fn(),
  mockUpdateLessonSummary: vi.fn(),
  mockHasStudentCourseAccess: vi.fn(),
  mockProcessLessonSummary: vi.fn(),
  mockQuizFindCourseById: vi.fn(),
  mockQuizFindLessonForQuizById: vi.fn(),
  mockSaveQuizWithQuestions: vi.fn(),
  mockGenerateQuizRawJson: vi.fn(),
  mockParseQuizAiResponse: vi.fn()
}));

vi.mock('../../repositories/tutor.repository', () => ({
  tutorRepository: {
    findByUserId: mockFindTutorByUserId
  }
}));

vi.mock('../../repositories/course.repository', async () => {
  const actual = await vi.importActual<typeof import('../../repositories/course.repository')>(
    '../../repositories/course.repository'
  );
  return {
    ...actual,
    courseRepository: {
      findById: mockFindCourseById,
      addLesson: mockAddLesson,
      findLessonById: mockFindLessonById,
      updateLesson: mockUpdateLesson,
      updateLessonSummary: mockUpdateLessonSummary,
      hasStudentCourseAccess: mockHasStudentCourseAccess
    }
  };
});

vi.mock('../../services/lessonSummary.service', () => ({
  MAX_GEMINI_FILE_BYTES: 2 * 1024 * 1024 * 1024,
  lessonSummaryService: {
    processLessonSummary: mockProcessLessonSummary
  }
}));

vi.mock('../../repositories/quiz.repository', () => ({
  quizRepository: {
    findCourseById: mockQuizFindCourseById,
    findLessonForQuizById: mockQuizFindLessonForQuizById,
    saveQuizWithQuestions: mockSaveQuizWithQuestions
  }
}));

vi.mock('../../services/ai.service', () => ({
  aiService: {
    generateQuizRawJson: mockGenerateQuizRawJson
  },
  parseQuizAiResponse: mockParseQuizAiResponse
}));

vi.mock('../../config/env', () => ({
  env: {
    geminiModel: 'gemini-2.5-flash'
  }
}));

import { sanitizeCourseLessonsForListing } from '../../repositories/course.repository';
import { courseController } from '../course.controller';
import { quizController } from '../quiz.controller';

interface JsonResponsePayload {
  success: boolean;
  message?: string;
  data?: Record<string, unknown>;
  error?: string;
}

type MockRes = Response & {
  _status: number;
  _json: JsonResponsePayload;
};

function createMockRes(): MockRes {
  const res = {
    _status: 0,
    _json: { success: false } as JsonResponsePayload
  } as unknown as MockRes;

  res.status = vi.fn().mockImplementation((code: number) => {
    res._status = code;
    return res;
  }) as unknown as MockRes['status'];

  res.json = vi.fn().mockImplementation((payload: JsonResponsePayload) => {
    res._json = payload;
    return res;
  }) as unknown as MockRes['json'];

  return res;
}

function createMockReq(options: {
  userId?: string;
  role?: string;
  params?: Record<string, string>;
  body?: Record<string, unknown>;
  file?: Express.Multer.File;
}): AuthenticatedRequest {
  return {
    user: options.userId ? { id: options.userId, role: options.role || 'student' } : undefined,
    params: options.params || {},
    body: options.body || {},
    file: options.file
  } as unknown as AuthenticatedRequest;
}

const SAMPLE_AI_SUMMARY = {
  overview: 'Bài giảng trình bày khái niệm giới hạn và đạo hàm.',
  key_points: ['Định nghĩa giới hạn hữu hạn', 'Đạo hàm tại một điểm'],
  keywords: ['giới hạn', 'đạo hàm'],
  timestamps: [{ time: '00:00', title: 'Mở đầu', detail: 'Giới thiệu khái niệm.' }]
};

describe('Lesson Summary API & Quiz Generation [BE-SUM-02]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockProcessLessonSummary.mockResolvedValue({
      lesson_id: 'lesson-1',
      summary_status: 'completed'
    });
  });

  it('POST /lessons với auto_summarize = true + file tạm: trả 201 với processing và kích hoạt AI nền', async () => {
    mockFindTutorByUserId.mockResolvedValue({ tutor_id: 'tutor-1' });
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 200000 });
    mockAddLesson.mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Bài 1: Đạo hàm',
      description: 'Mô tả',
      video_url: 'https://youtu.be/unlisted123',
      order_index: 1,
      summary_status: 'processing',
      ai_summary: null,
      transcript: null,
      summary_error: null,
      summary_model: null,
      summary_updated_at: null,
      created_at: new Date(),
      updated_at: new Date()
    });

    const mockReq = createMockReq({
      userId: 'user-tutor-1',
      role: 'tutor',
      params: { id: 'course-1' },
      body: {
        title: 'Bài 1: Đạo hàm',
        video_url: 'https://youtu.be/unlisted123',
        auto_summarize: 'true'
      },
      file: {
        path: 'C:/tmp/mock-lesson.mp3',
        mimetype: 'audio/mpeg',
        originalname: 'bai-1.mp3'
      } as Express.Multer.File
    });
    const res = createMockRes();

    await courseController.addLesson(mockReq, res);

    expect(res._status).toBe(201);
    expect(res._json.success).toBe(true);
    expect(res._json.data?.summary_status).toBe('processing');
    expect(res._json.data).not.toHaveProperty('ai_summary');
    expect(res._json.data).not.toHaveProperty('transcript');
    expect(mockAddLesson).toHaveBeenCalledWith(
      expect.objectContaining({
        course_id: 'course-1',
        summary_status: 'processing'
      })
    );
    expect(mockProcessLessonSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        lessonId: 'lesson-1',
        tempFile: expect.objectContaining({
          filePath: 'C:/tmp/mock-lesson.mp3',
          mimeType: 'audio/mpeg',
          cleanupTempFile: true
        })
      })
    );
  });

  it('POST /lessons thất bại quyền sở hữu khi kèm file tạm: xóa file tạm ngay lập tức', async () => {
    const orphanPath = path.join(os.tmpdir(), `orphan-upload-${Date.now()}.mp4`);
    await fs.writeFile(orphanPath, Buffer.from('temp-data'));

    mockFindTutorByUserId.mockResolvedValue({ tutor_id: 'tutor-other' });
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 200000 });

    const mockReq = createMockReq({
      userId: 'user-tutor-other',
      role: 'tutor',
      params: { id: 'course-1' },
      body: { title: 'Bài 1', video_url: 'https://youtube.com/watch?v=12345678901' },
      file: { path: orphanPath, mimetype: 'video/mp4', originalname: 'orphan.mp4' } as Express.Multer.File
    });
    const res = createMockRes();

    await courseController.addLesson(mockReq, res);

    expect(res._status).toBe(403);
    expect(mockProcessLessonSummary).not.toHaveBeenCalled();
    await expect(fs.stat(orphanPath)).rejects.toThrow();
  });

  it('POST /lessons/:lessonId/summarize trả 202 Accepted và chạy AI nền cho gia sư chủ khóa', async () => {
    mockFindTutorByUserId.mockResolvedValue({ tutor_id: 'tutor-1' });
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 200000 });
    mockFindLessonById.mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Bài 1',
      video_url: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
    });
    mockUpdateLessonSummary.mockResolvedValue({
      lesson_id: 'lesson-1',
      summary_status: 'processing'
    });

    const req = createMockReq({
      userId: 'user-tutor-1',
      role: 'tutor',
      params: { id: 'course-1', lessonId: 'lesson-1' }
    });
    const res = createMockRes();

    await courseController.summarizeLesson(req, res);

    expect(res._status).toBe(202);
    expect(res._json.success).toBe(true);
    expect(res._json.data).toEqual({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      summary_status: 'processing'
    });
    expect(mockUpdateLessonSummary).toHaveBeenCalledWith('lesson-1', {
      summary_status: 'processing',
      summary_error: null
    });
    expect(mockProcessLessonSummary).toHaveBeenCalledWith(
      expect.objectContaining({
        lessonId: 'lesson-1',
        videoUrl: 'https://www.youtube.com/watch?v=dQw4w9WgXcQ'
      })
    );
  });

  it('PATCH /lessons/:lessonId/summary cho phép gia sư chỉnh sửa nội dung tóm tắt và transcript', async () => {
    mockFindTutorByUserId.mockResolvedValue({ tutor_id: 'tutor-1' });
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 200000 });
    mockFindLessonById.mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Bài 1',
      ai_summary: SAMPLE_AI_SUMMARY,
      transcript: 'Bản cũ'
    });
    mockUpdateLessonSummary.mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Bài 1',
      summary_status: 'completed',
      ai_summary: {
        ...SAMPLE_AI_SUMMARY,
        overview: 'Nội dung gia sư đã chỉnh sửa chuẩn xác hơn.'
      },
      transcript: 'Bản transcript mới đã chỉnh tay.',
      summary_error: null,
      summary_model: 'gemini-2.5-flash',
      summary_updated_at: new Date('2026-12-01T09:00:00Z')
    });

    const req = createMockReq({
      userId: 'user-tutor-1',
      role: 'tutor',
      params: { id: 'course-1', lessonId: 'lesson-1' },
      body: {
        overview: 'Nội dung gia sư đã chỉnh sửa chuẩn xác hơn.',
        transcript: 'Bản transcript mới đã chỉnh tay.'
      }
    });
    const res = createMockRes();

    await courseController.updateLessonSummary(req, res);

    expect(res._status).toBe(200);
    expect(res._json.success).toBe(true);
    expect(res._json.data?.summary_status).toBe('completed');
    expect((res._json.data?.ai_summary as { overview: string }).overview).toBe(
      'Nội dung gia sư đã chỉnh sửa chuẩn xác hơn.'
    );
    expect(mockUpdateLessonSummary).toHaveBeenCalledWith(
      'lesson-1',
      expect.objectContaining({
        summary_status: 'completed',
        summary_error: null,
        transcript: 'Bản transcript mới đã chỉnh tay.'
      })
    );
  });

  it('GET /lessons/:lessonId/summary: chặn 403 khi học sinh chưa mua khóa có phí, cho phép 200 khi đã mua', async () => {
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 500000 });
    mockFindLessonById.mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Bài 1',
      summary_status: 'completed',
      ai_summary: SAMPLE_AI_SUMMARY,
      transcript: 'Lời giảng đầy đủ',
      summary_error: null,
      summary_model: 'gemini-2.5-flash',
      summary_updated_at: new Date()
    });

    // Học sinh chưa mua khóa
    mockHasStudentCourseAccess.mockResolvedValueOnce(false);
    const unpaidReq = createMockReq({
      userId: 'student-unpaid',
      role: 'student',
      params: { id: 'course-1', lessonId: 'lesson-1' }
    });
    const unpaidRes = createMockRes();

    await courseController.getLessonSummary(unpaidReq, unpaidRes);
    expect(unpaidRes._status).toBe(403);
    expect(unpaidRes._json.success).toBe(false);

    // Học sinh đã thanh toán khóa
    mockHasStudentCourseAccess.mockResolvedValueOnce(true);
    const paidReq = createMockReq({
      userId: 'student-paid',
      role: 'student',
      params: { id: 'course-1', lessonId: 'lesson-1' }
    });
    const paidRes = createMockRes();

    await courseController.getLessonSummary(paidReq, paidRes);
    expect(paidRes._status).toBe(200);
    expect(paidRes._json.success).toBe(true);
    expect(paidRes._json.data?.ai_summary).toEqual(SAMPLE_AI_SUMMARY);
    expect(paidRes._json.data?.transcript).toBe('Lời giảng đầy đủ');
  });

  it('sanitizeCourseLessonsForListing ẩn ai_summary và transcript khỏi GET /courses/:id public', () => {
    const sanitized = sanitizeCourseLessonsForListing([
      {
        lesson_id: 'lesson-1',
        course_id: 'course-1',
        title: 'Bài 1',
        description: 'Mô tả',
        video_url: 'https://youtu.be/abc12345678',
        order_index: 1,
        summary_status: 'completed',
        ai_summary: SAMPLE_AI_SUMMARY,
        transcript: 'Nội dung bí mật chỉ dành cho người mua khóa',
        summary_error: null,
        summary_model: 'gemini-2.5-flash',
        summary_updated_at: new Date('2026-12-01T00:00:00Z'),
        created_at: new Date(),
        updated_at: new Date()
      }
    ]);

    expect(sanitized).toHaveLength(1);
    expect(sanitized[0].has_ai_summary).toBe(true);
    expect(sanitized[0].summary_status).toBe('completed');
    expect(sanitized[0]).not.toHaveProperty('ai_summary');
    expect(sanitized[0]).not.toHaveProperty('transcript');
  });

  it('POST /api/quizzes/generate với lessonId: nhúng ai_summary + transcript vào prompt và lưu lesson_id', async () => {
    mockQuizFindCourseById.mockResolvedValue({ course_id: 'course-1', title: 'Toán 12' });
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 300000 });
    mockHasStudentCourseAccess.mockResolvedValue(true);
    mockQuizFindLessonForQuizById.mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Bài 1: Đạo hàm',
      description: null,
      summary_status: 'completed',
      ai_summary: SAMPLE_AI_SUMMARY,
      transcript: 'Trích đoạn lời giảng về quy tắc đạo hàm hàm hợp.'
    });
    mockGenerateQuizRawJson.mockResolvedValue('{"title":"Quiz Đạo hàm","questions":[]}');
    mockParseQuizAiResponse.mockReturnValue({
      title: 'Quiz Đạo hàm',
      questions: [
        {
          question_text: 'Đạo hàm của x^2 là gì?',
          explanation: 'Áp dụng công thức (x^n)\' = n*x^(n-1).',
          options: [
            { content: '2x', is_correct: true },
            { content: 'x', is_correct: false },
            { content: 'x^2', is_correct: false },
            { content: '2', is_correct: false }
          ]
        }
      ]
    });
    mockSaveQuizWithQuestions.mockResolvedValue({
      quiz_id: 'quiz-99',
      course_id: 'course-1',
      lesson_id: 'lesson-1',
      title: 'Quiz Đạo hàm',
      questions: []
    });

    const req = createMockReq({
      userId: 'student-paid',
      role: 'student',
      body: {
        courseId: 'course-1',
        lessonId: 'lesson-1',
        topic: 'Bài 1: Đạo hàm',
        difficulty: 'medium',
        numQuestions: 5
      }
    });
    const res = createMockRes();

    await quizController.generateQuiz(req, res);

    expect(res._status).toBe(200);
    expect(res._json.success).toBe(true);
    expect(mockGenerateQuizRawJson).toHaveBeenCalledWith(
      expect.objectContaining({
        topic: 'Bài 1: Đạo hàm',
        lessonTitle: 'Bài 1: Đạo hàm',
        lessonSummaryContext: expect.stringContaining(SAMPLE_AI_SUMMARY.overview)
      })
    );
    expect(mockGenerateQuizRawJson).toHaveBeenCalledWith(
      expect.objectContaining({
        lessonSummaryContext: expect.stringContaining('quy tắc đạo hàm hàm hợp')
      })
    );
    expect(mockSaveQuizWithQuestions).toHaveBeenCalledWith(
      expect.objectContaining({
        course_id: 'course-1',
        lesson_id: 'lesson-1'
      })
    );
  });

  it('POST /api/quizzes/generate với lessonId thuộc khóa khác hoặc chưa mua khóa: trả 400 / 403', async () => {
    mockQuizFindCourseById.mockResolvedValue({ course_id: 'course-1', title: 'Toán 12' });
    mockFindCourseById.mockResolvedValue({ course_id: 'course-1', tutor_id: 'tutor-1', price: 300000 });

    // 1. Học sinh chưa mua khóa -> 403
    mockHasStudentCourseAccess.mockResolvedValueOnce(false);
    const unpaidRes = createMockRes();
    await quizController.generateQuiz(
      createMockReq({
        userId: 'student-unpaid',
        role: 'student',
        body: { courseId: 'course-1', lessonId: 'lesson-1', topic: 'Đạo hàm' }
      }),
      unpaidRes
    );
    expect(unpaidRes._status).toBe(403);
    expect(mockGenerateQuizRawJson).not.toHaveBeenCalled();

    // 2. lessonId không thuộc courseId -> 400
    mockHasStudentCourseAccess.mockResolvedValueOnce(true);
    mockQuizFindLessonForQuizById.mockResolvedValueOnce({
      lesson_id: 'lesson-other',
      course_id: 'course-999',
      title: 'Bài khóa khác',
      description: null,
      summary_status: 'completed',
      ai_summary: SAMPLE_AI_SUMMARY,
      transcript: null
    });
    const wrongCourseRes = createMockRes();
    await quizController.generateQuiz(
      createMockReq({
        userId: 'student-paid',
        role: 'student',
        body: { courseId: 'course-1', lessonId: 'lesson-other', topic: 'Đạo hàm' }
      }),
      wrongCourseRes
    );
    expect(wrongCourseRes._status).toBe(400);
    expect(mockGenerateQuizRawJson).not.toHaveBeenCalled();
  });
});
