import type { Prisma, QuizAttempt, QuizQuestionType } from '@prisma/client';
import {
  quizRepository,
  type SavedQuizWithQuestions
} from '../repositories/quiz.repository';

export const DEFAULT_PASSING_SCORE = 5;
export const QUIZ_SCORE_SCALE = 10;

export interface SubmitAnswerInput {
  question_id: string;
  selected_option_id: string;
}

export interface SubmitQuizInput {
  quizId: string;
  studentId: string;
  answers: SubmitAnswerInput[];
  durationSeconds?: number;
}

export interface QuestionScoringDetail {
  question_id: string;
  selected_option_id: string | null;
  correct_option_id: string;
  is_correct: boolean;
  points_earned: number;
  max_points: number;
  explanation?: string | null;
  source_lesson_id?: string | null;
  source_lesson_title?: string | null;
  source_lesson_order_index?: number | null;
  source_timestamp_seconds?: number | null;
}

export interface CalculatedQuizScore {
  score: number;
  total_points: number;
  correct_count: number;
  total_questions: number;
  passing_score: number;
  is_passed: boolean;
  details: QuestionScoringDetail[];
}

export interface SubmitQuizResult extends CalculatedQuizScore {
  attempt: QuizAttempt;
  lesson_progress?: {
    lesson_id: string;
    video_qualified: boolean;
    quiz_passed: boolean;
    is_completed: boolean;
  } | null;
}

export interface AttemptOptionDetail {
  option_id: string;
  content: string;
  is_correct: boolean;
  order_index: number;
}

export interface AttemptQuestionDetail {
  question_id: string;
  question_text: string;
  question_type: QuizQuestionType;
  explanation: string | null;
  source_lesson_id: string | null;
  source_lesson_title: string | null;
  source_lesson_order_index: number | null;
  source_timestamp_seconds: number | null;
  points: number;
  order_index: number;
  selected_option_id: string | null;
  correct_option_id: string | null;
  is_correct: boolean;
  options: AttemptOptionDetail[];
}

export interface AttemptDetailResult {
  attempt_id: string;
  quiz_id: string;
  quiz_title: string;
  course_id: string;
  course_title: string;
  score: number;
  total_points: number;
  passing_score: number;
  is_passed: boolean;
  duration_seconds: number | null;
  started_at: Date;
  completed_at: Date | null;
  questions: AttemptQuestionDetail[];
}

export class QuizServiceError extends Error {
  public readonly statusCode: number;

  constructor(message: string, statusCode: number) {
    super(message);
    this.name = 'QuizServiceError';
    this.statusCode = statusCode;
  }
}

/**
 * Chấm điểm bài thi trắc nghiệm 1 đáp án đúng (single-choice) và quy đổi về thang điểm 10.
 */
export function calculateQuizScore(
  quiz: Pick<SavedQuizWithQuestions, 'passing_score' | 'questions'>,
  answers: SubmitAnswerInput[]
): CalculatedQuizScore {
  // Dùng Map theo question_id để chống gửi trùng câu hỏi nhằm cộng dồn điểm
  const answerMap = new Map<string, string>();
  for (const answer of answers) {
    if (
      typeof answer.question_id === 'string' &&
      answer.question_id.trim() !== '' &&
      typeof answer.selected_option_id === 'string' &&
      answer.selected_option_id.trim() !== ''
    ) {
      answerMap.set(answer.question_id, answer.selected_option_id);
    }
  }

  let totalQuestionPoints = 0;
  let earnedQuestionPoints = 0;
  let correctCount = 0;
  const details: QuestionScoringDetail[] = [];

  for (const question of quiz.questions) {
    const correctOptions = question.options.filter((opt) => opt.is_correct === true);
    if (correctOptions.length !== 1) {
      throw new QuizServiceError(
        `Câu hỏi "${question.question_id}" không hợp lệ: mỗi câu hỏi phải có duy nhất 1 đáp án đúng`,
        422
      );
    }

    const correctOption = correctOptions[0];
    const maxPoints = question.points > 0 ? question.points : 1;
    const submittedOptionId = answerMap.get(question.question_id) ?? null;

    // Chỉ chấp nhận option_id thuộc đúng danh sách lựa chọn của câu hỏi hiện tại
    const matchedSelectedOption = submittedOptionId
      ? question.options.find((opt) => opt.option_id === submittedOptionId) ?? null
      : null;

    const isCorrect =
      matchedSelectedOption !== null &&
      matchedSelectedOption.option_id === correctOption.option_id;

    const pointsEarned = isCorrect ? maxPoints : 0;

    totalQuestionPoints += maxPoints;
    earnedQuestionPoints += pointsEarned;
    if (isCorrect) {
      correctCount += 1;
    }

    details.push({
      question_id: question.question_id,
      selected_option_id: matchedSelectedOption ? matchedSelectedOption.option_id : null,
      correct_option_id: correctOption.option_id,
      is_correct: isCorrect,
      points_earned: pointsEarned,
      max_points: maxPoints,
      explanation: question.explanation ?? null,
      source_lesson_id: question.source_lesson_id ?? null,
      source_lesson_title: question.source_lesson?.title ?? null,
      source_lesson_order_index: question.source_lesson?.order_index ?? null,
      source_timestamp_seconds: question.source_timestamp_seconds ?? null
    });
  }

  const score =
    totalQuestionPoints > 0
      ? Number(((earnedQuestionPoints / totalQuestionPoints) * QUIZ_SCORE_SCALE).toFixed(2))
      : 0;

  const passingScore = quiz.passing_score ?? DEFAULT_PASSING_SCORE;
  const isPassed = score >= passingScore;

  return {
    score,
    total_points: QUIZ_SCORE_SCALE,
    correct_count: correctCount,
    total_questions: quiz.questions.length,
    passing_score: passingScore,
    is_passed: isPassed,
    details
  };
}

function parseStoredAnswers(answersJson: Prisma.JsonValue | null): Map<string, string | null> {
  const answerMap = new Map<string, string | null>();
  if (!Array.isArray(answersJson)) {
    return answerMap;
  }

  for (const item of answersJson) {
    if (typeof item !== 'object' || item === null || Array.isArray(item)) {
      continue;
    }

    const record = item as Record<string, unknown>;
    if (typeof record.question_id !== 'string' || record.question_id.trim() === '') {
      continue;
    }

    const selectedOptionId =
      typeof record.selected_option_id === 'string' && record.selected_option_id.trim() !== ''
        ? record.selected_option_id
        : null;

    answerMap.set(record.question_id, selectedOptionId);
  }

  return answerMap;
}

export const quizService = {
  calculateQuizScore,

  async submitQuiz(input: SubmitQuizInput): Promise<SubmitQuizResult> {
    const quiz = await quizRepository.findQuizWithQuestionsById(input.quizId);
    if (!quiz) {
      throw new QuizServiceError('Không tìm thấy bài kiểm tra', 404);
    }

    const attemptCount = await quizRepository.countAttemptsByStudentAndQuiz(
      input.studentId,
      input.quizId
    );
    // Quiz gắn lesson_id dùng để xét điều kiện hoàn thành bài học nên cho phép thi lại đến khi đạt
    if (!quiz.lesson_id && quiz.max_attempts > 0 && attemptCount >= quiz.max_attempts) {
      throw new QuizServiceError('Bạn đã hết số lượt làm bài cho phép', 403);
    }

    const scoringResult = calculateQuizScore(quiz, input.answers);

    const answersPayload: Prisma.InputJsonValue = scoringResult.details.map((item) => ({
      question_id: item.question_id,
      selected_option_id: item.selected_option_id,
      correct_option_id: item.correct_option_id,
      is_correct: item.is_correct
    }));

    const attempt = await quizRepository.insertAttempt({
      student_id: input.studentId,
      quiz_id: quiz.quiz_id,
      score: scoringResult.score,
      total_points: scoringResult.total_points,
      is_passed: scoringResult.is_passed,
      answers_json: answersPayload,
      duration_seconds: input.durationSeconds,
      completed_at: new Date()
    });

    let lessonProgressSummary: SubmitQuizResult['lesson_progress'] = null;
    if (quiz.lesson_id && scoringResult.is_passed) {
      const updatedProgress = await quizRepository.markLessonQuizPassed(
        input.studentId,
        quiz.lesson_id,
        attempt.attempt_id
      );
      if (updatedProgress) {
        lessonProgressSummary = {
          lesson_id: updatedProgress.lesson_id,
          video_qualified: Boolean(updatedProgress.video_qualified),
          quiz_passed: Boolean(updatedProgress.quiz_passed),
          is_completed: Boolean(updatedProgress.is_completed)
        };
      }
    }

    return {
      ...scoringResult,
      attempt,
      ...(lessonProgressSummary ? { lesson_progress: lessonProgressSummary } : {})
    };
  },

  /**
   * [BE-D11] Lấy chi tiết bài thi đã nộp và kiểm tra quyền sở hữu của học sinh.
   */
  async getAttemptDetail(attemptId: string, userId: string): Promise<AttemptDetailResult> {
    const attempt = await quizRepository.findAttemptDetailById(attemptId);
    if (!attempt) {
      throw new QuizServiceError('Không tìm thấy lượt làm bài kiểm tra', 404);
    }

    const student = await quizRepository.findStudentProfileByUserId(userId);
    if (!student || attempt.student_id !== student.student_id) {
      throw new QuizServiceError('Bạn không có quyền xem kết quả bài thi của học sinh khác', 403);
    }

    const storedAnswers = parseStoredAnswers(attempt.answers_json);
    const questions: AttemptQuestionDetail[] = attempt.quiz.questions.map((question) => {
      const selectedOptionId = storedAnswers.get(question.question_id) ?? null;
      const correctOption = question.options.find((opt) => opt.is_correct === true) ?? null;
      const isCorrect =
        selectedOptionId !== null &&
        correctOption !== null &&
        selectedOptionId === correctOption.option_id;

      return {
        question_id: question.question_id,
        question_text: question.question_text,
        question_type: question.question_type,
        explanation: question.explanation,
        source_lesson_id: question.source_lesson_id ?? null,
        source_lesson_title: question.source_lesson?.title ?? null,
        source_lesson_order_index: question.source_lesson?.order_index ?? null,
        source_timestamp_seconds: question.source_timestamp_seconds ?? null,
        points: question.points,
        order_index: question.order_index,
        selected_option_id: selectedOptionId,
        correct_option_id: correctOption ? correctOption.option_id : null,
        is_correct: isCorrect,
        options: question.options.map((opt) => ({
          option_id: opt.option_id,
          content: opt.content,
          is_correct: opt.is_correct,
          order_index: opt.order_index
        }))
      };
    });

    return {
      attempt_id: attempt.attempt_id,
      quiz_id: attempt.quiz_id,
      quiz_title: attempt.quiz.title,
      course_id: attempt.quiz.course.course_id,
      course_title: attempt.quiz.course.title,
      score: attempt.score !== null ? Number(attempt.score) : 0,
      total_points: attempt.total_points ?? QUIZ_SCORE_SCALE,
      passing_score: attempt.quiz.passing_score ?? DEFAULT_PASSING_SCORE,
      is_passed: Boolean(attempt.is_passed),
      duration_seconds: attempt.duration_seconds,
      started_at: attempt.started_at,
      completed_at: attempt.completed_at,
      questions
    };
  }
};
