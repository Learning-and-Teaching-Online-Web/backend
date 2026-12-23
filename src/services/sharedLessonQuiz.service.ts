import {
  quizRepository,
  type QuizLessonContextRecord,
  type QuizLessonWithCourseRecord,
  type SavedQuizWithQuestions,
  type SharedLessonQuizSummary
} from '../repositories/quiz.repository';
import { aiService, parseQuizAiResponse } from './ai.service';
import { QuizServiceError } from './quiz.service';
import { env } from '../config/env';
import type { GeneratedQuizPayload, QuizDifficulty } from '../types/ai.types';
import type { LessonAiSummaryData } from '../types/lessonSummary.types';

export interface SanitizedExamQuizPayload {
  quiz_id: string;
  course_id: string;
  lesson_id: string | null;
  title: string;
  description: string | null;
  time_limit_minutes: number | null;
  max_attempts: number;
  passing_score: number | null;
  status: string;
  generated_by_ai: boolean;
  questions: Array<{
    question_id: string;
    quiz_id: string;
    question_text: string;
    question_type: string;
    points: number;
    order_index: number;
    options: Array<{
      option_id: string;
      question_id: string;
      content: string;
      order_index: number;
    }>;
  }>;
}

export interface TeacherPreviewExamQuizPayload {
  quiz_id: string;
  course_id: string;
  lesson_id: string | null;
  title: string;
  description: string | null;
  time_limit_minutes: number | null;
  max_attempts: number;
  passing_score: number | null;
  status: string;
  generated_by_ai: boolean;
  questions: Array<{
    question_id: string;
    quiz_id: string;
    question_text: string;
    question_type: string;
    explanation: string | null;
    points: number;
    order_index: number;
    options: Array<{
      option_id: string;
      question_id: string;
      content: string;
      is_correct: boolean;
      order_index: number;
    }>;
  }>;
}

export type LessonQuizViewPayload = SanitizedExamQuizPayload | TeacherPreviewExamQuizPayload;

const inFlightLessonQuizGen = new Map<string, Promise<SavedQuizWithQuestions>>();

export function parseTimestampToSeconds(rawTime: unknown): number | null {
  if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
    return Math.max(0, Math.floor(rawTime));
  }
  if (typeof rawTime !== 'string') return null;
  const trimmed = rawTime.trim();
  if (!trimmed) return null;

  if (/^\d+$/.test(trimmed)) {
    return Math.max(0, Number(trimmed));
  }

  const parts = trimmed.split(':').map((part) => Number(part));
  if (parts.some((part) => !Number.isFinite(part) || part < 0)) {
    return null;
  }
  if (parts.length === 2) {
    return Math.floor(parts[0] * 60 + parts[1]);
  }
  if (parts.length === 3) {
    return Math.floor(parts[0] * 3600 + parts[1] * 60 + parts[2]);
  }
  return null;
}

export function annotateTranscriptWithSeconds(transcript: string): string {
  return transcript.replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g, (fullMatch, timeStr: string) => {
    const seconds = parseTimestampToSeconds(timeStr);
    return seconds !== null ? `[${timeStr} | ${seconds}s]` : fullMatch;
  });
}

export function buildLessonQuizContext(
  lesson: QuizLessonContextRecord,
  options?: { maxTranscriptChars?: number }
): string {
  const parts: string[] = [];
  const rawSummary = lesson.ai_summary as Partial<LessonAiSummaryData> | null;
  const maxTranscriptChars = options?.maxTranscriptChars ?? 30000;
  const hasTranscript = typeof lesson.transcript === 'string' && lesson.transcript.trim().length > 0;

  if (hasTranscript) {
    const annotatedTranscript = annotateTranscriptWithSeconds(
      lesson.transcript!.trim().slice(0, maxTranscriptChars)
    );
    parts.push(`NỘI DUNG VIDEO ĐẦY ĐỦ (Transcript nguyên văn kèm mốc giây):\n${annotatedTranscript}`);
  }

  if (rawSummary && typeof rawSummary === 'object') {
    if (!hasTranscript && Array.isArray(rawSummary.timestamps) && rawSummary.timestamps.length > 0) {
      const formattedTimestamps = rawSummary.timestamps
        .map((ts) => {
          const seconds = parseTimestampToSeconds(ts?.time);
          const timeLabel = seconds !== null ? `${ts.time} | ${seconds}s` : String(ts?.time || '00:00');
          return `- [${timeLabel}] ${ts?.title || ''}: ${ts?.detail || ''}`.trim();
        })
        .join('\n');
      parts.push(`Các mốc thời gian tham chiếu trong video (kèm số giây):\n${formattedTimestamps}`);
    }
    if (typeof rawSummary.overview === 'string' && rawSummary.overview.trim()) {
      parts.push(`Tóm tắt tổng quan (tham khảo thêm): ${rawSummary.overview.trim()}`);
    }
    if (Array.isArray(rawSummary.key_points) && rawSummary.key_points.length > 0) {
      parts.push(`Kiến thức trọng tâm (tham khảo thêm):\n- ${rawSummary.key_points.join('\n- ')}`);
    }
    if (Array.isArray(rawSummary.keywords) && rawSummary.keywords.length > 0) {
      parts.push(`Từ khóa: ${rawSummary.keywords.join(', ')}`);
    }
  }

  if (parts.length === 0 && typeof lesson.description === 'string' && lesson.description.trim()) {
    parts.push(`Mô tả bài học: ${lesson.description.trim()}`);
  }

  return parts.join('\n\n');
}

export function groundQuizQuestionsToLessons(
  questions: GeneratedQuizPayload['questions'],
  lessons: QuizLessonContextRecord[]
): GeneratedQuizPayload['questions'] {
  if (!Array.isArray(questions) || lessons.length === 0) return questions;
  const validLessonIds = new Set(lessons.map((l) => l.lesson_id));
  const fallbackLessonId = lessons.length === 1 ? lessons[0].lesson_id : null;

  return questions.map((question) => {
    const candidateId =
      typeof question.source_lesson_id === 'string' ? question.source_lesson_id.trim() : '';
    const resolvedLessonId = validLessonIds.has(candidateId) ? candidateId : fallbackLessonId;
    const resolvedTimestamp =
      typeof question.source_timestamp_seconds === 'number' &&
      Number.isFinite(question.source_timestamp_seconds)
        ? Math.max(0, Math.floor(question.source_timestamp_seconds))
        : null;

    return {
      ...question,
      source_lesson_id: resolvedLessonId,
      source_timestamp_seconds: resolvedLessonId ? resolvedTimestamp : null
    };
  });
}

export function toTeacherPreviewQuizPayload(
  quiz: SavedQuizWithQuestions
): TeacherPreviewExamQuizPayload {
  return {
    quiz_id: quiz.quiz_id,
    course_id: quiz.course_id,
    lesson_id: quiz.lesson_id ?? null,
    title: quiz.title,
    description: quiz.description,
    time_limit_minutes: quiz.time_limit_minutes,
    max_attempts: quiz.max_attempts,
    passing_score: quiz.passing_score,
    status: quiz.status,
    generated_by_ai: quiz.generated_by_ai,
    questions: quiz.questions.map((question) => ({
      question_id: question.question_id,
      quiz_id: question.quiz_id,
      question_text: question.question_text,
      question_type: question.question_type,
      explanation: question.explanation ?? null,
      points: question.points,
      order_index: question.order_index,
      options: question.options.map((option) => ({
        option_id: option.option_id,
        question_id: option.question_id,
        content: option.content,
        is_correct: option.is_correct,
        order_index: option.order_index
      }))
    }))
  };
}

export function toStudentExamQuizPayload(quiz: SavedQuizWithQuestions): SanitizedExamQuizPayload {
  return {
    quiz_id: quiz.quiz_id,
    course_id: quiz.course_id,
    lesson_id: quiz.lesson_id ?? null,
    title: quiz.title,
    description: quiz.description,
    time_limit_minutes: quiz.time_limit_minutes,
    max_attempts: quiz.max_attempts,
    passing_score: quiz.passing_score,
    status: quiz.status,
    generated_by_ai: quiz.generated_by_ai,
    questions: quiz.questions.map((question) => ({
      question_id: question.question_id,
      quiz_id: question.quiz_id,
      question_text: question.question_text,
      question_type: question.question_type,
      points: question.points,
      order_index: question.order_index,
      options: question.options.map((option) => ({
        option_id: option.option_id,
        question_id: option.question_id,
        content: option.content,
        order_index: option.order_index
      }))
    }))
  };
}

async function generateAndSaveSharedQuiz(
  lesson: QuizLessonWithCourseRecord,
  options?: { numQuestions?: number; difficulty?: QuizDifficulty; passingScore?: number }
): Promise<SavedQuizWithQuestions> {
  const numQuestions =
    typeof options?.numQuestions === 'number' && Number.isFinite(options.numQuestions)
      ? Math.max(3, Math.min(20, Math.floor(options.numQuestions)))
      : 5;
  const difficulty: QuizDifficulty = options?.difficulty || 'medium';
  const passingScore =
    typeof options?.passingScore === 'number' && Number.isFinite(options.passingScore)
      ? Math.max(1, Math.min(10, Math.floor(options.passingScore)))
      : 5;

  const lessonSummaryContext = buildLessonQuizContext(lesson);
  const rawJson = await aiService.generateQuizRawJson({
    topic: lesson.title,
    difficulty,
    numQuestions,
    courseTitle: lesson.course.title,
    lessonTitle: lesson.title,
    ...(lessonSummaryContext
      ? {
          lessonSummaryContext,
          lessonContexts: [
            {
              lessonId: lesson.lesson_id,
              orderIndex: lesson.order_index ?? 1,
              title: lesson.title,
              summaryContext: lessonSummaryContext
            }
          ]
        }
      : {})
  });

  const quizPayload: GeneratedQuizPayload = parseQuizAiResponse(rawJson);
  if (!Array.isArray(quizPayload.questions) || quizPayload.questions.length === 0) {
    throw new QuizServiceError('AI không sinh được câu hỏi hợp lệ cho bài giảng này.', 502);
  }

  const groundedQuestions = groundQuizQuestionsToLessons(quizPayload.questions, [lesson]);

  return await quizRepository.saveQuizWithQuestions({
    course_id: lesson.course_id,
    lesson_id: lesson.lesson_id,
    title: quizPayload.title?.trim() || `Kiểm tra bài học: ${lesson.title}`,
    description: `Bài kiểm tra trắc nghiệm chung cho bài giảng "${lesson.title}" (từ ${passingScore}/10 điểm đạt).`,
    max_attempts: 0,
    passing_score: passingScore,
    status: 'published',
    generated_by_ai: true,
    ai_model_version:
      env.quizAiProvider === 'nvidia' && env.nvidiaApiKey?.trim()
        ? env.nvidiaQuizModel
        : env.geminiModel,
    questions: groundedQuestions
  });
}

async function runDeduplicatedLessonQuizGeneration(
  lesson: QuizLessonWithCourseRecord
): Promise<SavedQuizWithQuestions> {
  const existingTask = inFlightLessonQuizGen.get(lesson.lesson_id);
  if (existingTask) {
    return await existingTask;
  }

  const task = (async () => {
    const existing = await quizRepository.findPublishedQuizByLessonId(lesson.lesson_id);
    if (existing) {
      return existing;
    }
    return await generateAndSaveSharedQuiz(lesson);
  })().finally(() => {
    inFlightLessonQuizGen.delete(lesson.lesson_id);
  });

  inFlightLessonQuizGen.set(lesson.lesson_id, task);
  return await task;
}

export const sharedLessonQuizService = {
  async getCourseLessonQuizzes(courseId: string): Promise<Record<string, SharedLessonQuizSummary>> {
    const list = await quizRepository.findPublishedLessonQuizzesByCourseId(courseId);
    const map: Record<string, SharedLessonQuizSummary> = {};
    for (const item of list) {
      map[item.lesson_id] = item;
    }
    return map;
  },

  async getOrGenerateSharedLessonQuiz(
    lessonId: string,
    userId: string,
    userRole: string | undefined
  ): Promise<{ quiz: LessonQuizViewPayload; reused: boolean }> {
    const lesson = await quizRepository.findLessonWithCourseForQuiz(lessonId);
    if (!lesson) {
      throw new QuizServiceError('Không tìm thấy bài giảng này', 404);
    }

    const { courseService } = await import('./course.service');
    await courseService.verifyCourseAccessForUser(userId, userRole, lesson.course_id);

    // Chỉ Admin hoặc gia sư CHỦ khóa mới xem đáp án; gia sư khác (vd: học khóa miễn phí) xem như học viên
    let isTutorOrAdmin = userRole === 'admin';
    if (!isTutorOrAdmin && userRole === 'tutor') {
      const { tutorRepository } = await import('../repositories/tutor.repository');
      const tutor = await tutorRepository.findByUserId(userId);
      isTutorOrAdmin = Boolean(tutor && tutor.tutor_id === lesson.course.tutor_id);
    }
    if (
      !isTutorOrAdmin &&
      lesson.approval_status &&
      lesson.approval_status !== 'approved'
    ) {
      throw new QuizServiceError(
        'Bài giảng video này chưa được Admin phê duyệt nên chưa thể làm bài Quiz.',
        403
      );
    }

    const formatPayload = (quiz: SavedQuizWithQuestions): LessonQuizViewPayload =>
      isTutorOrAdmin ? toTeacherPreviewQuizPayload(quiz) : toStudentExamQuizPayload(quiz);

    const existing = await quizRepository.findPublishedQuizByLessonId(lesson.lesson_id);
    if (existing) {
      return {
        quiz: formatPayload(existing),
        reused: true
      };
    }

    const created = await runDeduplicatedLessonQuizGeneration(lesson);
    return {
      quiz: formatPayload(created),
      reused: false
    };
  },

  async regenerateSharedLessonQuiz(
    lessonId: string,
    userId: string,
    userRole: string | undefined,
    options?: { numQuestions?: number; difficulty?: QuizDifficulty; passingScore?: number }
  ): Promise<{ quiz: TeacherPreviewExamQuizPayload }> {
    const lesson = await quizRepository.findLessonWithCourseForQuiz(lessonId);
    if (!lesson) {
      throw new QuizServiceError('Không tìm thấy bài giảng này', 404);
    }

    if (userRole !== 'admin') {
      if (userRole !== 'tutor') {
        throw new QuizServiceError(
          'Chỉ gia sư sở hữu khóa học hoặc Admin mới có thể tạo lại đề Quiz chung của bài giảng.',
          403
        );
      }
      const { tutorRepository } = await import('../repositories/tutor.repository');
      const tutor = await tutorRepository.findByUserId(userId);
      if (!tutor || tutor.tutor_id !== lesson.course.tutor_id) {
        throw new QuizServiceError('Bạn không có quyền quản lý Quiz của bài giảng này.', 403);
      }
    }

    if (lesson.approval_status && lesson.approval_status !== 'approved') {
      throw new QuizServiceError(
        'Bài giảng phải được Admin duyệt (approved) trước khi sinh đề Quiz chính thức.',
        400
      );
    }

    await quizRepository.archiveQuizzesByLessonId(lesson.lesson_id);
    const created = await generateAndSaveSharedQuiz(lesson, options);
    return {
      quiz: toTeacherPreviewQuizPayload(created)
    };
  },

  async ensureSharedLessonQuizInBackground(lessonId: string): Promise<void> {
    try {
      const existing = await quizRepository.findPublishedQuizByLessonId(lessonId);
      if (existing) {
        return;
      }
      const lesson = await quizRepository.findLessonWithCourseForQuiz(lessonId);
      if (!lesson || (lesson.approval_status && lesson.approval_status !== 'approved')) {
        return;
      }
      await runDeduplicatedLessonQuizGeneration(lesson);
    } catch (error) {
      console.warn(
        `[SharedLessonQuiz] Không thể tự sinh Quiz nền cho bài ${lessonId}:`,
        error instanceof Error ? error.message : error
      );
    }
  }
};
