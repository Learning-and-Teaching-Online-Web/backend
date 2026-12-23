import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Response } from 'express';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import type { GeneratedQuizPayload } from '../../types/ai.types';
import type { SavedQuizWithQuestions } from '../../repositories/quiz.repository';

// 1. Mock hàm gọi Gemini, parser, env và quizRepository để test API độc lập
vi.mock('../../services/ai.service', () => ({
  aiService: {
    generateQuizRawJson: vi.fn()
  },
  parseQuizAiResponse: vi.fn()
}));

vi.mock('../../config/env', () => ({
  env: {
    geminiModel: 'gemini-2.5-flash'
  }
}));

vi.mock('../../repositories/quiz.repository', () => ({
  quizRepository: {
    findCourseById: vi.fn(),
    findApprovedLessonsForCourseQuiz: vi.fn(),
    saveQuizWithQuestions: vi.fn(),
    findQuizWithQuestionsById: vi.fn()
  }
}));

vi.mock('../../services/course.service', () => ({
  courseService: {
    verifyCourseAccessForUser: vi.fn().mockResolvedValue(undefined)
  }
}));

import { aiService, parseQuizAiResponse } from '../../services/ai.service';
import { quizRepository } from '../../repositories/quiz.repository';
import { courseService } from '../../services/course.service';
import { CourseServiceError } from '../../types/lessonSummary.types';
import { quizController } from '../quiz.controller';

interface SanitizedQuizOption {
  option_id: string;
  question_id: string;
  content: string;
  order_index: number;
  is_correct?: boolean;
}

interface SanitizedQuizQuestion {
  question_id: string;
  quiz_id: string;
  question_text: string;
  question_type: string;
  points: number;
  order_index: number;
  explanation?: string | null;
  options: SanitizedQuizOption[];
}

interface QuizApiResponseData {
  quiz_id?: string;
  course_id?: string;
  title: string;
  generated_by_ai?: boolean;
  questions: SanitizedQuizQuestion[];
}

interface QuizApiJsonResponse {
  success: boolean;
  data?: QuizApiResponseData;
  error?: string;
}

type MockResponse = Response & {
  _status: number;
  _json: QuizApiJsonResponse;
};

function createMockResponse(): MockResponse {
  const res = {
    _status: 0,
    _json: { success: false } as QuizApiJsonResponse
  } as unknown as MockResponse;

  res.status = vi.fn().mockImplementation((code: number) => {
    res._status = code;
    return res;
  }) as unknown as MockResponse['status'];

  res.json = vi.fn().mockImplementation((data: QuizApiJsonResponse) => {
    res._json = data;
    return res;
  }) as unknown as MockResponse['json'];

  return res;
}

function createMockRequest(
  body: Record<string, unknown>,
  params: Record<string, string> = {}
): AuthenticatedRequest {
  return {
    body,
    params,
    user: { id: 'user-uuid-001', role: 'student' }
  } as unknown as AuthenticatedRequest;
}

const MOCK_QUIZ_PAYLOAD: GeneratedQuizPayload = {
  title: 'Kiểm tra React Hooks',
  questions: [
    {
      question_text: 'Hook nào dùng để quản lý state trong function component?',
      explanation: 'useState cho phép khai báo và cập nhật state trong function component.',
      options: [
        { content: 'useState', is_correct: true },
        { content: 'useMemo', is_correct: false },
        { content: 'useRef', is_correct: false },
        { content: 'useCallback', is_correct: false }
      ]
    },
    {
      question_text: 'Hook nào dùng để xử lý side-effect trong React?',
      explanation: 'useEffect chạy sau mỗi lần render để xử lý side-effect.',
      options: [
        { content: 'useEffect', is_correct: true },
        { content: 'useState', is_correct: false },
        { content: 'useContext', is_correct: false },
        { content: 'useReducer', is_correct: false }
      ]
    }
  ]
};

const NOW = new Date('2026-11-30T15:00:00Z');

const MOCK_SAVED_QUIZ: SavedQuizWithQuestions = {
  quiz_id: 'quiz-uuid-123',
  course_id: 'course-uuid-001',
  title: MOCK_QUIZ_PAYLOAD.title,
  description: 'Đề thi trắc nghiệm AI chủ đề "React Hooks"',
  time_limit_minutes: null,
  max_attempts: 5,
  passing_score: 5,
  status: 'published',
  generated_by_ai: true,
  ai_model_version: 'gemini-2.5-flash',
  created_at: NOW,
  questions: MOCK_QUIZ_PAYLOAD.questions.map((q, qIdx) => {
    const questionId = `question-uuid-${qIdx + 1}`;
    return {
      question_id: questionId,
      quiz_id: 'quiz-uuid-123',
      question_text: q.question_text,
      question_type: 'multiple_choice',
      explanation: q.explanation,
      points: 1,
      order_index: qIdx,
      created_at: NOW,
      options: q.options.map((opt, optIdx) => ({
        option_id: `option-uuid-${qIdx + 1}-${optIdx + 1}`,
        question_id: questionId,
        content: opt.content,
        is_correct: opt.is_correct,
        order_index: optIdx,
        created_at: NOW
      }))
    };
  })
};

const MOCK_RAW_JSON = JSON.stringify(MOCK_QUIZ_PAYLOAD);

describe('Generate Quiz API & Flow Integration [BE-D08 + BE-D09]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Test Case 1: Gửi payload hợp lệ ➜ Sinh đề AI, lưu DB qua transaction & trả về 200 kèm quiz_id
  // =========================================================================
  it('Test Case 1: Gửi payload hợp lệ ➜ Trả về 200 kèm quiz_id, question_id, option_id sau khi lưu DB', async () => {
    vi.mocked(quizRepository.findCourseById).mockResolvedValue({
      course_id: 'course-uuid-001',
      title: 'ReactJS Toàn Tập'
    });
    vi.mocked(aiService.generateQuizRawJson).mockResolvedValue(MOCK_RAW_JSON);
    vi.mocked(parseQuizAiResponse).mockReturnValue(MOCK_QUIZ_PAYLOAD);
    vi.mocked(quizRepository.saveQuizWithQuestions).mockResolvedValue(MOCK_SAVED_QUIZ);

    const req = createMockRequest({
      courseId: 'course-uuid-001',
      topic: 'React Hooks',
      difficulty: 'medium',
      numQuestions: 5
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res._json.success).toBe(true);
    expect(res._json.data?.quiz_id).toBe('quiz-uuid-123');
    expect(res._json.data?.course_id).toBe('course-uuid-001');
    expect(res._json.data?.title).toBe('Kiểm tra React Hooks');
    expect(res._json.data?.questions).toHaveLength(2);

    // Học viên nhận đề KHÔNG kèm đáp án đúng/giải thích (đáp án chỉ trả về sau khi nộp bài)
    res._json.data?.questions.forEach((question) => {
      expect(question.question_id).toBeTruthy();
      expect(question.options).toHaveLength(4);
      expect(question.question_text).toBeTruthy();
      expect(question.explanation).toBeUndefined();
      question.options.forEach((opt) => {
        expect(opt.option_id).toBeTruthy();
        expect(opt.is_correct).toBeUndefined();
      });
    });
    expect(courseService.verifyCourseAccessForUser).toHaveBeenCalledWith(
      'user-uuid-001',
      'student',
      'course-uuid-001'
    );

    expect(quizRepository.findCourseById).toHaveBeenCalledWith('course-uuid-001');
    expect(aiService.generateQuizRawJson).toHaveBeenCalledWith({
      topic: 'React Hooks',
      difficulty: 'medium',
      numQuestions: 5,
      courseTitle: 'ReactJS Toàn Tập'
    });
    expect(parseQuizAiResponse).toHaveBeenCalledWith(MOCK_RAW_JSON);
    expect(quizRepository.saveQuizWithQuestions).toHaveBeenCalledWith(
      expect.objectContaining({
        course_id: 'course-uuid-001',
        title: 'Kiểm tra React Hooks',
        status: 'published',
        generated_by_ai: true,
        ai_model_version: 'gemini-2.5-flash',
        questions: MOCK_QUIZ_PAYLOAD.questions
      })
    );
  });

  // =========================================================================
  // Test Case 2: Validate thiếu topic / thiếu courseId ➜ 400 Bad Request
  // =========================================================================
  it('Test Case 2: Gửi thiếu topic ➜ Trả về mã lỗi 400 Bad Request', async () => {
    const req = createMockRequest({
      courseId: 'course-uuid-001',
      difficulty: 'easy',
      numQuestions: 3
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res._json.success).toBe(false);
    expect(res._json.error).toContain('topic');
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
    expect(quizRepository.saveQuizWithQuestions).not.toHaveBeenCalled();
  });

  it('Test Case 2b: Gửi topic rỗng hoặc chỉ có khoảng trắng ➜ Trả về mã lỗi 400 Bad Request', async () => {
    const req = createMockRequest({
      courseId: 'course-uuid-001',
      topic: '   '
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res._json.success).toBe(false);
    expect(res._json.error).toContain('topic');
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
  });

  it('Test Case 3: Gửi thiếu courseId ➜ Trả về mã lỗi 400 Bad Request', async () => {
    const req = createMockRequest({
      topic: 'React Hooks',
      difficulty: 'medium',
      numQuestions: 5
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res._json.success).toBe(false);
    expect(res._json.error).toContain('courseId');
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
    expect(quizRepository.saveQuizWithQuestions).not.toHaveBeenCalled();
  });

  it('Test Case 4: courseId không tồn tại trong hệ thống ➜ Trả về 404 Not Found', async () => {
    vi.mocked(quizRepository.findCourseById).mockResolvedValue(null);

    const req = createMockRequest({
      courseId: 'non-existent-course',
      topic: 'React Hooks'
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res._json.success).toBe(false);
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
    expect(quizRepository.saveQuizWithQuestions).not.toHaveBeenCalled();
  });

  it('Test Case 4b: sinh đề cả khóa khi chưa có quyền học khóa ➜ 403, không gọi AI và không lưu đề', async () => {
    vi.mocked(quizRepository.findCourseById).mockResolvedValue({
      course_id: 'course-uuid-001',
      title: 'ReactJS Toàn Tập'
    } as never);
    vi.mocked(courseService.verifyCourseAccessForUser).mockRejectedValueOnce(
      new CourseServiceError(403, 'Bạn cần đăng ký và thanh toán khóa học này')
    );

    const req = createMockRequest({ courseId: 'course-uuid-001' });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(403);
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
    expect(quizRepository.saveQuizWithQuestions).not.toHaveBeenCalled();
  });

  it('Test Case 5: GET /api/quizzes/:id trả về đề thi để làm bài và ẩn is_correct + explanation', async () => {
    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(MOCK_SAVED_QUIZ);

    const req = createMockRequest({}, { id: 'quiz-uuid-123' });
    const res = createMockResponse();

    await quizController.getQuizForTaking(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res._json.success).toBe(true);
    expect(res._json.data?.quiz_id).toBe('quiz-uuid-123');
    expect(res._json.data?.questions).toHaveLength(2);

    res._json.data?.questions.forEach((question) => {
      expect(question.explanation).toBeUndefined();
      question.options.forEach((opt) => {
        expect(opt.option_id).toBeTruthy();
        expect(opt.is_correct).toBeUndefined();
      });
    });
  });

  it('Test Case 6: GET /api/quizzes/:id không tồn tại ➜ Trả về 404 Not Found', async () => {
    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(null);

    const req = createMockRequest({}, { id: 'missing-quiz' });
    const res = createMockResponse();

    await quizController.getQuizForTaking(req, res);

    expect(res.status).toHaveBeenCalledWith(404);
    expect(res._json.success).toBe(false);
  });

  it('Test Case 7: Sinh đề từ nhiều bài giảng video (lessonIds) không cần nhập topic và lưu nguồn video + giây', async () => {
    vi.mocked(quizRepository.findCourseById).mockResolvedValue({
      course_id: 'course-uuid-001',
      title: 'Lập trình C++ từ cơ bản đến nâng cao'
    });
    vi.mocked(quizRepository.findApprovedLessonsForCourseQuiz).mockResolvedValue([
      {
        lesson_id: 'lesson-cpp-1',
        course_id: 'course-uuid-001',
        title: 'Biến và kiểu dữ liệu C++',
        description: null,
        order_index: 1,
        approval_status: 'approved',
        summary_status: 'completed',
        ai_summary: {
          overview: 'Giới thiệu biến int, double trong C++',
          key_points: ['Biến int chiếm 4 byte'],
          keywords: ['int', 'double'],
          timestamps: [{ time: '02:10', title: 'Kiểu int', detail: 'Giải thích kích thước int' }]
        },
        transcript: '[02:10] Kiểu int trong C++ thường chiếm 4 byte.'
      },
      {
        lesson_id: 'lesson-cpp-2',
        course_id: 'course-uuid-001',
        title: 'Con trỏ trong C++',
        description: null,
        order_index: 2,
        approval_status: 'approved',
        summary_status: 'completed',
        ai_summary: {
          overview: 'Giới thiệu toán tử & và *',
          key_points: ['& lấy địa chỉ biến'],
          keywords: ['pointer'],
          timestamps: [{ time: '03:45', title: 'Toán tử &', detail: 'Lấy địa chỉ vùng nhớ' }]
        },
        transcript: '[03:45] Toán tử & dùng để lấy địa chỉ của biến.'
      }
    ]);

    vi.mocked(aiService.generateQuizRawJson).mockResolvedValue('{"title":"Ôn tập C++"}');
    vi.mocked(parseQuizAiResponse).mockReturnValue({
      title: 'Ôn tập C++ 2 bài giảng',
      questions: [
        {
          question_text: 'Toán tử nào lấy địa chỉ biến trong C++?',
          explanation: 'Theo bài giảng Con trỏ trong C++, toán tử & lấy địa chỉ biến.',
          source_lesson_id: 'lesson-cpp-2',
          source_timestamp_seconds: 225,
          options: [
            { content: '&', is_correct: true },
            { content: '*', is_correct: false },
            { content: '->', is_correct: false },
            { content: '::', is_correct: false }
          ]
        }
      ]
    });

    const req = createMockRequest({
      courseId: 'course-uuid-001',
      lessonIds: ['lesson-cpp-1', 'lesson-cpp-2'],
      difficulty: 'medium',
      numQuestions: 5
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res._json.success).toBe(true);
    expect(aiService.generateQuizRawJson).toHaveBeenCalledWith(
      expect.objectContaining({
        lessonContexts: expect.arrayContaining([
          expect.objectContaining({ lessonId: 'lesson-cpp-1', orderIndex: 1 }),
          expect.objectContaining({ lessonId: 'lesson-cpp-2', orderIndex: 2 })
        ])
      })
    );
    expect(quizRepository.saveQuizWithQuestions).toHaveBeenCalledWith(
      expect.objectContaining({
        questions: [
          expect.objectContaining({
            source_lesson_id: 'lesson-cpp-2',
            source_timestamp_seconds: 225
          })
        ]
      })
    );
  });
});
