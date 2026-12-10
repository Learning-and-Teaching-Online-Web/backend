import { adminRepository } from '../repositories/admin.repository';
import { prisma } from '../config/prisma';
import { markDirty, markTutorDirty, markUserDirty, scheduleStaticDocsReindex } from './advisorIndexer.service';
import { syncVideoCoursePublishEligibility } from './course.service';
import {
  POLICY_FIELD_LIMITS,
  SNAKE_TO_POLICY_FIELD,
  computePolicyVersion,
  getDefaultPolicySettings,
  getPolicyMeta,
  isValidPolicyValue,
  toSnakePolicySettings,
  updatePolicySettings,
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
  async getDashboardStats() {
    return await adminRepository.getDashboardStats();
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
    return updatedUser;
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
      limit: Number(query.limit) || 10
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

  async updatePayoutStatus(payoutId: string, status: string, adminId?: string) {
    if (!Object.values(PayoutStatus).includes(status as PayoutStatus)) {
      throw new Error('Trạng thái rút tiền không hợp lệ');
    }
    return await adminRepository.updatePayoutStatus(payoutId, status as PayoutStatus, adminId);
  },

  async getPolicies() {
    const { settings, updated_at, version } = await getPolicyMeta();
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

    for (const key of keys) {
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

    const updated = await updatePolicySettings(patch);
    const version = computePolicyVersion(updated);

    try {
      scheduleStaticDocsReindex();
    } catch (reindexError) {
      console.error('[adminService] scheduleStaticDocsReindex failed:', reindexError);
    }

    return {
      settings: toSnakePolicySettings(updated),
      version,
      updated_at: new Date().toISOString(),
      reindex: 'scheduled' as const,
    };
  },
};
