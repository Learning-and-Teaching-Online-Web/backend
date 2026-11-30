import type { Prisma, QuizAttempt } from '@prisma/client';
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
      max_points: maxPoints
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
    if (quiz.max_attempts > 0 && attemptCount >= quiz.max_attempts) {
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

    return {
      ...scoringResult,
      attempt
    };
  }
};
