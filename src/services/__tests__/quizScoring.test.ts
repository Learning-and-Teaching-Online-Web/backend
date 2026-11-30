import { describe, it, expect, vi, beforeEach } from 'vitest';
import { Prisma, type QuizAttempt } from '@prisma/client';
import {
  calculateQuizScore,
  quizService,
  QuizServiceError,
  type SubmitAnswerInput
} from '../quiz.service';
import {
  quizRepository,
  type SavedQuizWithQuestions
} from '../../repositories/quiz.repository';

// Mock quizRepository theo quy định: không chạm Database thật
vi.mock('../../repositories/quiz.repository', () => ({
  quizRepository: {
    findQuizWithQuestionsById: vi.fn(),
    countAttemptsByStudentAndQuiz: vi.fn(),
    insertAttempt: vi.fn()
  }
}));

function buildMockQuiz(
  questionCount = 10,
  passingScore: number | null = 5,
  maxAttempts = 3
): SavedQuizWithQuestions {
  const now = new Date('2026-11-30T10:00:00Z');
  const quizId = 'quiz-uuid-001';

  const questions = Array.from({ length: questionCount }, (_, qIndex) => {
    const questionId = `question-${qIndex + 1}`;
    return {
      question_id: questionId,
      quiz_id: quizId,
      question_text: `Câu hỏi số ${qIndex + 1}`,
      question_type: 'multiple_choice' as const,
      explanation: `Giải thích câu ${qIndex + 1}`,
      points: 1,
      order_index: qIndex,
      created_at: now,
      options: [
        {
          option_id: `${questionId}-opt-a`,
          question_id: questionId,
          content: 'Đáp án A (Đúng)',
          is_correct: true,
          order_index: 0,
          created_at: now
        },
        {
          option_id: `${questionId}-opt-b`,
          question_id: questionId,
          content: 'Đáp án B (Sai)',
          is_correct: false,
          order_index: 1,
          created_at: now
        },
        {
          option_id: `${questionId}-opt-c`,
          question_id: questionId,
          content: 'Đáp án C (Sai)',
          is_correct: false,
          order_index: 2,
          created_at: now
        },
        {
          option_id: `${questionId}-opt-d`,
          question_id: questionId,
          content: 'Đáp án D (Sai)',
          is_correct: false,
          order_index: 3,
          created_at: now
        }
      ]
    };
  });

  return {
    quiz_id: quizId,
    course_id: 'course-uuid-001',
    title: 'Kiểm tra 15 phút',
    description: 'Bài kiểm tra trắc nghiệm 1 đáp án đúng',
    time_limit_minutes: 15,
    max_attempts: maxAttempts,
    passing_score: passingScore,
    status: 'published',
    generated_by_ai: false,
    ai_model_version: null,
    created_at: now,
    questions
  };
}

function buildMockAnswers(
  quiz: SavedQuizWithQuestions,
  correctCount: number
): SubmitAnswerInput[] {
  return quiz.questions.map((question, index) => {
    const targetOption =
      index < correctCount
        ? question.options.find((opt) => opt.is_correct === true)
        : question.options.find((opt) => opt.is_correct === false);

    if (!targetOption) {
      throw new Error(`Missing mock option for ${question.question_id}`);
    }

    return {
      question_id: question.question_id,
      selected_option_id: targetOption.option_id
    };
  });
}

function buildMockAttempt(
  quizId: string,
  studentId: string,
  score: number,
  isPassed: boolean
): QuizAttempt {
  const now = new Date('2026-11-30T10:10:00Z');
  return {
    attempt_id: 'attempt-uuid-001',
    student_id: studentId,
    quiz_id: quizId,
    score: new Prisma.Decimal(score),
    total_points: 10,
    answers_json: [],
    duration_seconds: 300,
    is_passed: isPassed,
    started_at: now,
    completed_at: now,
    created_at: now
  };
}

describe('quizService — Chấm điểm bài thi [BE-D10]', () => {
  const mockStudentId = 'student-uuid-001';
  const mockQuizId = 'quiz-uuid-001';

  beforeEach(() => {
    vi.clearAllMocks();
  });

  // =========================================================================
  // Test Case 1: Đề 10 câu, trả lời đúng 7 câu -> 7.0/10, is_passed = true
  // =========================================================================
  it('Test Case 1: Đề 10 câu, học sinh trả lời đúng 7 câu ➜ Điểm 7.0/10, is_passed = true', async () => {
    const mockQuiz = buildMockQuiz(10, 5, 3);
    const answers = buildMockAnswers(mockQuiz, 7);
    const mockAttempt = buildMockAttempt(mockQuizId, mockStudentId, 7, true);

    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(mockQuiz);
    vi.mocked(quizRepository.countAttemptsByStudentAndQuiz).mockResolvedValue(0);
    vi.mocked(quizRepository.insertAttempt).mockResolvedValue(mockAttempt);

    const result = await quizService.submitQuiz({
      quizId: mockQuizId,
      studentId: mockStudentId,
      answers,
      durationSeconds: 300
    });

    expect(result.score).toBe(7);
    expect(result.total_points).toBe(10);
    expect(result.correct_count).toBe(7);
    expect(result.total_questions).toBe(10);
    expect(result.is_passed).toBe(true);
    expect(result.attempt).toEqual(mockAttempt);

    expect(quizRepository.insertAttempt).toHaveBeenCalledTimes(1);
    expect(quizRepository.insertAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        student_id: mockStudentId,
        quiz_id: mockQuizId,
        score: 7,
        total_points: 10,
        is_passed: true,
        duration_seconds: 300
      })
    );
  });

  // =========================================================================
  // Test Case 2: Đề 10 câu, trả lời đúng 2 câu -> 2.0/10, is_passed = false
  // =========================================================================
  it('Test Case 2: Đề 10 câu, học sinh trả lời đúng 2 câu ➜ Điểm 2.0/10, is_passed = false', async () => {
    const mockQuiz = buildMockQuiz(10, 5, 3);
    const answers = buildMockAnswers(mockQuiz, 2);
    const mockAttempt = buildMockAttempt(mockQuizId, mockStudentId, 2, false);

    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(mockQuiz);
    vi.mocked(quizRepository.countAttemptsByStudentAndQuiz).mockResolvedValue(0);
    vi.mocked(quizRepository.insertAttempt).mockResolvedValue(mockAttempt);

    const result = await quizService.submitQuiz({
      quizId: mockQuizId,
      studentId: mockStudentId,
      answers
    });

    expect(result.score).toBe(2);
    expect(result.total_points).toBe(10);
    expect(result.correct_count).toBe(2);
    expect(result.total_questions).toBe(10);
    expect(result.is_passed).toBe(false);
    expect(quizRepository.insertAttempt).toHaveBeenCalledWith(
      expect.objectContaining({
        score: 2,
        total_points: 10,
        is_passed: false
      })
    );
  });

  // =========================================================================
  // Edge Cases: Kiểm soát dữ liệu & chống gian lận
  // =========================================================================
  it('Không cộng dồn điểm nếu gửi trùng question_id và bỏ qua option_id không thuộc câu hỏi', () => {
    const mockQuiz = buildMockQuiz(10, 5, 3);
    const q1 = mockQuiz.questions[0];
    const q1Correct = q1.options.find((o) => o.is_correct)!;
    const q2 = mockQuiz.questions[1];

    const result = calculateQuizScore(mockQuiz, [
      // Gửi lặp câu 1 đúng 3 lần
      { question_id: q1.question_id, selected_option_id: q1Correct.option_id },
      { question_id: q1.question_id, selected_option_id: q1Correct.option_id },
      { question_id: q1.question_id, selected_option_id: q1Correct.option_id },
      // Gửi option của câu 1 cho câu 2
      { question_id: q2.question_id, selected_option_id: q1Correct.option_id }
    ]);

    expect(result.correct_count).toBe(1);
    expect(result.score).toBe(1);
    expect(result.is_passed).toBe(false);
  });

  it('Ném lỗi có kiểm soát nếu câu hỏi có 0 hoặc >= 2 đáp án is_correct = true', () => {
    const invalidQuiz = buildMockQuiz(1, 5, 3);
    // Tạo tình huống dữ liệu lỗi: 2 đáp án đúng trong cùng 1 câu
    invalidQuiz.questions[0].options[1].is_correct = true;

    expect(() => calculateQuizScore(invalidQuiz, [])).toThrowError(QuizServiceError);
  });

  it('Ném lỗi 404 khi quiz không tồn tại', async () => {
    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(null);

    await expect(
      quizService.submitQuiz({
        quizId: 'non-existent-quiz',
        studentId: mockStudentId,
        answers: []
      })
    ).rejects.toMatchObject({
      statusCode: 404
    });
  });

  it('Ném lỗi 403 khi học sinh đã hết số lượt làm bài (max_attempts)', async () => {
    const mockQuiz = buildMockQuiz(10, 5, 2);
    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(mockQuiz);
    vi.mocked(quizRepository.countAttemptsByStudentAndQuiz).mockResolvedValue(2);

    await expect(
      quizService.submitQuiz({
        quizId: mockQuizId,
        studentId: mockStudentId,
        answers: []
      })
    ).rejects.toMatchObject({
      statusCode: 403
    });

    expect(quizRepository.insertAttempt).not.toHaveBeenCalled();
  });
});
