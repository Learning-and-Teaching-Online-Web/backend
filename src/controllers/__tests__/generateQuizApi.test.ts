import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Response } from 'express';
import { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import type { AiQuizOption, AiQuizQuestion, GeneratedQuizPayload } from '../../types/ai.types';

// 1. Mock hàm gọi Gemini và parser để test API độc lập, không tốn quota
vi.mock('../../services/ai.service', () => ({
  aiService: {
    generateQuizRawJson: vi.fn()
  },
  parseQuizAiResponse: vi.fn()
}));

import { aiService, parseQuizAiResponse } from '../../services/ai.service';
import { quizController } from '../quiz.controller';

interface QuizApiJsonResponse {
  success: boolean;
  data?: GeneratedQuizPayload;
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

function createMockRequest(body: Record<string, unknown>): AuthenticatedRequest {
  return {
    body,
    user: { id: 'user-uuid-001', role: 'tutor' }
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

const MOCK_RAW_JSON = JSON.stringify(MOCK_QUIZ_PAYLOAD);

describe('Generate Quiz API [BE-D08]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Test Case 1: Gửi payload hợp lệ ➜ Trả về 200 kèm mảng câu hỏi trắc nghiệm (mỗi câu có 4 đáp án A-B-C-D)
  // =========================================================================
  it('Test Case 1: Gửi payload hợp lệ ➜ Trả về 200 kèm mảng câu hỏi trắc nghiệm (4 đáp án A-B-C-D)', async () => {
    vi.mocked(aiService.generateQuizRawJson).mockResolvedValue(MOCK_RAW_JSON);
    vi.mocked(parseQuizAiResponse).mockReturnValue(MOCK_QUIZ_PAYLOAD);

    const req = createMockRequest({
      topic: 'React Hooks',
      difficulty: 'medium',
      numQuestions: 5
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(200);
    expect(res._json.success).toBe(true);
    expect(res._json.data).toBeDefined();
    expect(res._json.data?.title).toBe('Kiểm tra React Hooks');
    expect(Array.isArray(res._json.data?.questions)).toBe(true);
    expect(res._json.data?.questions).toHaveLength(2);

    res._json.data?.questions.forEach((question: AiQuizQuestion) => {
      expect(question.options).toHaveLength(4);
      expect(question.question_text).toBeTruthy();
      expect(question.explanation).toBeTruthy();

      const correctOptions = question.options.filter((opt: AiQuizOption) => opt.is_correct);
      expect(correctOptions).toHaveLength(1);
    });

    expect(aiService.generateQuizRawJson).toHaveBeenCalledWith({
      topic: 'React Hooks',
      difficulty: 'medium',
      numQuestions: 5,
      courseTitle: undefined
    });
    expect(parseQuizAiResponse).toHaveBeenCalledWith(MOCK_RAW_JSON);
  });

  // =========================================================================
  // Test Case 2: Gửi thiếu topic ➜ Trả về mã lỗi 400 Bad Request
  // =========================================================================
  it('Test Case 2: Gửi thiếu topic ➜ Trả về mã lỗi 400 Bad Request', async () => {
    const req = createMockRequest({
      difficulty: 'easy',
      numQuestions: 3
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res._json.success).toBe(false);
    expect(res._json.error).toContain('topic');
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
    expect(parseQuizAiResponse).not.toHaveBeenCalled();
  });

  it('Test Case 2b: Gửi topic rỗng hoặc chỉ có khoảng trắng ➜ Trả về mã lỗi 400 Bad Request', async () => {
    const req = createMockRequest({
      topic: '   '
    });
    const res = createMockResponse();

    await quizController.generateQuiz(req, res);

    expect(res.status).toHaveBeenCalledWith(400);
    expect(res._json.success).toBe(false);
    expect(res._json.error).toContain('topic');
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();
    expect(parseQuizAiResponse).not.toHaveBeenCalled();
  });
});
