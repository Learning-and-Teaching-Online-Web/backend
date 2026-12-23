import { courseRepository } from '../repositories/course.repository';
import { Response } from 'express';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { quizRepository, type QuizLessonContextRecord } from '../repositories/quiz.repository';
import { prisma } from '../config/prisma';
import {
  quizService,
  QuizServiceError,
  type SubmitAnswerInput
} from '../services/quiz.service';
import { aiService, parseQuizAiResponse } from '../services/ai.service';
import { env } from '../config/env';
import {
  buildLessonQuizContext,
  groundQuizQuestionsToLessons,
  sharedLessonQuizService,
  toStudentExamQuizPayload
} from '../services/sharedLessonQuiz.service';
import type {
  GeneratedQuizPayload,
  LessonQuizPromptContextItem,
  QuizDifficulty
} from '../types/ai.types';
import { CourseServiceError } from '../types/lessonSummary.types';

interface GenerateQuizRequestBody {
  courseId?: unknown;
  lessonId?: unknown;
  lessonIds?: unknown;
  topic?: unknown;
  difficulty?: unknown;
  numQuestions?: unknown;
  courseTitle?: unknown;
}

function normalizeLessonIdsInput(lessonIds: unknown, lessonId: unknown): string[] {
  const result: string[] = [];
  const seen = new Set<string>();

  if (Array.isArray(lessonIds)) {
    for (const item of lessonIds) {
      if (typeof item === 'string' && item.trim() && !seen.has(item.trim())) {
        seen.add(item.trim());
        result.push(item.trim());
      }
    }
  }

  if (typeof lessonId === 'string' && lessonId.trim() && !seen.has(lessonId.trim())) {
    seen.add(lessonId.trim());
    result.push(lessonId.trim());
  }

  return result;
}

const VALID_DIFFICULTIES: readonly QuizDifficulty[] = ['easy', 'medium', 'hard'];

function normalizeDifficulty(value: unknown): QuizDifficulty {
  if (typeof value === 'string' && VALID_DIFFICULTIES.includes(value as QuizDifficulty)) {
    return value as QuizDifficulty;
  }
  return 'medium';
}

/**
 * Quyền làm bài quiz = quyền học khóa chứa quiz (Admin, gia sư chủ khóa, khóa miễn phí, học viên đã thanh toán).
 * Trả về lỗi (statusCode + message) nếu không có quyền, null nếu được phép.
 */
async function checkQuizCourseAccess(
  quizId: string,
  userId: string,
  role: string | undefined,
  knownCourseId?: string
): Promise<{ statusCode: number; message: string } | null> {
  let courseId = knownCourseId;
  if (!courseId) {
    const quiz = await prisma.quiz.findUnique({ where: { quiz_id: quizId }, select: { course_id: true } });
    if (!quiz) return { statusCode: 404, message: 'Không tìm thấy bài kiểm tra' };
    courseId = quiz.course_id;
  }
  try {
    const { courseService } = await import('../services/course.service');
    await courseService.verifyCourseAccessForUser(userId, role, courseId);
    return null;
  } catch (error: unknown) {
    if (error instanceof CourseServiceError) return { statusCode: error.statusCode, message: error.message };
    throw error;
  }
}

export const quizController = {
  async getMyAttempts(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      let student = await quizRepository.findStudentProfileByUserId(userId);
      if (!student) {
        student = await quizRepository.createStudentProfile(userId);
      }

      const attempts = await quizRepository.findAttemptsByStudentId(student.student_id);
      res.status(200).json({ success: true, data: attempts });
    } catch (error: any) {
      console.error('Error in getMyAttempts:', error);
      res.status(500).json({ success: false, error: error.message || error });
    }
  },

  /**
   * [BE-D11] GET /api/quizzes/attempts/:attemptId
   * Lấy chi tiết bài thi đã nộp kèm đáp án đúng và lời giải thích (chỉ chủ sở hữu được xem).
   */
  async getAttemptDetail(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (typeof userId !== 'string' || userId.trim() === '') {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const rawAttemptId = req.params.attemptId;
      const attemptId = Array.isArray(rawAttemptId) ? rawAttemptId[0] : rawAttemptId;
      if (!attemptId || attemptId.trim() === '') {
        res.status(400).json({ success: false, error: 'Thiếu mã lượt làm bài (attemptId)' });
        return;
      }

      const detail = await quizService.getAttemptDetail(attemptId.trim(), userId);
      res.status(200).json({ success: true, data: detail });
    } catch (error: unknown) {
      if (error instanceof QuizServiceError) {
        res.status(error.statusCode).json({ success: false, error: error.message });
        return;
      }
      console.error('Error in getAttemptDetail:', error);
      const message = error instanceof Error ? error.message : 'Lỗi hệ thống khi lấy chi tiết bài thi';
      res.status(500).json({ success: false, error: message });
    }
  },

  async simulateAttempt(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const { courseId, quizTitle, score, totalPoints, isPassed } = req.body;

      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      if (!courseId) {
        res.status(400).json({ success: false, error: 'Thiếu thông tin ID khóa học' });
        return;
      }

      // Chỉ học viên đã có quyền học khóa này mới được ghi nhận kết quả bài kiểm tra
      const hasAccess = await courseRepository.hasStudentCourseAccess(userId, String(courseId));
      if (!hasAccess) {
        res.status(403).json({ success: false, error: 'Bạn chưa đăng ký khóa học này' });
        return;
      }

      let student = await quizRepository.findStudentProfileByUserId(userId);
      if (!student) {
        student = await quizRepository.createStudentProfile(userId);
      }

      // Create a mock quiz for this course if it doesn't exist
      const quiz = await quizRepository.createMockQuizIfNone(courseId);

      // Insert quiz attempt
      const attempt = await quizRepository.insertAttempt({
        student_id: student.student_id,
        quiz_id: quiz.quiz_id,
        score: score !== undefined ? Number(score) : Number((Math.random() * 5 + 5).toFixed(1)),
        total_points: totalPoints !== undefined ? Number(totalPoints) : 10,
        is_passed: isPassed !== undefined ? Boolean(isPassed) : true,
        completed_at: new Date()
      });

      // Join quiz and course details for response compatibility
      const fullAttempt = await prisma.quizAttempt.findUnique({
        where: { attempt_id: attempt.attempt_id },
        include: {
          quiz: {
            include: {
              course: {
                select: {
                  title: true
                }
              }
            }
          }
        }
      });

      res.status(201).json({ success: true, data: fullAttempt });
    } catch (error: any) {
      console.error('Error in simulateAttempt:', error);
      res.status(500).json({ success: false, error: error.message || error });
    }
  },

  async submitQuiz(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const rawId = req.params.id;
      const quizId = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!quizId || quizId.trim() === '') {
        res.status(400).json({ success: false, error: 'Thiếu mã bài kiểm tra (quizId)' });
        return;
      }

      const body = req.body as {
        answers?: unknown;
        durationSeconds?: unknown;
      };

      if (!Array.isArray(body?.answers)) {
        res.status(400).json({
          success: false,
          error: 'Danh sách câu trả lời (answers) phải là một mảng hợp lệ'
        });
        return;
      }

      const answers: SubmitAnswerInput[] = body.answers.filter(
        (item): item is SubmitAnswerInput =>
          typeof item === 'object' &&
          item !== null &&
          typeof (item as Record<string, unknown>).question_id === 'string' &&
          typeof (item as Record<string, unknown>).selected_option_id === 'string'
      );

      const durationSeconds =
        typeof body.durationSeconds === 'number' && Number.isFinite(body.durationSeconds)
          ? Math.max(0, Math.floor(body.durationSeconds))
          : undefined;

      // Chỉ người có quyền học khóa chứa bài quiz mới được nộp bài
      const accessError = await checkQuizCourseAccess(quizId.trim(), userId, req.user?.role);
      if (accessError) {
        res.status(accessError.statusCode).json({ success: false, error: accessError.message });
        return;
      }

      let student = await quizRepository.findStudentProfileByUserId(userId);
      if (!student) {
        student = await quizRepository.createStudentProfile(userId);
      }

      const result = await quizService.submitQuiz({
        quizId,
        studentId: student.student_id,
        answers,
        durationSeconds
      });

      res.status(201).json({ success: true, data: result });
    } catch (error: unknown) {
      if (error instanceof QuizServiceError) {
        res.status(error.statusCode).json({ success: false, error: error.message });
        return;
      }
      console.error('Error in submitQuiz:', error);
      const message = error instanceof Error ? error.message : 'Lỗi hệ thống khi nộp bài kiểm tra';
      res.status(500).json({ success: false, error: message });
    }
  },

  /**
   * GET /api/quizzes/:id
   * Lấy đề kiểm tra để học sinh làm bài (ẩn is_correct và explanation).
   */
  async getQuizForTaking(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const rawId = req.params.id;
      const quizId = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!quizId || !quizId.trim()) {
        res.status(400).json({ success: false, error: 'Thiếu mã bài kiểm tra (quizId)' });
        return;
      }

      const quiz = await quizRepository.findQuizWithQuestionsById(quizId.trim());
      if (!quiz) {
        res.status(404).json({ success: false, error: 'Không tìm thấy bài kiểm tra' });
        return;
      }

      // Chỉ người có quyền học khóa chứa bài quiz mới xem được đề
      const accessError = await checkQuizCourseAccess(quizId.trim(), userId, req.user?.role, quiz.course_id);
      if (accessError) {
        res.status(accessError.statusCode).json({ success: false, error: accessError.message });
        return;
      }

      res.status(200).json({
        success: true,
        data: toStudentExamQuizPayload(quiz)
      });
    } catch (error: unknown) {
      console.error('Error in getQuizForTaking:', error);
      const message = error instanceof Error ? error.message : 'Lỗi hệ thống khi tải bài kiểm tra.';
      res.status(500).json({ success: false, error: message });
    }
  },

  /**
   * [BE-D08 + BE-D09] POST /api/quizzes/generate (alias: /generate-ai)
   * Sinh đề trắc nghiệm bằng Gemini AI và lưu vào DB qua Prisma transaction để trả về quiz_id/question_id/option_id.
   */
  async generateQuiz(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const body = (req.body || {}) as GenerateQuizRequestBody;
      const { courseId, lessonId, lessonIds, topic, difficulty, numQuestions, courseTitle } = body;
      const rawTopic = typeof topic === 'string' ? topic.trim() : '';
      const requestedLessonIds = normalizeLessonIdsInput(lessonIds, lessonId);

      if (typeof courseId !== 'string' || !courseId.trim()) {
        res.status(400).json({
          success: false,
          error: 'Thiếu mã khóa học (courseId) để lưu bài kiểm tra.'
        });
        return;
      }

      const trimmedCourseId = courseId.trim();
      const course = await quizRepository.findCourseById(trimmedCourseId);
      if (!course) {
        res.status(404).json({
          success: false,
          error: 'Không tìm thấy khóa học tương ứng với courseId đã chọn.'
        });
        return;
      }

      let matchedLessons: QuizLessonContextRecord[] = [];
      let lessonContexts: LessonQuizPromptContextItem[] = [];
      let singleLessonSummaryContext = '';

      const userId = typeof req.user?.id === 'string' ? req.user.id : '';
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;

      // Mọi cách sinh đề (1 bài, nhiều bài, cả khóa, theo chủ đề) đều đọc nội dung và lưu đề vào khóa học
      // ➜ phải có quyền học khóa (trước đây sinh đề cả khóa không kiểm tra quyền).
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }
      const { courseService: accessCourseService } = await import('../services/course.service');
      const accessibleCourse = await accessCourseService.verifyCourseAccessForUser(userId, userRole, trimmedCourseId);
      let canSeeAnswers = userRole === 'admin';
      if (!canSeeAnswers && userRole === 'tutor') {
        const { tutorRepository } = await import('../repositories/tutor.repository');
        const tutor = await tutorRepository.findByUserId(userId);
        canSeeAnswers = Boolean(tutor && accessibleCourse && tutor.tutor_id === accessibleCourse.tutor_id);
      }

      if (requestedLessonIds.length === 1 && !Array.isArray(lessonIds)) {
        if (!userId) {
          res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
          return;
        }
        const { courseService } = await import('../services/course.service');
        await courseService.verifyCourseAccessForUser(userId, userRole, trimmedCourseId);

        const singleLesson = await quizRepository.findLessonForQuizById(requestedLessonIds[0]);
        if (!singleLesson) {
          res.status(404).json({
            success: false,
            error: 'Không tìm thấy bài học tương ứng với lessonId đã chọn.'
          });
          return;
        }
        if (singleLesson.course_id !== trimmedCourseId) {
          res.status(400).json({
            success: false,
            error: 'Bài học (lessonId) không thuộc khóa học đã chọn.'
          });
          return;
        }
        if (
          userRole !== 'admin' &&
          userRole !== 'tutor' &&
          singleLesson.approval_status &&
          singleLesson.approval_status !== 'approved'
        ) {
          res.status(403).json({
            success: false,
            error: 'Bài giảng video này chưa được Admin phê duyệt nên chưa thể luyện tập Quiz.'
          });
          return;
        }

        matchedLessons = [singleLesson];
        singleLessonSummaryContext = buildLessonQuizContext(singleLesson);
      } else if (
        requestedLessonIds.length > 0 ||
        typeof quizRepository.findApprovedLessonsForCourseQuiz === 'function'
      ) {
        if (requestedLessonIds.length > 0) {
          if (!userId) {
            res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
            return;
          }
          const { courseService } = await import('../services/course.service');
          await courseService.verifyCourseAccessForUser(userId, userRole, trimmedCourseId);
        }

        const rawFetched =
          typeof quizRepository.findApprovedLessonsForCourseQuiz === 'function'
            ? await quizRepository.findApprovedLessonsForCourseQuiz(
                trimmedCourseId,
                requestedLessonIds.length > 0 ? requestedLessonIds : undefined
              )
            : [];
        const fetchedLessons = Array.isArray(rawFetched) ? rawFetched : [];

        if (requestedLessonIds.length > 0 && fetchedLessons.length === 0) {
          res.status(404).json({
            success: false,
            error: 'Không tìm thấy bài giảng video hợp lệ đã được duyệt cho khóa học này.'
          });
          return;
        }

        const perLessonTranscriptBudget =
          fetchedLessons.length > 1
            ? Math.max(15000, Math.floor(100000 / fetchedLessons.length))
            : 30000;

        const withContext = fetchedLessons
          .map((lesson, idx) => ({
            lesson,
            summaryContext: buildLessonQuizContext(lesson, {
              maxTranscriptChars: perLessonTranscriptBudget
            }),
            orderIndex: lesson.order_index ?? idx + 1
          }))
          .filter((entry) => entry.summaryContext.trim().length > 0);

        if (fetchedLessons.length > 0 && withContext.length === 0) {
          res.status(400).json({
            success: false,
            error:
              'Các bài giảng video đã chọn chưa có nội dung Tóm tắt AI hoặc Transcript. Vui lòng tạo tóm tắt bài giảng trước khi sinh đề.'
          });
          return;
        }

        matchedLessons = withContext.map((entry) => entry.lesson);
        lessonContexts = withContext.map((entry) => ({
          lessonId: entry.lesson.lesson_id,
          orderIndex: entry.orderIndex,
          title: entry.lesson.title,
          summaryContext: entry.summaryContext
        }));
      }

      if (matchedLessons.length === 1 && lessonContexts.length === 0 && singleLessonSummaryContext) {
        lessonContexts = [
          {
            lessonId: matchedLessons[0].lesson_id,
            orderIndex: matchedLessons[0].order_index ?? 1,
            title: matchedLessons[0].title,
            summaryContext: singleLessonSummaryContext
          }
        ];
      }

      if (!rawTopic && lessonContexts.length === 0) {
        res.status(400).json({
          success: false,
          error:
            'Vui lòng chọn ít nhất một bài giảng video có nội dung hoặc nhập chủ đề bài kiểm tra (topic).'
        });
        return;
      }

      const parsedNumQuestions =
        typeof numQuestions === 'number' && Number.isFinite(numQuestions)
          ? numQuestions
          : typeof numQuestions === 'string' && numQuestions.trim() !== '' && Number.isFinite(Number(numQuestions))
            ? Number(numQuestions)
            : 5;

      const resolvedCourseTitle =
        typeof courseTitle === 'string' && courseTitle.trim() ? courseTitle.trim() : course.title;

      const resolvedTopic =
        rawTopic ||
        (matchedLessons.length === 1
          ? matchedLessons[0].title
          : `Ôn tập ${matchedLessons.length} bài giảng - ${resolvedCourseTitle}`);

      const rawJson = await aiService.generateQuizRawJson({
        topic: rawTopic || resolvedTopic,
        difficulty: normalizeDifficulty(difficulty),
        numQuestions: parsedNumQuestions,
        courseTitle: resolvedCourseTitle,
        ...(matchedLessons.length === 1 ? { lessonTitle: matchedLessons[0].title } : {}),
        ...(singleLessonSummaryContext ? { lessonSummaryContext: singleLessonSummaryContext } : {}),
        ...(lessonContexts.length > 0 ? { lessonContexts } : {})
      });

      const quizPayload: GeneratedQuizPayload = parseQuizAiResponse(rawJson);
      if (!Array.isArray(quizPayload.questions) || quizPayload.questions.length === 0) {
        res.status(502).json({
          success: false,
          error: 'AI không sinh được danh sách câu hỏi hợp lệ.'
        });
        return;
      }

      const groundedQuestions =
        matchedLessons.length > 0
          ? groundQuizQuestionsToLessons(quizPayload.questions, matchedLessons)
          : quizPayload.questions;

      const savedQuiz = await quizRepository.saveQuizWithQuestions({
        course_id: course.course_id,
        ...(matchedLessons.length === 1 ? { lesson_id: matchedLessons[0].lesson_id } : {}),
        title: quizPayload.title?.trim() || `Bài kiểm tra: ${resolvedTopic}`,
        description:
          matchedLessons.length > 0
            ? `Đề thi trắc nghiệm AI bám sát ${matchedLessons.length} bài giảng video (${resolvedTopic})`
            : `Đề thi trắc nghiệm AI chủ đề "${resolvedTopic}"`,
        max_attempts: 5,
        passing_score: 5,
        status: 'published',
        generated_by_ai: true,
        ai_model_version:
          env.quizAiProvider === 'nvidia' && env.nvidiaApiKey?.trim()
            ? env.nvidiaQuizModel
            : env.geminiModel,
        questions: groundedQuestions
      });

      // Học viên chỉ nhận đề (không kèm đáp án đúng/giải thích); đáp án trả về sau khi nộp bài
      res.status(200).json({
        success: true,
        data: canSeeAnswers ? savedQuiz : toStudentExamQuizPayload(savedQuiz)
      });
    } catch (error: unknown) {
      if (error instanceof CourseServiceError) {
        res.status(error.statusCode).json({
          success: false,
          error: error.message
        });
        return;
      }
      console.error('Error in generateQuiz:', error);
      const message = error instanceof Error ? error.message : 'Đã xảy ra lỗi khi sinh đề bài kiểm tra.';
      res.status(500).json({
        success: false,
        error: message
      });
    }
  },

  /**
   * GET /api/quizzes/by-lesson/:lessonId
   * Lấy đề Quiz dùng chung chính thức của bài học video (tự sinh 1 đề nếu bài đã duyệt mà chưa có).
   */
  async getSharedLessonQuiz(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const rawId = req.params.lessonId;
      const lessonId = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!lessonId || !lessonId.trim()) {
        res.status(400).json({ success: false, error: 'Thiếu mã bài giảng (lessonId)' });
        return;
      }

      const result = await sharedLessonQuizService.getOrGenerateSharedLessonQuiz(
        lessonId.trim(),
        userId,
        userRole
      );
      res.status(200).json({ success: true, data: result.quiz });
    } catch (error: unknown) {
      if (error instanceof QuizServiceError || error instanceof CourseServiceError) {
        res.status(error.statusCode).json({ success: false, error: error.message });
        return;
      }
      console.error('Error in getSharedLessonQuiz:', error);
      const message = error instanceof Error ? error.message : 'Không thể tải bài Quiz của buổi học.';
      res.status(500).json({ success: false, error: message });
    }
  },

  /**
   * POST /api/quizzes/by-lesson/:lessonId/regenerate
   * Gia sư chủ khóa hoặc Admin tạo/tái tạo lại đề Quiz chung cho bài học đã được duyệt.
   */
  async regenerateSharedLessonQuiz(req: AuthenticatedRequest, res: Response): Promise<void> {
    try {
      const userId = req.user?.id;
      const userRole = typeof req.user?.role === 'string' ? req.user.role : undefined;
      if (!userId) {
        res.status(401).json({ success: false, error: 'Xác thực tài khoản thất bại' });
        return;
      }

      const rawId = req.params.lessonId;
      const lessonId = Array.isArray(rawId) ? rawId[0] : rawId;
      if (!lessonId || !lessonId.trim()) {
        res.status(400).json({ success: false, error: 'Thiếu mã bài giảng (lessonId)' });
        return;
      }

      const body = (req.body || {}) as {
        numQuestions?: unknown;
        difficulty?: unknown;
        passingScore?: unknown;
      };
      const numQuestions =
        typeof body.numQuestions === 'number' && Number.isFinite(body.numQuestions)
          ? body.numQuestions
          : undefined;
      const passingScore =
        typeof body.passingScore === 'number' && Number.isFinite(body.passingScore)
          ? body.passingScore
          : undefined;
      const difficulty =
        body.difficulty === 'easy' || body.difficulty === 'medium' || body.difficulty === 'hard'
          ? body.difficulty
          : undefined;

      const result = await sharedLessonQuizService.regenerateSharedLessonQuiz(
        lessonId.trim(),
        userId,
        userRole,
        { numQuestions, difficulty, passingScore }
      );
      res.status(200).json({ success: true, data: result.quiz });
    } catch (error: unknown) {
      if (error instanceof QuizServiceError) {
        res.status(error.statusCode).json({ success: false, error: error.message });
        return;
      }
      console.error('Error in regenerateSharedLessonQuiz:', error);
      const message = error instanceof Error ? error.message : 'Không thể sinh lại đề Quiz cho bài giảng.';
      res.status(500).json({ success: false, error: message });
    }
  }
};
