"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.quizRepository = void 0;
const prisma_1 = require("../config/prisma");
const studentCode_util_1 = require("../utils/studentCode.util");
exports.quizRepository = {
    async findStudentProfileByUserId(userId) {
        return await prisma_1.prisma.studentProfile.findUnique({
            where: { user_id: userId }
        });
    },
    async createStudentProfile(userId) {
        return await (0, studentCode_util_1.withUniqueStudentCodeRetry)((studentCode) => prisma_1.prisma.studentProfile.create({
            data: { user_id: userId, student_code: studentCode }
        }));
    },
    async findAttemptsByStudentId(studentId) {
        return await prisma_1.prisma.quizAttempt.findMany({
            where: { student_id: studentId },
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
            },
            orderBy: { created_at: 'desc' }
        });
    },
    async insertAttempt(data) {
        return await prisma_1.prisma.quizAttempt.create({
            data
        });
    },
    async findCourseById(courseId) {
        return await prisma_1.prisma.course.findUnique({
            where: { course_id: courseId },
            select: {
                course_id: true,
                title: true
            }
        });
    },
    async findLessonForQuizById(lessonId) {
        return await prisma_1.prisma.courseLesson.findUnique({
            where: { lesson_id: lessonId },
            select: {
                lesson_id: true,
                course_id: true,
                title: true,
                description: true,
                order_index: true,
                approval_status: true,
                summary_status: true,
                ai_summary: true,
                transcript: true
            }
        });
    },
    async findApprovedLessonsForCourseQuiz(courseId, lessonIds) {
        return await prisma_1.prisma.courseLesson.findMany({
            where: {
                course_id: courseId,
                approval_status: 'approved',
                ...(lessonIds && lessonIds.length > 0 ? { lesson_id: { in: lessonIds } } : {})
            },
            orderBy: { order_index: 'asc' },
            select: {
                lesson_id: true,
                course_id: true,
                title: true,
                description: true,
                order_index: true,
                approval_status: true,
                summary_status: true,
                ai_summary: true,
                transcript: true
            }
        });
    },
    async findLessonWithCourseForQuiz(lessonId) {
        return await prisma_1.prisma.courseLesson.findUnique({
            where: { lesson_id: lessonId },
            select: {
                lesson_id: true,
                course_id: true,
                title: true,
                description: true,
                order_index: true,
                approval_status: true,
                summary_status: true,
                ai_summary: true,
                transcript: true,
                course: {
                    select: {
                        course_id: true,
                        title: true,
                        tutor_id: true
                    }
                }
            }
        });
    },
    async findPublishedQuizByLessonId(lessonId) {
        return await prisma_1.prisma.quiz.findFirst({
            where: {
                lesson_id: lessonId,
                status: 'published',
                // Chỉ đề Quiz chung chính thức (max_attempts = 0); bỏ qua đề luyện tập học viên tự sinh (max_attempts = 5)
                max_attempts: 0
            },
            orderBy: { created_at: 'desc' },
            include: {
                questions: {
                    orderBy: { order_index: 'asc' },
                    include: {
                        source_lesson: {
                            select: {
                                lesson_id: true,
                                title: true,
                                order_index: true
                            }
                        },
                        options: {
                            orderBy: { order_index: 'asc' }
                        }
                    }
                }
            }
        });
    },
    async findPublishedLessonQuizzesByCourseId(courseId) {
        const rows = await prisma_1.prisma.quiz.findMany({
            where: {
                course_id: courseId,
                lesson_id: { not: null },
                status: 'published',
                max_attempts: 0
            },
            orderBy: { created_at: 'desc' },
            select: {
                quiz_id: true,
                lesson_id: true,
                title: true,
                passing_score: true,
                generated_by_ai: true,
                created_at: true,
                _count: {
                    select: { questions: true }
                }
            }
        });
        const latestByLesson = new Map();
        for (const row of rows) {
            if (!row.lesson_id || latestByLesson.has(row.lesson_id))
                continue;
            latestByLesson.set(row.lesson_id, {
                quiz_id: row.quiz_id,
                lesson_id: row.lesson_id,
                title: row.title,
                passing_score: row.passing_score,
                question_count: row._count.questions,
                generated_by_ai: row.generated_by_ai,
                created_at: row.created_at
            });
        }
        return Array.from(latestByLesson.values());
    },
    async archiveQuizzesByLessonId(lessonId) {
        const res = await prisma_1.prisma.quiz.updateMany({
            where: {
                lesson_id: lessonId,
                status: 'published',
                max_attempts: 0
            },
            data: {
                status: 'archived'
            }
        });
        return res.count;
    },
    async findQuizWithQuestionsById(quizId) {
        return await prisma_1.prisma.quiz.findUnique({
            where: { quiz_id: quizId },
            include: {
                questions: {
                    orderBy: { order_index: 'asc' },
                    include: {
                        source_lesson: {
                            select: {
                                lesson_id: true,
                                title: true,
                                order_index: true
                            }
                        },
                        options: {
                            orderBy: { order_index: 'asc' }
                        }
                    }
                }
            }
        });
    },
    async countAttemptsByStudentAndQuiz(studentId, quizId) {
        return await prisma_1.prisma.quizAttempt.count({
            where: {
                student_id: studentId,
                quiz_id: quizId
            }
        });
    },
    /**
     * [BE-D11] Lấy chi tiết một lượt làm bài kèm thông tin đề thi, khóa học, câu hỏi, giải thích và đáp án.
     */
    async findAttemptDetailById(attemptId) {
        return await prisma_1.prisma.quizAttempt.findUnique({
            where: { attempt_id: attemptId },
            include: {
                quiz: {
                    include: {
                        course: {
                            select: {
                                course_id: true,
                                title: true
                            }
                        },
                        questions: {
                            orderBy: { order_index: 'asc' },
                            include: {
                                source_lesson: {
                                    select: {
                                        lesson_id: true,
                                        title: true,
                                        order_index: true
                                    }
                                },
                                options: {
                                    orderBy: { order_index: 'asc' }
                                }
                            }
                        }
                    }
                }
            }
        });
    },
    async markLessonQuizPassed(studentId, lessonId, attemptId) {
        const now = new Date();
        const existing = await prisma_1.prisma.lessonProgress.findUnique({
            where: {
                student_id_lesson_id: {
                    student_id: studentId,
                    lesson_id: lessonId
                }
            },
            select: {
                video_qualified: true,
                completed_at: true
            }
        });
        const isCompleted = Boolean(existing?.video_qualified);
        return await prisma_1.prisma.lessonProgress.upsert({
            where: {
                student_id_lesson_id: {
                    student_id: studentId,
                    lesson_id: lessonId
                }
            },
            create: {
                student_id: studentId,
                lesson_id: lessonId,
                watched_seconds: 0,
                video_duration_seconds: 0,
                video_progress_percent: 0,
                video_qualified: false,
                quiz_passed: true,
                passed_attempt_id: attemptId,
                is_completed: false,
                completed_at: null
            },
            update: {
                quiz_passed: true,
                passed_attempt_id: attemptId,
                is_completed: isCompleted,
                completed_at: isCompleted ? (existing?.completed_at ?? now) : null,
                updated_at: now
            }
        });
    },
    async findFirstQuiz() {
        return await prisma_1.prisma.quiz.findFirst();
    },
    async createMockQuizIfNone(courseId) {
        // If no quiz exists in database, let's look up or create a mock quiz for tests
        const existing = await prisma_1.prisma.quiz.findFirst({
            where: { course_id: courseId }
        });
        if (existing)
            return existing;
        return await prisma_1.prisma.quiz.create({
            data: {
                course_id: courseId,
                title: 'Kiểm tra kiến thức cơ bản',
                description: 'Bài kiểm tra nhanh tổng hợp kiến thức cơ bản của khóa học.',
                max_attempts: 5,
                passing_score: 5,
                status: 'published'
            }
        });
    },
    /**
     * [BE-D09] Lưu đề thi gồm 3 bảng Quiz -> QuizQuestion -> QuizOption trong cùng 1 Prisma Transaction.
     * Nếu bất kỳ bước nào lỗi, toàn bộ transaction sẽ tự động rollback.
     */
    async saveQuizWithQuestions(input) {
        if (!input.course_id || !input.course_id.trim()) {
            throw new Error('course_id không được để trống khi lưu đề kiểm tra.');
        }
        if (!input.title || !input.title.trim()) {
            throw new Error('title không được để trống khi lưu đề kiểm tra.');
        }
        if (!Array.isArray(input.questions) || input.questions.length === 0) {
            throw new Error('Danh sách câu hỏi không được rỗng khi lưu đề kiểm tra.');
        }
        return await prisma_1.prisma.$transaction(async (tx) => {
            const createdQuiz = await tx.quiz.create({
                data: {
                    course_id: input.course_id,
                    ...(input.lesson_id ? { lesson_id: input.lesson_id } : {}),
                    title: input.title,
                    description: input.description ?? null,
                    time_limit_minutes: input.time_limit_minutes ?? null,
                    max_attempts: input.max_attempts ?? 1,
                    passing_score: input.passing_score ?? null,
                    status: input.status ?? 'draft',
                    generated_by_ai: input.generated_by_ai ?? false,
                    ai_model_version: input.ai_model_version ?? null
                }
            });
            const savedQuestions = [];
            for (let qIndex = 0; qIndex < input.questions.length; qIndex++) {
                const questionInput = input.questions[qIndex];
                const createdQuestion = await tx.quizQuestion.create({
                    data: {
                        quiz_id: createdQuiz.quiz_id,
                        question_text: questionInput.question_text,
                        question_type: questionInput.question_type ?? 'multiple_choice',
                        explanation: questionInput.explanation ?? null,
                        source_lesson_id: questionInput.source_lesson_id ?? null,
                        source_timestamp_seconds: typeof questionInput.source_timestamp_seconds === 'number' &&
                            Number.isFinite(questionInput.source_timestamp_seconds)
                            ? Math.max(0, Math.floor(questionInput.source_timestamp_seconds))
                            : null,
                        points: questionInput.points ?? 1,
                        order_index: questionInput.order_index ?? qIndex
                    },
                    include: {
                        source_lesson: {
                            select: {
                                lesson_id: true,
                                title: true,
                                order_index: true
                            }
                        }
                    }
                });
                const savedOptions = [];
                for (let oIndex = 0; oIndex < questionInput.options.length; oIndex++) {
                    const optionInput = questionInput.options[oIndex];
                    const createdOption = await tx.quizOption.create({
                        data: {
                            question_id: createdQuestion.question_id,
                            content: optionInput.content,
                            is_correct: optionInput.is_correct,
                            order_index: oIndex
                        }
                    });
                    savedOptions.push(createdOption);
                }
                savedQuestions.push({
                    ...createdQuestion,
                    options: savedOptions
                });
            }
            return {
                ...createdQuiz,
                questions: savedQuestions
            };
        });
    }
};
