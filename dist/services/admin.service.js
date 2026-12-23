"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.adminService = exports.PolicyValidationError = void 0;
const admin_repository_1 = require("../repositories/admin.repository");
const prisma_1 = require("../config/prisma");
const advisorIndexer_service_1 = require("./advisorIndexer.service");
const course_service_1 = require("./course.service");
const tutorRefund_service_1 = require("./tutorRefund.service");
const policyTemplates_1 = require("./policyTemplates");
const systemConfig_service_1 = require("./systemConfig.service");
const sharedLessonQuiz_service_1 = require("./sharedLessonQuiz.service");
const client_1 = require("@prisma/client");
class PolicyValidationError extends Error {
    details;
    constructor(message, details = []) {
        super(message);
        this.name = 'PolicyValidationError';
        this.details = details;
    }
}
exports.PolicyValidationError = PolicyValidationError;
exports.adminService = {
    async getDashboardStats(query = {}) {
        return await admin_repository_1.adminRepository.getDashboardStats(query);
    },
    async getUsers(query) {
        const filters = {
            search: query.search || undefined,
            role: query.role || undefined,
            status: query.status || undefined,
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10
        };
        const { users, total } = await admin_repository_1.adminRepository.getUsers(filters);
        return {
            users,
            total,
            page: filters.page,
            limit: filters.limit
        };
    },
    async updateUserStatus(userId, status) {
        if (!Object.values(client_1.UserStatus).includes(status)) {
            throw new Error('Trạng thái người dùng không hợp lệ');
        }
        const user = await prisma_1.prisma.user.findUnique({ where: { user_id: userId } });
        if (!user) {
            throw new Error('Không tìm thấy người dùng');
        }
        if (user.role === 'admin') {
            throw new Error('Không thể thay đổi trạng thái của tài khoản Quản trị viên!');
        }
        const updatedUser = await admin_repository_1.adminRepository.updateUserStatus(userId, status);
        (0, advisorIndexer_service_1.markUserDirty)(userId);
        // Khóa tài khoản: thu hồi phiên đăng nhập + hủy buổi online sắp tới. Tiền KHÔNG tự hoàn,
        // Admin hoàn từng đơn qua API /admin/bookings/:bookingId/refund.
        let suspension = null;
        if (status === 'suspended' && user.status !== 'suspended') {
            suspension = await (0, tutorRefund_service_1.handleUserSuspended)(userId);
        }
        return suspension ? { ...updatedUser, suspension } : updatedUser;
    },
    async updateUserRole(userId, role) {
        if (!Object.values(client_1.UserRole).includes(role)) {
            throw new Error('Vai trò người dùng không hợp lệ');
        }
        const user = await prisma_1.prisma.user.findUnique({ where: { user_id: userId } });
        if (!user) {
            throw new Error('Không tìm thấy người dùng');
        }
        if (user.role === 'admin') {
            throw new Error('Không thể thay đổi vai trò của tài khoản Quản trị viên!');
        }
        return await admin_repository_1.adminRepository.updateUserRole(userId, role);
    },
    async getTutors(query) {
        const filters = {
            verifiedStatus: query.verifiedStatus || undefined,
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10
        };
        const { tutors, total } = await admin_repository_1.adminRepository.getTutors(filters);
        return {
            tutors,
            total,
            page: filters.page,
            limit: filters.limit
        };
    },
    async updateTutorVerification(tutorId, status, adminNote) {
        if (!Object.values(client_1.VerificationStatus).includes(status)) {
            throw new Error('Trạng thái xác thực không hợp lệ');
        }
        if (status === 'rejected' && !adminNote?.trim()) {
            throw new Error('Vui lòng nhập lý do từ chối hồ sơ.');
        }
        const profile = await admin_repository_1.adminRepository.updateTutorVerificationStatus(tutorId, status, adminNote);
        (0, advisorIndexer_service_1.markTutorDirty)(tutorId, { includeCourses: true });
        return profile;
    },
    async getTutorCertificates(tutorId) {
        return await admin_repository_1.adminRepository.getTutorCertificates(tutorId);
    },
    async updateCertificateStatus(certId, status, adminNote, adminId) {
        if (!Object.values(client_1.VerificationStatus).includes(status)) {
            throw new Error('Trạng thái duyệt chứng chỉ không hợp lệ');
        }
        return await admin_repository_1.adminRepository.updateCertificateStatus(certId, status, adminNote, adminId);
    },
    async getCourses(query) {
        const filters = {
            search: query.search || undefined,
            status: query.status || undefined,
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10
        };
        const { courses, total } = await admin_repository_1.adminRepository.getCourses(filters);
        return {
            courses,
            total,
            page: filters.page,
            limit: filters.limit
        };
    },
    async updateCourseStatus(courseId, status) {
        if (!Object.values(client_1.CourseStatus).includes(status)) {
            throw new Error('Trạng thái khóa học không hợp lệ');
        }
        if (status === 'published') {
            const courseMeta = await prisma_1.prisma.course.findUnique({
                where: { course_id: courseId },
                select: { type: true }
            });
            if (courseMeta?.type === 'video') {
                const approvedLessonsCount = await prisma_1.prisma.courseLesson.count({
                    where: { course_id: courseId, approval_status: 'approved' }
                });
                if (approvedLessonsCount === 0) {
                    throw new Error('Khóa học Video chưa có bài giảng nào được duyệt. Vui lòng duyệt ít nhất 1 bài giảng trước khi công khai.');
                }
            }
        }
        const course = await admin_repository_1.adminRepository.updateCourseStatus(courseId, status);
        (0, advisorIndexer_service_1.markDirty)('course', courseId);
        return course;
    },
    async getVideoLessons(query) {
        const filters = {
            approvalStatus: typeof query.approvalStatus === 'string' ? query.approvalStatus : undefined,
            courseId: typeof query.courseId === 'string' ? query.courseId : undefined,
            search: typeof query.search === 'string' ? query.search.trim() : undefined,
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10
        };
        const { lessons, total, counts } = await admin_repository_1.adminRepository.getVideoLessons(filters);
        return {
            lessons,
            total,
            counts,
            page: filters.page,
            limit: filters.limit
        };
    },
    async reviewLesson(lessonId, status, rejectionReason, adminId) {
        if (status !== 'approved' && status !== 'rejected') {
            throw new Error('Trạng thái duyệt bài giảng không hợp lệ (chỉ chấp nhận approved hoặc rejected)');
        }
        const trimmedReason = typeof rejectionReason === 'string' ? rejectionReason.trim() : '';
        if (status === 'rejected' && !trimmedReason) {
            throw new Error('Vui lòng nhập lý do từ chối nội dung video.');
        }
        const existingLesson = await prisma_1.prisma.courseLesson.findUnique({
            where: { lesson_id: lessonId },
            select: { lesson_id: true, course_id: true }
        });
        if (!existingLesson) {
            throw new Error('Không tìm thấy bài giảng video cần duyệt');
        }
        const updated = await admin_repository_1.adminRepository.reviewLesson(lessonId, {
            approvalStatus: status,
            rejectionReason: status === 'rejected' ? trimmedReason : null,
            adminId
        });
        const eligibility = await (0, course_service_1.syncVideoCoursePublishEligibility)(updated.course_id);
        (0, advisorIndexer_service_1.markDirty)('course', updated.course_id);
        if (status === 'approved') {
            void sharedLessonQuiz_service_1.sharedLessonQuizService.ensureSharedLessonQuizInBackground(updated.lesson_id);
        }
        return {
            lesson: updated,
            course_reverted_to_draft: eligibility.revertedToDraft
        };
    },
    async getTransactions(query) {
        const filters = {
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10,
            search: typeof query.search === 'string' ? query.search.trim() : undefined,
            paymentMethod: typeof query.paymentMethod === 'string' ? query.paymentMethod.trim() : undefined,
            status: typeof query.status === 'string' ? query.status.trim() : undefined,
        };
        const { transactions, total } = await admin_repository_1.adminRepository.getTransactions(filters);
        return {
            transactions,
            total,
            page: filters.page,
            limit: filters.limit
        };
    },
    async getPayouts(query) {
        const filters = {
            status: query.status || undefined,
            page: Number(query.page) || 1,
            limit: Number(query.limit) || 10
        };
        const { payouts, total } = await admin_repository_1.adminRepository.getPayouts(filters);
        return {
            payouts,
            total,
            page: filters.page,
            limit: filters.limit
        };
    },
    async updatePayoutStatus(payoutId, status, adminId) {
        if (!Object.values(client_1.PayoutStatus).includes(status)) {
            throw new Error('Trạng thái rút tiền không hợp lệ');
        }
        return await admin_repository_1.adminRepository.updatePayoutStatus(payoutId, status, adminId);
    },
    async getPolicies() {
        const { settings, sections, faqs, updated_at, version } = await (0, systemConfig_service_1.getPolicyMeta)();
        const defaults = (0, systemConfig_service_1.getDefaultPolicySettings)();
        const constraints = Object.fromEntries(Object.keys(systemConfig_service_1.SNAKE_TO_POLICY_FIELD).map((snakeKey) => {
            const field = systemConfig_service_1.SNAKE_TO_POLICY_FIELD[snakeKey];
            return [snakeKey, systemConfig_service_1.POLICY_FIELD_LIMITS[field]];
        }));
        return {
            settings: (0, systemConfig_service_1.toSnakePolicySettings)(settings),
            defaults: (0, systemConfig_service_1.toSnakePolicySettings)(defaults),
            constraints,
            sections,
            default_sections: (0, policyTemplates_1.cloneDefaultSectionTemplates)(),
            faqs,
            default_faqs: (0, policyTemplates_1.cloneDefaultFaqTemplates)(),
            version,
            updated_at: updated_at ? updated_at.toISOString() : null,
        };
    },
    async updatePolicies(rawBody) {
        if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
            throw new PolicyValidationError('Dữ liệu cấu hình chính sách không hợp lệ.');
        }
        const body = rawBody;
        const keys = Object.keys(body).filter((key) => body[key] !== undefined);
        if (keys.length === 0) {
            throw new PolicyValidationError('Vui lòng cung cấp ít nhất một tham số chính sách cần cập nhật.');
        }
        const errors = [];
        const patch = {};
        let validatedSections;
        let validatedFaqs;
        for (const key of keys) {
            if (key === 'sections') {
                const rawSections = body.sections;
                if (!Array.isArray(rawSections) || rawSections.length === 0) {
                    errors.push('Danh sách mục chính sách (sections) phải là mảng có ít nhất 1 mục.');
                    continue;
                }
                if (rawSections.length > 50) {
                    errors.push('Số lượng mục chính sách tối đa là 50.');
                    continue;
                }
                const seenIds = new Set();
                const normalized = [];
                let sectionHasError = false;
                rawSections.forEach((item, index) => {
                    if (!item || typeof item !== 'object' || Array.isArray(item)) {
                        errors.push(`Mục chính sách thứ ${index + 1} không hợp lệ.`);
                        sectionHasError = true;
                        return;
                    }
                    const rec = item;
                    const id = typeof rec.id === 'string' ? rec.id.trim() : '';
                    const title = typeof rec.title === 'string' ? rec.title.trim() : '';
                    const content = typeof rec.content === 'string' ? rec.content.trim() : '';
                    if (!id || !/^[a-zA-Z0-9_-]{1,64}$/.test(id)) {
                        errors.push(`ID mục chính sách thứ ${index + 1} không hợp lệ (chỉ dùng a-z, 0-9, _, -).`);
                        sectionHasError = true;
                        return;
                    }
                    if (seenIds.has(id)) {
                        errors.push(`ID mục chính sách "${id}" bị trùng lặp.`);
                        sectionHasError = true;
                        return;
                    }
                    if (!title) {
                        errors.push(`Tiêu đề mục chính sách "${id}" không được để trống.`);
                        sectionHasError = true;
                        return;
                    }
                    if (!content) {
                        errors.push(`Nội dung mục chính sách "${id}" không được để trống.`);
                        sectionHasError = true;
                        return;
                    }
                    seenIds.add(id);
                    normalized.push({ id, title, content });
                });
                if (!sectionHasError) {
                    validatedSections = normalized;
                }
                continue;
            }
            if (key === 'faqs') {
                const rawFaqs = body.faqs;
                if (!Array.isArray(rawFaqs)) {
                    errors.push('Danh sách câu hỏi thường gặp (faqs) phải là mảng.');
                    continue;
                }
                if (rawFaqs.length > 100) {
                    errors.push('Số lượng câu hỏi FAQ tối đa là 100.');
                    continue;
                }
                const normalizedFaqs = [];
                let faqHasError = false;
                rawFaqs.forEach((item, index) => {
                    if (!item || typeof item !== 'object' || Array.isArray(item)) {
                        errors.push(`Câu hỏi FAQ thứ ${index + 1} không hợp lệ.`);
                        faqHasError = true;
                        return;
                    }
                    const rec = item;
                    const id = typeof rec.id === 'string' && rec.id.trim() ? rec.id.trim() : `faq-${index + 1}`;
                    const question = typeof rec.question === 'string' ? rec.question.trim() : '';
                    const answer = typeof rec.answer === 'string' ? rec.answer.trim() : '';
                    if (!question) {
                        errors.push(`Câu hỏi FAQ #${index + 1} không được để trống.`);
                        faqHasError = true;
                        return;
                    }
                    if (!answer) {
                        errors.push(`Câu trả lời FAQ #${index + 1} không được để trống.`);
                        faqHasError = true;
                        return;
                    }
                    normalizedFaqs.push({ id, question, answer });
                });
                if (!faqHasError) {
                    validatedFaqs = normalizedFaqs;
                }
                continue;
            }
            if (!(key in systemConfig_service_1.SNAKE_TO_POLICY_FIELD)) {
                errors.push(`Tham số "${key}" không được hỗ trợ.`);
                continue;
            }
            const snakeKey = key;
            const field = systemConfig_service_1.SNAKE_TO_POLICY_FIELD[snakeKey];
            const limit = systemConfig_service_1.POLICY_FIELD_LIMITS[field];
            const value = body[key];
            if (limit.kind === 'boolean') {
                if (typeof value !== 'boolean') {
                    errors.push(`Tham số "${snakeKey}" (${limit.label}) phải là giá trị boolean (true/false).`);
                    continue;
                }
                patch.allowOnlineVideoRefund = value;
                continue;
            }
            const numericField = field;
            if (typeof value !== 'number' || !(0, systemConfig_service_1.isValidPolicyValue)(numericField, value)) {
                errors.push(`Tham số "${snakeKey}" (${limit.label}) phải là số trong khoảng ${limit.min} đến ${limit.max}.`);
                continue;
            }
            patch[numericField] = value;
        }
        if (errors.length > 0) {
            throw new PolicyValidationError(errors[0], errors);
        }
        const updated = await (0, systemConfig_service_1.updatePolicyConfig)({
            settingsPatch: patch,
            sections: validatedSections,
            faqs: validatedFaqs,
        });
        try {
            (0, advisorIndexer_service_1.scheduleStaticDocsReindex)();
        }
        catch (reindexError) {
            console.error('[adminService] scheduleStaticDocsReindex failed:', reindexError);
        }
        return {
            settings: (0, systemConfig_service_1.toSnakePolicySettings)(updated.settings),
            sections: updated.sections,
            faqs: updated.faqs,
            version: updated.version,
            updated_at: new Date().toISOString(),
            reindex: 'scheduled',
        };
    },
};
