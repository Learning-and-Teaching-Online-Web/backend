import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Quiz, QuizOption, QuizQuestion } from '@prisma/client';
import type { SaveQuizInput, SaveQuizQuestionInput } from '../quiz.repository';

interface MockDbStore {
  quizzes: Quiz[];
  questions: QuizQuestion[];
  options: QuizOption[];
}

interface MockTxClient {
  quiz: {
    create: ReturnType<typeof vi.fn>;
  };
  quizQuestion: {
    create: ReturnType<typeof vi.fn>;
  };
  quizOption: {
    create: ReturnType<typeof vi.fn>;
  };
}

const { committedDb, mockTx, mockTransaction } = vi.hoisted(() => {
  const store: MockDbStore = {
    quizzes: [],
    questions: [],
    options: []
  };

  let activeStore: MockDbStore = store;
  let quizSeq = 0;
  let questionSeq = 0;
  let optionSeq = 0;

  const tx: MockTxClient = {
    quiz: {
      create: vi.fn(async ({ data }: { data: Partial<Quiz> & { course_id: string; title: string } }): Promise<Quiz> => {
        quizSeq += 1;
        const created: Quiz = {
          quiz_id: `quiz-uuid-${quizSeq}`,
          course_id: data.course_id,
          title: data.title,
          description: data.description ?? null,
          time_limit_minutes: data.time_limit_minutes ?? null,
          max_attempts: data.max_attempts ?? 1,
          passing_score: data.passing_score ?? null,
          status: data.status ?? 'draft',
          generated_by_ai: data.generated_by_ai ?? false,
          ai_model_version: data.ai_model_version ?? null,
          created_at: new Date('2026-11-30T12:00:00Z')
        };
        activeStore.quizzes.push(created);
        return created;
      })
    },
    quizQuestion: {
      create: vi.fn(
        async ({
          data
        }: {
          data: Partial<QuizQuestion> & { quiz_id: string; question_text: string };
        }): Promise<QuizQuestion> => {
          questionSeq += 1;
          const created: QuizQuestion = {
            question_id: `question-uuid-${questionSeq}`,
            quiz_id: data.quiz_id,
            question_text: data.question_text,
            question_type: data.question_type ?? 'multiple_choice',
            explanation: data.explanation ?? null,
            points: data.points ?? 1,
            order_index: data.order_index ?? 0,
            created_at: new Date('2026-11-30T12:00:00Z')
          };
          activeStore.questions.push(created);
          return created;
        }
      )
    },
    quizOption: {
      create: vi.fn(
        async ({
          data
        }: {
          data: Partial<QuizOption> & { question_id: string; content: string };
        }): Promise<QuizOption> => {
          optionSeq += 1;
          const created: QuizOption = {
            option_id: `option-uuid-${optionSeq}`,
            question_id: data.question_id,
            content: data.content,
            is_correct: data.is_correct ?? false,
            order_index: data.order_index ?? 0,
            created_at: new Date('2026-11-30T12:00:00Z')
          };
          activeStore.options.push(created);
          return created;
        }
      )
    }
  };

  const transactionFn = vi.fn(async <T>(callback: (client: MockTxClient) => Promise<T>): Promise<T> => {
    const stagedStore: MockDbStore = {
      quizzes: [...store.quizzes],
      questions: [...store.questions],
      options: [...store.options]
    };

    const previousStore = activeStore;
    activeStore = stagedStore;

    try {
      const result = await callback(tx);
      // Commit only when the entire transaction callback succeeds
      store.quizzes = stagedStore.quizzes;
      store.questions = stagedStore.questions;
      store.options = stagedStore.options;
      return result;
    } catch (error) {
      // Rollback: discard stagedStore so committed store remains untouched
      throw error;
    } finally {
      activeStore = previousStore;
    }
  });

  return {
    committedDb: store,
    mockTx: tx,
    mockTransaction: transactionFn
  };
});

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: mockTransaction
  }
}));

import { quizRepository } from '../quiz.repository';

function buildFiveQuestionsPayload(): SaveQuizInput {
  const questions: SaveQuizQuestionInput[] = Array.from({ length: 5 }, (_, qIdx) => ({
    question_text: `Câu hỏi số ${qIdx + 1}?`,
    explanation: `Giải thích cho câu hỏi số ${qIdx + 1}.`,
    points: 2,
    options: [
      { content: `Đáp án A - câu ${qIdx + 1}`, is_correct: true },
      { content: `Đáp án B - câu ${qIdx + 1}`, is_correct: false },
      { content: `Đáp án C - câu ${qIdx + 1}`, is_correct: false },
      { content: `Đáp án D - câu ${qIdx + 1}`, is_correct: false }
    ]
  }));

  return {
    course_id: 'course-uuid-001',
    title: 'Đề kiểm tra React & TypeScript',
    description: 'Đề thi trắc nghiệm 5 câu do AI sinh.',
    time_limit_minutes: 15,
    max_attempts: 3,
    passing_score: 6,
    status: 'draft',
    generated_by_ai: true,
    ai_model_version: 'gemini-2.5-flash',
    questions
  };
}

describe('quizRepository.saveQuizWithQuestions [BE-D09]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    committedDb.quizzes = [];
    committedDb.questions = [];
    committedDb.options = [];
  });

  it('Test Case 1: Lưu 1 đề 5 câu ➜ prisma.$transaction được gọi với đúng 1 quiz, 5 questions, 20 options', async () => {
    const input = buildFiveQuestionsPayload();

    const savedQuiz = await quizRepository.saveQuizWithQuestions(input);

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockTx.quiz.create).toHaveBeenCalledTimes(1);
    expect(mockTx.quizQuestion.create).toHaveBeenCalledTimes(5);
    expect(mockTx.quizOption.create).toHaveBeenCalledTimes(20);

    expect(mockTx.quiz.create).toHaveBeenCalledWith({
      data: {
        course_id: 'course-uuid-001',
        title: 'Đề kiểm tra React & TypeScript',
        description: 'Đề thi trắc nghiệm 5 câu do AI sinh.',
        time_limit_minutes: 15,
        max_attempts: 3,
        passing_score: 6,
        status: 'draft',
        generated_by_ai: true,
        ai_model_version: 'gemini-2.5-flash'
      }
    });

    expect(savedQuiz.questions).toHaveLength(5);
    const totalOptions = savedQuiz.questions.reduce((sum, q) => sum + q.options.length, 0);
    expect(totalOptions).toBe(20);

    savedQuiz.questions.forEach((question, index) => {
      expect(question.quiz_id).toBe(savedQuiz.quiz_id);
      expect(question.order_index).toBe(index);
      expect(question.options).toHaveLength(4);
      question.options.forEach((opt, optIndex) => {
        expect(opt.question_id).toBe(question.question_id);
        expect(opt.order_index).toBe(optIndex);
      });
    });

    expect(committedDb.quizzes).toHaveLength(1);
    expect(committedDb.questions).toHaveLength(5);
    expect(committedDb.options).toHaveLength(20);
  });

  it('Test Case 2: Khi 1 câu hỏi bị lỗi ➜ Toàn bộ transaction phải rollback an toàn', async () => {
    const input = buildFiveQuestionsPayload();

    // Câu 1 & 2 thành công, câu 3 bị lỗi DB
    const defaultQuestionCreate = mockTx.quizQuestion.create.getMockImplementation();
    expect(defaultQuestionCreate).toBeDefined();

    mockTx.quizQuestion.create
      .mockImplementationOnce(defaultQuestionCreate!)
      .mockImplementationOnce(defaultQuestionCreate!)
      .mockRejectedValueOnce(new Error('DB constraint error on question 3'));

    await expect(quizRepository.saveQuizWithQuestions(input)).rejects.toThrow(
      'DB constraint error on question 3'
    );

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockTx.quiz.create).toHaveBeenCalledTimes(1);
    expect(mockTx.quizQuestion.create).toHaveBeenCalledTimes(3);
    // Chỉ 2 câu đầu tiên tạo 8 options trước khi câu 3 lỗi
    expect(mockTx.quizOption.create).toHaveBeenCalledTimes(8);

    // Dữ liệu đã commit phải hoàn toàn rỗng do transaction rollback
    expect(committedDb.quizzes).toHaveLength(0);
    expect(committedDb.questions).toHaveLength(0);
    expect(committedDb.options).toHaveLength(0);
  });
});
