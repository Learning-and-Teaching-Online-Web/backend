import { adminRepository } from '../repositories/admin.repository';
import { prisma } from '../config/prisma';
import type { AdminStatsQuery } from '../types/adminStats.types';
import { markDirty, markTutorDirty, markUserDirty, scheduleStaticDocsReindex } from './advisorIndexer.service';
import { syncVideoCoursePublishEligibility } from './course.service';
import { handleUserSuspended } from './tutorRefund.service';
import {
  cloneDefaultFaqTemplates,
  cloneDefaultSectionTemplates,
  type PolicyFaqTemplate,
  type PolicySectionTemplate,
} from './policyTemplates';
import {
  POLICY_FIELD_LIMITS,
  SNAKE_TO_POLICY_FIELD,
  getDefaultPolicySettings,
  getPolicyMeta,
  isValidPolicyValue,
  toSnakePolicySettings,
  updatePolicyConfig,
  type NumericPolicyField,
  type PolicyConstraintMeta,
  type PolicySettings,
  type SnakePolicySettings,
} from './systemConfig.service';
import { sharedLessonQuizService } from './sharedLessonQuiz.service';
import { UserRole, UserStatus, VerificationStatus, CourseStatus, PayoutStatus } from '@prisma/client';

export class PolicyValidationError extends Error {
  public readonly details: string[];

  constructor(message: string, details: string[] = []) {
    super(message);
    this.name = 'PolicyValidationError';
    this.details = details;
  }
}

export const adminService = {
  async getDashboardStats(query: AdminStatsQuery = {}) {
    return await adminRepository.getDashboardStats(query);
  },

  async getUsers(query: any) {
    const filters = {
      search: query.search || undefined,
      role: query.role || undefined,
      status: query.status || undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10
    };
    const { users, total } = await adminRepository.getUsers(filters);
    return {
      users,
      total,
      page: filters.page,
      limit: filters.limit
    };
  },

  async updateUserStatus(userId: string, status: string) {
    if (!Object.values(UserStatus).includes(status as UserStatus)) {
      throw new Error('Trạng thái người dùng không hợp lệ');
    }
    const user = await prisma.user.findUnique({ where: { user_id: userId } });
    if (!user) {
      throw new Error('Không tìm thấy người dùng');
    }
    if (user.role === 'admin') {
      throw new Error('Không thể thay đổi trạng thái của tài khoản Quản trị viên!');
    }
    const updatedUser = await adminRepository.updateUserStatus(userId, status as UserStatus);
    markUserDirty(userId);

    // Khóa tài khoản: thu hồi phiên đăng nhập + hủy buổi online sắp tới. Tiền KHÔNG tự hoàn,
    // Admin hoàn từng đơn qua API /admin/bookings/:bookingId/refund.
    let suspension: Awaited<ReturnType<typeof handleUserSuspended>> | null = null;
    if (status === 'suspended' && user.status !== 'suspended') {
      suspension = await handleUserSuspended(userId);
    }
    return suspension ? { ...updatedUser, suspension } : updatedUser;
  },

  async updateUserRole(userId: string, role: string) {
    if (!Object.values(UserRole).includes(role as UserRole)) {
      throw new Error('Vai trò người dùng không hợp lệ');
    }
    const user = await prisma.user.findUnique({ where: { user_id: userId } });
    if (!user) {
      throw new Error('Không tìm thấy người dùng');
    }
    if (user.role === 'admin') {
      throw new Error('Không thể thay đổi vai trò của tài khoản Quản trị viên!');
    }
    return await adminRepository.updateUserRole(userId, role as UserRole);
  },

  async getTutors(query: any) {
    const filters = {
      verifiedStatus: query.verifiedStatus || undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10
    };
    const { tutors, total } = await adminRepository.getTutors(filters);
    return {
      tutors,
      total,
      page: filters.page,
      limit: filters.limit
    };
  },

  async updateTutorVerification(tutorId: string, status: string, adminNote?: string) {
    if (!Object.values(VerificationStatus).includes(status as VerificationStatus)) {
      throw new Error('Trạng thái xác thực không hợp lệ');
    }
    if (status === 'rejected' && !adminNote?.trim()) {
      throw new Error('Vui lòng nhập lý do từ chối hồ sơ.');
    }
    const profile = await adminRepository.updateTutorVerificationStatus(tutorId, status as VerificationStatus, adminNote);
    markTutorDirty(tutorId, { includeCourses: true });
    return profile;
  },

  async getTutorCertificates(tutorId: string) {
    return await adminRepository.getTutorCertificates(tutorId);
  },

  async updateCertificateStatus(certId: string, status: string, adminNote?: string, adminId?: string) {
    if (!Object.values(VerificationStatus).includes(status as VerificationStatus)) {
      throw new Error('Trạng thái duyệt chứng chỉ không hợp lệ');
    }
    return await adminRepository.updateCertificateStatus(certId, status as VerificationStatus, adminNote, adminId);
  },

  async getCourses(query: any) {
    const filters = {
      search: query.search || undefined,
      status: query.status || undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10
    };
    const { courses, total } = await adminRepository.getCourses(filters);
    return {
      courses,
      total,
      page: filters.page,
      limit: filters.limit
    };
  },

  async updateCourseStatus(courseId: string, status: string) {
    if (!Object.values(CourseStatus).includes(status as CourseStatus)) {
      throw new Error('Trạng thái khóa học không hợp lệ');
    }

    if (status === 'published') {
      const courseMeta = await prisma.course.findUnique({
        where: { course_id: courseId },
        select: { type: true }
      });
      if (courseMeta?.type === 'video') {
        const approvedLessonsCount = await prisma.courseLesson.count({
          where: { course_id: courseId, approval_status: 'approved' }
        });
        if (approvedLessonsCount === 0) {
          throw new Error(
            'Khóa học Video chưa có bài giảng nào được duyệt. Vui lòng duyệt ít nhất 1 bài giảng trước khi công khai.'
          );
        }
      }
    }

    const course = await adminRepository.updateCourseStatus(courseId, status as CourseStatus);
    markDirty('course', courseId);
    return course;
  },

  async getVideoLessons(query: any) {
    const filters = {
      approvalStatus: typeof query.approvalStatus === 'string' ? query.approvalStatus : undefined,
      courseId: typeof query.courseId === 'string' ? query.courseId : undefined,
      search: typeof query.search === 'string' ? query.search.trim() : undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10
    };
    const { lessons, total, counts } = await adminRepository.getVideoLessons(filters);
    return {
      lessons,
      total,
      counts,
      page: filters.page,
      limit: filters.limit
    };
  },

  async reviewLesson(
    lessonId: string,
    status: string,
    rejectionReason?: string,
    adminId?: string
  ) {
    if (status !== 'approved' && status !== 'rejected') {
      throw new Error('Trạng thái duyệt bài giảng không hợp lệ (chỉ chấp nhận approved hoặc rejected)');
    }

    const trimmedReason = typeof rejectionReason === 'string' ? rejectionReason.trim() : '';
    if (status === 'rejected' && !trimmedReason) {
      throw new Error('Vui lòng nhập lý do từ chối nội dung video.');
    }

    const existingLesson = await prisma.courseLesson.findUnique({
      where: { lesson_id: lessonId },
      select: { lesson_id: true, course_id: true }
    });
    if (!existingLesson) {
      throw new Error('Không tìm thấy bài giảng video cần duyệt');
    }

    const updated = await adminRepository.reviewLesson(lessonId, {
      approvalStatus: status as VerificationStatus,
      rejectionReason: status === 'rejected' ? trimmedReason : null,
      adminId
    });

    const eligibility = await syncVideoCoursePublishEligibility(updated.course_id);
    markDirty('course', updated.course_id);

    if (status === 'approved') {
      void sharedLessonQuizService.ensureSharedLessonQuizInBackground(updated.lesson_id);
    }

    return {
      lesson: updated,
      course_reverted_to_draft: eligibility.revertedToDraft
    };
  },

  async getTransactions(query: any) {
    const filters = {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10,
      search: typeof query.search === 'string' ? query.search.trim() : undefined,
      paymentMethod: typeof query.paymentMethod === 'string' ? query.paymentMethod.trim() : undefined,
      status: typeof query.status === 'string' ? query.status.trim() : undefined,
    };
    const { transactions, total } = await adminRepository.getTransactions(filters);
    return {
      transactions,
      total,
      page: filters.page,
      limit: filters.limit
    };
  },

  async getPayouts(query: any) {
    const filters = {
      status: query.status || undefined,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10
    };
    const { payouts, total } = await adminRepository.getPayouts(filters);
    return {
      payouts,
      total,
      page: filters.page,
      limit: filters.limit
    };
  },

  async updatePayoutStatus(payoutId: string, status: string, adminId?: string, adminNote?: string) {
    if (!Object.values(PayoutStatus).includes(status as PayoutStatus)) {
      throw new Error('Trạng thái rút tiền không hợp lệ');
    }
    return await adminRepository.updatePayoutStatus(payoutId, status as PayoutStatus, adminId, adminNote);
  },

  async getCommissionLogs(query: any) {
    const filters = {
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10,
      search: typeof query.search === 'string' ? query.search.trim() : undefined,
      sourceType: typeof query.sourceType === 'string' ? query.sourceType.trim() : undefined,
      status: typeof query.status === 'string' ? query.status.trim() : undefined,
    };
    const { logs, total, summary } = await adminRepository.getCommissionLogs(filters);
    return {
      logs,
      total,
      summary,
      page: filters.page,
      limit: filters.limit,
    };
  },

  async getPolicies() {
    const { settings, sections, faqs, updated_at, version } = await getPolicyMeta();
    const defaults = getDefaultPolicySettings();

    const constraints = Object.fromEntries(
      (Object.keys(SNAKE_TO_POLICY_FIELD) as Array<keyof SnakePolicySettings>).map((snakeKey) => {
        const field = SNAKE_TO_POLICY_FIELD[snakeKey];
        return [snakeKey, POLICY_FIELD_LIMITS[field]];
      }),
    ) as Record<keyof SnakePolicySettings, PolicyConstraintMeta>;

    return {
      settings: toSnakePolicySettings(settings),
      defaults: toSnakePolicySettings(defaults),
      constraints,
      sections,
      default_sections: cloneDefaultSectionTemplates(),
      faqs,
      default_faqs: cloneDefaultFaqTemplates(),
      version,
      updated_at: updated_at ? updated_at.toISOString() : null,
    };
  },

  async updatePolicies(rawBody: unknown) {
    if (!rawBody || typeof rawBody !== 'object' || Array.isArray(rawBody)) {
      throw new PolicyValidationError('Dữ liệu cấu hình chính sách không hợp lệ.');
    }

    const body = rawBody as Record<string, unknown>;
    const keys = Object.keys(body).filter((key) => body[key] !== undefined);
    if (keys.length === 0) {
      throw new PolicyValidationError('Vui lòng cung cấp ít nhất một tham số chính sách cần cập nhật.');
    }

    const errors: string[] = [];
    const patch: Partial<PolicySettings> = {};
    let validatedSections: PolicySectionTemplate[] | undefined;
    let validatedFaqs: PolicyFaqTemplate[] | undefined;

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

        const seenIds = new Set<string>();
        const normalized: PolicySectionTemplate[] = [];
        let sectionHasError = false;

        rawSections.forEach((item, index) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            errors.push(`Mục chính sách thứ ${index + 1} không hợp lệ.`);
            sectionHasError = true;
            return;
          }
          const rec = item as Record<string, unknown>;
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

        const normalizedFaqs: PolicyFaqTemplate[] = [];
        let faqHasError = false;

        rawFaqs.forEach((item, index) => {
          if (!item || typeof item !== 'object' || Array.isArray(item)) {
            errors.push(`Câu hỏi FAQ thứ ${index + 1} không hợp lệ.`);
            faqHasError = true;
            return;
          }
          const rec = item as Record<string, unknown>;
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

      if (!(key in SNAKE_TO_POLICY_FIELD)) {
        errors.push(`Tham số "${key}" không được hỗ trợ.`);
        continue;
      }

      const snakeKey = key as keyof SnakePolicySettings;
      const field = SNAKE_TO_POLICY_FIELD[snakeKey];
      const limit = POLICY_FIELD_LIMITS[field];
      const value = body[key];

      if (limit.kind === 'boolean') {
        if (typeof value !== 'boolean') {
          errors.push(`Tham số "${snakeKey}" (${limit.label}) phải là giá trị boolean (true/false).`);
          continue;
        }
        patch.allowOnlineVideoRefund = value;
        continue;
      }

      const numericField = field as NumericPolicyField;
      if (typeof value !== 'number' || !isValidPolicyValue(numericField, value)) {
        errors.push(
          `Tham số "${snakeKey}" (${limit.label}) phải là số trong khoảng ${limit.min} đến ${limit.max}.`,
        );
        continue;
      }

      patch[numericField] = value;
    }

    if (errors.length > 0) {
      throw new PolicyValidationError(errors[0], errors);
    }

    const updated = await updatePolicyConfig({
      settingsPatch: patch,
      sections: validatedSections,
      faqs: validatedFaqs,
    });

    try {
      scheduleStaticDocsReindex();
    } catch (reindexError) {
      console.error('[adminService] scheduleStaticDocsReindex failed:', reindexError);
    }

    return {
      settings: toSnakePolicySettings(updated.settings),
      sections: updated.sections,
      faqs: updated.faqs,
      version: updated.version,
      updated_at: new Date().toISOString(),
      reindex: 'scheduled' as const,
    };
  },
};
