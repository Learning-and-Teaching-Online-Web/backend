import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { SavedQuizWithQuestions } from '../../repositories/quiz.repository';

vi.mock('../../repositories/quiz.repository', () => ({
  quizRepository: {
    findLessonWithCourseForQuiz: vi.fn(),
    findPublishedQuizByLessonId: vi.fn(),
    findPublishedLessonQuizzesByCourseId: vi.fn(),
    archiveQuizzesByLessonId: vi.fn(),
    saveQuizWithQuestions: vi.fn(),
    findQuizWithQuestionsById: vi.fn(),
    countAttemptsByStudentAndQuiz: vi.fn(),
    insertAttempt: vi.fn(),
    markLessonQuizPassed: vi.fn()
  }
}));

vi.mock('../../repositories/tutor.repository', () => ({
  tutorRepository: {
    findByUserId: vi.fn()
  }
}));

vi.mock('../course.service', () => ({
  courseService: {
    verifyCourseAccessForUser: vi.fn()
  }
}));

vi.mock('../ai.service', () => ({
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

import { quizRepository } from '../../repositories/quiz.repository';
import { tutorRepository } from '../../repositories/tutor.repository';
import { courseService } from '../course.service';
import { aiService, parseQuizAiResponse } from '../ai.service';
import { quizService } from '../quiz.service';
import { sharedLessonQuizService } from '../sharedLessonQuiz.service';

const NOW = new Date('2026-12-10T08:00:00Z');

function makeSavedQuiz(overrides: Partial<SavedQuizWithQuestions> = {}): SavedQuizWithQuestions {
  return {
    quiz_id: 'quiz-shared-1',
    course_id: 'course-1',
    lesson_id: 'lesson-1',
    title: 'Kiểm tra Buổi 1',
    description: 'Đề chuẩn bài học',
    time_limit_minutes: null,
    max_attempts: 0,
    passing_score: 5,
    status: 'published',
    generated_by_ai: true,
    ai_model_version: 'gemini-2.5-flash',
    created_at: NOW,
    questions: [
      {
        question_id: 'q1',
        quiz_id: 'quiz-shared-1',
        question_text: 'Câu 1?',
        question_type: 'multiple_choice',
        explanation: 'Giải thích đáp án đúng',
        points: 1,
        order_index: 0,
        created_at: NOW,
        options: [
          { option_id: 'q1-a', question_id: 'q1', content: 'A', is_correct: true, order_index: 0, created_at: NOW },
          { option_id: 'q1-b', question_id: 'q1', content: 'B', is_correct: false, order_index: 1, created_at: NOW }
        ]
      }
    ],
    ...overrides
  };
}

describe('sharedLessonQuizService & lesson completion on submitQuiz', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('tái sử dụng 1 đề Quiz chung đã xuất bản cho mọi học viên (không gọi lại Gemini)', async () => {
    vi.mocked(quizRepository.findLessonWithCourseForQuiz).mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Buổi 1',
      description: 'Giới thiệu',
      approval_status: 'approved',
      summary_status: 'completed',
      ai_summary: { overview: 'Nội dung tóm tắt' },
      transcript: null,
      course: { course_id: 'course-1', title: 'C++', tutor_id: 'tutor-1' }
    });
    vi.mocked(courseService.verifyCourseAccessForUser).mockResolvedValue({} as never);
    vi.mocked(quizRepository.findPublishedQuizByLessonId).mockResolvedValue(makeSavedQuiz());

    const studentView = await sharedLessonQuizService.getOrGenerateSharedLessonQuiz(
      'lesson-1',
      'user-student-1',
      'student'
    );

    expect(studentView.reused).toBe(true);
    expect(studentView.quiz.quiz_id).toBe('quiz-shared-1');
    expect((studentView.quiz.questions[0].options[0] as { is_correct?: boolean }).is_correct).toBeUndefined();
    expect(aiService.generateQuizRawJson).not.toHaveBeenCalled();

    // Gia sư CHỦ khóa (tutor-1) thấy đáp án
    vi.mocked(tutorRepository.findByUserId).mockResolvedValue({ tutor_id: 'tutor-1' } as never);
    const tutorView = await sharedLessonQuizService.getOrGenerateSharedLessonQuiz(
      'lesson-1',
      'user-tutor-1',
      'tutor'
    );
    expect(tutorView.reused).toBe(true);
    expect((tutorView.quiz.questions[0].options[0] as { is_correct?: boolean }).is_correct).toBe(true);
    expect((tutorView.quiz.questions[0] as { explanation?: string | null }).explanation).toBe(
      'Giải thích đáp án đúng'
    );

    // Gia sư KHÁC (vd: học khóa miễn phí) chỉ thấy đề như học viên, không thấy đáp án
    vi.mocked(tutorRepository.findByUserId).mockResolvedValue({ tutor_id: 'tutor-other' } as never);
    const otherTutorView = await sharedLessonQuizService.getOrGenerateSharedLessonQuiz(
      'lesson-1',
      'user-tutor-2',
      'tutor'
    );
    expect((otherTutorView.quiz.questions[0].options[0] as { is_correct?: boolean }).is_correct).toBeUndefined();
  });

  it('tự sinh 1 đề Quiz chung khi bài đã approved nhưng chưa có đề và chặn bài chưa duyệt', async () => {
    vi.mocked(quizRepository.findLessonWithCourseForQuiz).mockResolvedValue({
      lesson_id: 'lesson-pending',
      course_id: 'course-1',
      title: 'Buổi chờ duyệt',
      description: null,
      approval_status: 'pending',
      summary_status: 'none',
      ai_summary: null,
      transcript: null,
      course: { course_id: 'course-1', title: 'C++', tutor_id: 'tutor-1' }
    });
    vi.mocked(courseService.verifyCourseAccessForUser).mockResolvedValue({} as never);

    await expect(
      sharedLessonQuizService.getOrGenerateSharedLessonQuiz('lesson-pending', 'stu-1', 'student')
    ).rejects.toMatchObject({ statusCode: 403 });

    vi.mocked(quizRepository.findLessonWithCourseForQuiz).mockResolvedValue({
      lesson_id: 'lesson-2',
      course_id: 'course-1',
      title: 'Buổi 2',
      description: 'Vòng lặp',
      approval_status: 'approved',
      summary_status: 'completed',
      ai_summary: { overview: 'For & While' },
      transcript: null,
      course: { course_id: 'course-1', title: 'C++', tutor_id: 'tutor-1' }
    });
    vi.mocked(quizRepository.findPublishedQuizByLessonId).mockResolvedValue(null);
    vi.mocked(aiService.generateQuizRawJson).mockResolvedValue('{"title":"Quiz 2","questions":[]}');
    vi.mocked(parseQuizAiResponse).mockReturnValue({
      title: 'Quiz Buổi 2',
      questions: [
        {
          question_text: 'For là gì?',
          explanation: 'Vòng lặp',
          options: [
            { content: 'Lặp', is_correct: true },
            { content: 'Rẽ nhánh', is_correct: false }
          ]
        }
      ]
    });
    vi.mocked(quizRepository.saveQuizWithQuestions).mockResolvedValue(
      makeSavedQuiz({ quiz_id: 'quiz-new-2', lesson_id: 'lesson-2', title: 'Quiz Buổi 2' })
    );

    const created = await sharedLessonQuizService.getOrGenerateSharedLessonQuiz(
      'lesson-2',
      'stu-1',
      'student'
    );

    expect(created.reused).toBe(false);
    expect(created.quiz.quiz_id).toBe('quiz-new-2');
    expect(quizRepository.saveQuizWithQuestions).toHaveBeenCalledWith(
      expect.objectContaining({
        lesson_id: 'lesson-2',
        max_attempts: 0,
        status: 'published'
      })
    );
  });

  it('chỉ gia sư chủ khóa học mới được regenerate và tự archive đề cũ', async () => {
    vi.mocked(quizRepository.findLessonWithCourseForQuiz).mockResolvedValue({
      lesson_id: 'lesson-1',
      course_id: 'course-1',
      title: 'Buổi 1',
      description: null,
      approval_status: 'approved',
      summary_status: 'none',
      ai_summary: null,
      transcript: null,
      course: { course_id: 'course-1', title: 'C++', tutor_id: 'tutor-owner' }
    });

    await expect(
      sharedLessonQuizService.regenerateSharedLessonQuiz('lesson-1', 'stu-1', 'student')
    ).rejects.toMatchObject({ statusCode: 403 });

    vi.mocked(tutorRepository.findByUserId).mockResolvedValue({ tutor_id: 'tutor-owner' } as never);
    vi.mocked(aiService.generateQuizRawJson).mockResolvedValue('{}');
    vi.mocked(parseQuizAiResponse).mockReturnValue({
      title: 'Đề mới',
      questions: [
        {
          question_text: 'Q?',
          explanation: 'E',
          options: [
            { content: 'A', is_correct: true },
            { content: 'B', is_correct: false }
          ]
        }
      ]
    });
    vi.mocked(quizRepository.saveQuizWithQuestions).mockResolvedValue(makeSavedQuiz({ title: 'Đề mới' }));

    const regen = await sharedLessonQuizService.regenerateSharedLessonQuiz('lesson-1', 'tutor-u', 'tutor');
    expect(quizRepository.archiveQuizzesByLessonId).toHaveBeenCalledWith('lesson-1');
    expect(regen.quiz.title).toBe('Đề mới');
  });

  it('submitQuiz cho phép thi lại quiz gắn lesson_id dù vượt max_attempts và tự chốt hoàn thành khi video_qualified = true', async () => {
    const lessonQuiz = makeSavedQuiz({ max_attempts: 5 });
    vi.mocked(quizRepository.findQuizWithQuestionsById).mockResolvedValue(lessonQuiz);
    vi.mocked(quizRepository.countAttemptsByStudentAndQuiz).mockResolvedValue(10);
    vi.mocked(quizRepository.insertAttempt).mockResolvedValue({
      attempt_id: 'att-pass-1',
      student_id: 'stu-1',
      quiz_id: 'quiz-shared-1',
      score: 10 as never,
      total_points: 10,
      is_passed: true,
      answers_json: [],
      duration_seconds: 30,
      started_at: NOW,
      completed_at: NOW,
      created_at: NOW
    });
    vi.mocked(quizRepository.markLessonQuizPassed).mockResolvedValue({
      progress_id: 'prog-1',
      student_id: 'stu-1',
      lesson_id: 'lesson-1',
      watched_seconds: 120,
      video_duration_seconds: 140,
      video_progress_percent: 85.71,
      video_qualified: true,
      quiz_passed: true,
      passed_attempt_id: 'att-pass-1',
      is_completed: true,
      completed_at: NOW,
      created_at: NOW,
      updated_at: NOW
    });

    const result = await quizService.submitQuiz({
      quizId: 'quiz-shared-1',
      studentId: 'stu-1',
      answers: [{ question_id: 'q1', selected_option_id: 'q1-a' }]
    });

    expect(result.is_passed).toBe(true);
    expect(quizRepository.markLessonQuizPassed).toHaveBeenCalledWith('stu-1', 'lesson-1', 'att-pass-1');
    expect(result.lesson_progress).toEqual({
      lesson_id: 'lesson-1',
      video_qualified: true,
      quiz_passed: true,
      is_completed: true
    });
  });
});

