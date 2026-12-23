"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.sharedLessonQuizService = void 0;
exports.parseTimestampToSeconds = parseTimestampToSeconds;
exports.annotateTranscriptWithSeconds = annotateTranscriptWithSeconds;
exports.buildLessonQuizContext = buildLessonQuizContext;
exports.groundQuizQuestionsToLessons = groundQuizQuestionsToLessons;
exports.toTeacherPreviewQuizPayload = toTeacherPreviewQuizPayload;
exports.toStudentExamQuizPayload = toStudentExamQuizPayload;
const quiz_repository_1 = require("../repositories/quiz.repository");
const ai_service_1 = require("./ai.service");
const quiz_service_1 = require("./quiz.service");
const env_1 = require("../config/env");
const inFlightLessonQuizGen = new Map();
function parseTimestampToSeconds(rawTime) {
    if (typeof rawTime === 'number' && Number.isFinite(rawTime)) {
        return Math.max(0, Math.floor(rawTime));
    }
    if (typeof rawTime !== 'string')
        return null;
    const trimmed = rawTime.trim();
    if (!trimmed)
        return null;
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
function annotateTranscriptWithSeconds(transcript) {
    return transcript.replace(/\[(\d{1,2}:\d{2}(?::\d{2})?)\]/g, (fullMatch, timeStr) => {
        const seconds = parseTimestampToSeconds(timeStr);
        return seconds !== null ? `[${timeStr} | ${seconds}s]` : fullMatch;
    });
}
function buildLessonQuizContext(lesson, options) {
    const parts = [];
    const rawSummary = lesson.ai_summary;
    const maxTranscriptChars = options?.maxTranscriptChars ?? 30000;
    const hasTranscript = typeof lesson.transcript === 'string' && lesson.transcript.trim().length > 0;
    if (hasTranscript) {
        const annotatedTranscript = annotateTranscriptWithSeconds(lesson.transcript.trim().slice(0, maxTranscriptChars));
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
function groundQuizQuestionsToLessons(questions, lessons) {
    if (!Array.isArray(questions) || lessons.length === 0)
        return questions;
    const validLessonIds = new Set(lessons.map((l) => l.lesson_id));
    const fallbackLessonId = lessons.length === 1 ? lessons[0].lesson_id : null;
    return questions.map((question) => {
        const candidateId = typeof question.source_lesson_id === 'string' ? question.source_lesson_id.trim() : '';
        const resolvedLessonId = validLessonIds.has(candidateId) ? candidateId : fallbackLessonId;
        const resolvedTimestamp = typeof question.source_timestamp_seconds === 'number' &&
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
function toTeacherPreviewQuizPayload(quiz) {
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
function toStudentExamQuizPayload(quiz) {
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
async function generateAndSaveSharedQuiz(lesson, options) {
    const numQuestions = typeof options?.numQuestions === 'number' && Number.isFinite(options.numQuestions)
        ? Math.max(3, Math.min(20, Math.floor(options.numQuestions)))
        : 5;
    const difficulty = options?.difficulty || 'medium';
    const passingScore = typeof options?.passingScore === 'number' && Number.isFinite(options.passingScore)
        ? Math.max(1, Math.min(10, Math.floor(options.passingScore)))
        : 5;
    const lessonSummaryContext = buildLessonQuizContext(lesson);
    const rawJson = await ai_service_1.aiService.generateQuizRawJson({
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
    const quizPayload = (0, ai_service_1.parseQuizAiResponse)(rawJson);
    if (!Array.isArray(quizPayload.questions) || quizPayload.questions.length === 0) {
        throw new quiz_service_1.QuizServiceError('AI không sinh được câu hỏi hợp lệ cho bài giảng này.', 502);
    }
    const groundedQuestions = groundQuizQuestionsToLessons(quizPayload.questions, [lesson]);
    return await quiz_repository_1.quizRepository.saveQuizWithQuestions({
        course_id: lesson.course_id,
        lesson_id: lesson.lesson_id,
        title: quizPayload.title?.trim() || `Kiểm tra bài học: ${lesson.title}`,
        description: `Bài kiểm tra trắc nghiệm chung cho bài giảng "${lesson.title}" (từ ${passingScore}/10 điểm đạt).`,
        max_attempts: 0,
        passing_score: passingScore,
        status: 'published',
        generated_by_ai: true,
        ai_model_version: env_1.env.quizAiProvider === 'nvidia' && env_1.env.nvidiaApiKey?.trim()
            ? env_1.env.nvidiaQuizModel
            : env_1.env.geminiModel,
        questions: groundedQuestions
    });
}
async function runDeduplicatedLessonQuizGeneration(lesson) {
    const existingTask = inFlightLessonQuizGen.get(lesson.lesson_id);
    if (existingTask) {
        return await existingTask;
    }
    const task = (async () => {
        const existing = await quiz_repository_1.quizRepository.findPublishedQuizByLessonId(lesson.lesson_id);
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
exports.sharedLessonQuizService = {
    async getCourseLessonQuizzes(courseId) {
        const list = await quiz_repository_1.quizRepository.findPublishedLessonQuizzesByCourseId(courseId);
        const map = {};
        for (const item of list) {
            map[item.lesson_id] = item;
        }
        return map;
    },
    async getOrGenerateSharedLessonQuiz(lessonId, userId, userRole) {
        const lesson = await quiz_repository_1.quizRepository.findLessonWithCourseForQuiz(lessonId);
        if (!lesson) {
            throw new quiz_service_1.QuizServiceError('Không tìm thấy bài giảng này', 404);
        }
        const { courseService } = await Promise.resolve().then(() => __importStar(require('./course.service')));
        await courseService.verifyCourseAccessForUser(userId, userRole, lesson.course_id);
        // Chỉ Admin hoặc gia sư CHỦ khóa mới xem đáp án; gia sư khác (vd: học khóa miễn phí) xem như học viên
        let isTutorOrAdmin = userRole === 'admin';
        if (!isTutorOrAdmin && userRole === 'tutor') {
            const { tutorRepository } = await Promise.resolve().then(() => __importStar(require('../repositories/tutor.repository')));
            const tutor = await tutorRepository.findByUserId(userId);
            isTutorOrAdmin = Boolean(tutor && tutor.tutor_id === lesson.course.tutor_id);
        }
        if (!isTutorOrAdmin &&
            lesson.approval_status &&
            lesson.approval_status !== 'approved') {
            throw new quiz_service_1.QuizServiceError('Bài giảng video này chưa được Admin phê duyệt nên chưa thể làm bài Quiz.', 403);
        }
        const formatPayload = (quiz) => isTutorOrAdmin ? toTeacherPreviewQuizPayload(quiz) : toStudentExamQuizPayload(quiz);
        const existing = await quiz_repository_1.quizRepository.findPublishedQuizByLessonId(lesson.lesson_id);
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
    async regenerateSharedLessonQuiz(lessonId, userId, userRole, options) {
        const lesson = await quiz_repository_1.quizRepository.findLessonWithCourseForQuiz(lessonId);
        if (!lesson) {
            throw new quiz_service_1.QuizServiceError('Không tìm thấy bài giảng này', 404);
        }
        if (userRole !== 'admin') {
            if (userRole !== 'tutor') {
                throw new quiz_service_1.QuizServiceError('Chỉ gia sư sở hữu khóa học hoặc Admin mới có thể tạo lại đề Quiz chung của bài giảng.', 403);
            }
            const { tutorRepository } = await Promise.resolve().then(() => __importStar(require('../repositories/tutor.repository')));
            const tutor = await tutorRepository.findByUserId(userId);
            if (!tutor || tutor.tutor_id !== lesson.course.tutor_id) {
                throw new quiz_service_1.QuizServiceError('Bạn không có quyền quản lý Quiz của bài giảng này.', 403);
            }
        }
        if (lesson.approval_status && lesson.approval_status !== 'approved') {
            throw new quiz_service_1.QuizServiceError('Bài giảng phải được Admin duyệt (approved) trước khi sinh đề Quiz chính thức.', 400);
        }
        await quiz_repository_1.quizRepository.archiveQuizzesByLessonId(lesson.lesson_id);
        const created = await generateAndSaveSharedQuiz(lesson, options);
        return {
            quiz: toTeacherPreviewQuizPayload(created)
        };
    },
    async ensureSharedLessonQuizInBackground(lessonId) {
        try {
            const existing = await quiz_repository_1.quizRepository.findPublishedQuizByLessonId(lessonId);
            if (existing) {
                return;
            }
            const lesson = await quiz_repository_1.quizRepository.findLessonWithCourseForQuiz(lessonId);
            if (!lesson || (lesson.approval_status && lesson.approval_status !== 'approved')) {
                return;
            }
            await runDeduplicatedLessonQuizGeneration(lesson);
        }
        catch (error) {
            console.warn(`[SharedLessonQuiz] Không thể tự sinh Quiz nền cho bài ${lessonId}:`, error instanceof Error ? error.message : error);
        }
    }
};
