import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Response } from 'express';
import { Prisma } from '@prisma/client';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import type { AttemptDetailResult } from '../../services/quiz.service';
import type { QuizAttemptDetailRecord } from '../../repositories/quiz.repository';

// Mock Prisma và Repository hoàn toàn độc lập, không kết nối DB thật
vi.mock('../../config/prisma', () => ({
  prisma: {}
}));

vi.mock('../../repositories/quiz.repository', () => ({
  quizRepository: {
    findAttemptDetailById: vi.fn(),
    findStudentProfileByUserId: vi.fn()
  }
}));

import { quizRepository } from '../../repositories/quiz.repository';
import { quizController } from '../quiz.controller';

interface AttemptDetailApiJsonResponse {
  success: boolean;
  data?: AttemptDetailResult;
  error?: string;
}

type MockResponse = Response & {
  _status: number;
  _json: AttemptDetailApiJsonResponse;
};

function createMockResponse(): MockResponse {
  const res = {
    _status: 0,
    _json: { success: false } as AttemptDetailApiJsonResponse
  } as unknown as MockResponse;

  res.status = vi.fn().mockImplementation((code: number) => {
    res._status = code;
    return res;
  }) as unknown as MockResponse['status'];

  res.json = vi.fn().mockImplementation((data: AttemptDetailApiJsonResponse) => {
    res._json = data;
    return res;
  }) as unknown as MockResponse['json'];

  return res;
}

function createMockRequest(
  attemptId: string | undefined,
  userId?: string
): AuthenticatedRequest {
  return {
    params: attemptId !== undefined ? { attemptId } : {},
    user: userId ? { id: userId, role: 'student' } : undefined
  } as unknown as AuthenticatedRequest;
}

const OWNER_USER_ID = 'user-student-owner-001';
const OWNER_STUDENT_ID = 'student-profile-owner-001';
const OTHER_USER_ID = 'user-student-other-002';
const OTHER_STUDENT_ID = 'student-profile-other-002';
const MOCK_ATTEMPT_ID = 'attempt-uuid-1111';
const MOCK_QUIZ_ID = 'quiz-uuid-2222';
const MOCK_COURSE_ID = 'course-uuid-3333';

const MOCK_ATTEMPT_DETAIL_RECORD: QuizAttemptDetailRecord = {
  attempt_id: MOCK_ATTEMPT_ID,
  student_id: OWNER_STUDENT_ID,
  quiz_id: MOCK_QUIZ_ID,
  score: new Prisma.Decimal(10),
  total_points: 10,
  answers_json: [
    {
      question_id: 'q-1',
      selected_option_id: 'opt-1a',
      correct_option_id: 'opt-1a',
      is_correct: true
    }
  ],
  duration_seconds: 120,
  is_passed: true,
  started_at: new Date('2026-11-30T10:00:00.000Z'),
  completed_at: new Date('2026-11-30T10:02:00.000Z'),
  created_at: new Date('2026-11-30T10:02:00.000Z'),
  quiz: {
    quiz_id: MOCK_QUIZ_ID,
    course_id: MOCK_COURSE_ID,
    title: 'Kiểm tra Đạo hàm cơ bản',
    description: 'Đề kiểm tra 15 phút',
    time_limit_minutes: 15,
    max_attempts: 3,
    passing_score: 5,
    status: 'published',
    generated_by_ai: false,
    ai_model_version: null,
    created_at: new Date('2026-11-29T08:00:00.000Z'),
    course: {
      course_id: MOCK_COURSE_ID,
      title: 'Toán 12 - Giải tích'
    },
    questions: [
      {
        question_id: 'q-1',
        quiz_id: MOCK_QUIZ_ID,
        question_text: 'Đạo hàm của hàm số y = x^2 là gì?',
        question_type: 'multiple_choice',
        explanation: 'Áp dụng công thức (x^n)\' = n * x^(n-1), suy ra (x^2)\' = 2x.',
        points: 1,
        order_index: 0,
        created_at: new Date('2026-11-29T08:00:00.000Z'),
        options: [
          {
            option_id: 'opt-1a',
            question_id: 'q-1',
            content: '2x',
            is_correct: true,
            order_index: 0,
            created_at: new Date('2026-11-29T08:00:00.000Z')
          },
          {
            option_id: 'opt-1b',
            question_id: 'q-1',
            content: 'x',
            is_correct: false,
            order_index: 1,
            created_at: new Date('2026-11-29T08:00:00.000Z')
          }
        ]
      }
    ]
  }
};

describe('Get Attempt Detail & Security Tests [BE-D11]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('Test Case 1: Học sinh xem lại bài thi của chính mình ➜ Trả về 200 kèm đáp án đúng và lời giải thích', async () => {
    vi.mocked(quizRepository.findAttemptDetailById).mockResolvedValue(MOCK_ATTEMPT_DETAIL_RECORD);
    vi.mocked(quizRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: OWNER_STUDENT_ID,
      user_id: OWNER_USER_ID
    } as Awaited<ReturnType<typeof quizRepository.findStudentProfileByUserId>>);

    const req = createMockRequest(MOCK_ATTEMPT_ID, OWNER_USER_ID);
    const res = createMockResponse();

    await quizController.getAttemptDetail(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res._json.success).toBe(true);
    expect(res._json.data).toBeDefined();
    expect(res._json.data?.attempt_id).toBe(MOCK_ATTEMPT_ID);
    expect(res._json.data?.quiz_title).toBe('Kiểm tra Đạo hàm cơ bản');
    expect(res._json.data?.course_title).toBe('Toán 12 - Giải tích');
    expect(res._json.data?.score).toBe(10);
    expect(res._json.data?.is_passed).toBe(true);

    const questions = res._json.data?.questions ?? [];
    expect(questions).toHaveLength(1);
    expect(questions[0].selected_option_id).toBe('opt-1a');
    expect(questions[0].correct_option_id).toBe('opt-1a');
    expect(questions[0].is_correct).toBe(true);
    expect(questions[0].explanation).toBe(
      'Áp dụng công thức (x^n)\' = n * x^(n-1), suy ra (x^2)\' = 2x.'
    );

    const correctOptions = questions[0].options.filter((opt) => opt.is_correct);
    expect(correctOptions).toHaveLength(1);
    expect(correctOptions[0].option_id).toBe('opt-1a');
  });

  it('Test Case 2: Học sinh này cố xem bài thi của học sinh khác ➜ Bị chặn 403 Forbidden', async () => {
    vi.mocked(quizRepository.findAttemptDetailById).mockResolvedValue(MOCK_ATTEMPT_DETAIL_RECORD);
    vi.mocked(quizRepository.findStudentProfileByUserId).mockResolvedValue({
      student_id: OTHER_STUDENT_ID,
      user_id: OTHER_USER_ID
    } as Awaited<ReturnType<typeof quizRepository.findStudentProfileByUserId>>);

    const req = createMockRequest(MOCK_ATTEMPT_ID, OTHER_USER_ID);
    const res = createMockResponse();

    await quizController.getAttemptDetail(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res._json.success).toBe(false);
    expect(res._json.data).toBeUndefined();
    expect(res._json.error).toContain('không có quyền');
  });

  it('Trả về 403 Forbidden nếu người dùng chưa có StudentProfile', async () => {
    vi.mocked(quizRepository.findAttemptDetailById).mockResolvedValue(MOCK_ATTEMPT_DETAIL_RECORD);
    vi.mocked(quizRepository.findStudentProfileByUserId).mockResolvedValue(null);

    const req = createMockRequest(MOCK_ATTEMPT_ID, OTHER_USER_ID);
    const res = createMockResponse();

    await quizController.getAttemptDetail(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(res._json.success).toBe(false);
    expect(res._json.data).toBeUndefined();
  });

  it('Trả về 404 Not Found khi không tìm thấy lượt làm bài', async () => {
    vi.mocked(quizRepository.findAttemptDetailById).mockResolvedValue(null);

    const req = createMockRequest('non-existent-attempt-id', OWNER_USER_ID);
    const res = createMockResponse();

    await quizController.getAttemptDetail(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res._json.success).toBe(false);
  });

  it('Trả về 401 Unauthorized khi thiếu thông tin xác thực người dùng', async () => {
    const req = createMockRequest(MOCK_ATTEMPT_ID, undefined);
    const res = createMockResponse();

    await quizController.getAttemptDetail(req, res);

    expect(res.status).toHaveBeenCalledWith(401);
    expect(res._json.success).toBe(false);
    expect(quizRepository.findAttemptDetailById).not.toHaveBeenCalled();
  });

  it('Trả về 400 Bad Request khi thiếu attemptId', async () => {
    const req = createMockRequest('   ', OWNER_USER_ID);
    const res = createMockResponse();

    await quizController.getAttemptDetail(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res._json.success).toBe(false);
    expect(quizRepository.findAttemptDetailById).not.toHaveBeenCalled();
  });
});
