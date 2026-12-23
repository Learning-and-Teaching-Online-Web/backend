import { prisma } from '../config/prisma';
import type {
  AdvisorActionCard,
  AdvisorCourseType,
  AdvisorGradeLevel,
  AdvisorSlots
} from '../types/advisor.types';
import { normalizeVietnamese } from '../utils/advisorText';
import {
  gradeLevelToReferenceGroup,
  parsePriceRangeK,
  type PriceRangeVnd,
  type ReferencePriceGroup
} from '../utils/referencePrice.util';
import {
  PLACEMENT_FEE_PERCENT,
  REFUND_WINDOW_DAYS,
  STUDENT_COMMISSION_PERCENT,
  STUDENT_FAULT_PENALTY_PERCENT,
  TUTOR_FAULT_PENALTY_PERCENT
} from './advisorPolicy';
import { getCachedPolicySettings, type PolicySettings } from './systemConfig.service';
import { fetchPublicCourseData, type CourseCandidateData } from './advisorRetriever.service';

/**
 * Công cụ nghiệp vụ cho Chatbox AI tư vấn [BE-ADV-06].
 * Mọi hàm chỉ ĐỌC dữ liệu (không ghi DB, không thanh toán, không tạo đơn): hành động thật luôn do người dùng
 * bấm trên trang của hệ thống. Số liệu lấy trực tiếp từ DB, không bịa; thiếu thông tin thì trả danh sách còn thiếu.
 */

export const ADVISOR_COMPARE_MAX_COURSES = 3;
export const ADVISOR_LOGIN_URL = '/auth';
export const ADVISOR_WALLET_URL = '/student/dashboard?tab=wallet';
export const ADVISOR_REQUEST_FORM_URL = '/tim-gia-su';

export type AdvisorUserRole = 'guest' | 'student' | 'tutor' | 'admin';

/** Định dạng tiền Việt: 1200000 ➜ "1.200.000đ", 0 ➜ "Miễn phí". */
export function formatVndLabel(amount: number): string {
  if (!Number.isFinite(amount) || amount <= 0) return 'Miễn phí';
  return `${new Intl.NumberFormat('vi-VN').format(Math.round(amount))}đ`;
}

/** Định dạng số dư ví: 0 ➜ "0đ" (số dư 0 không phải "Miễn phí"). */
export function formatVndBalance(amount: number): string {
  const value = Number.isFinite(amount) ? Math.round(amount) : 0;
  return `${new Intl.NumberFormat('vi-VN').format(value)}đ`;
}

// ---------------------------------------------------------------------------
// 1. Bảng giá tham khảo học Offline
// ---------------------------------------------------------------------------

export interface ReferencePriceRow {
  sessions_per_week: number;
  /** Khung giá/tháng của gia sư sinh viên (VND); null nếu dữ liệu sai định dạng. */
  student_tutor: PriceRangeVnd | null;
  student_tutor_label: string | null;
  /** Khung giá/tháng của giáo viên (VND); null nếu dữ liệu sai định dạng. */
  teacher_tutor: PriceRangeVnd | null;
  teacher_tutor_label: string | null;
}

export interface ReferencePricesResult {
  grade_group: ReferencePriceGroup | null;
  rows: ReferencePriceRow[];
  /** Ô thông tin còn thiếu để tra bảng giá (VD: chưa biết khối lớp). */
  missing: Array<'grade_level'>;
}

const EXAM_OR_LANGUAGE_PATTERN =
  /\b(tieng anh|anh van|ngoai ngu|ielts|toeic|toefl|tieng nhat|tieng han|tieng trung|tieng phap|luyen thi dai hoc|thi dai hoc|ltdh)\b/;

/** Nhóm bảng giá: luyện thi đại học / ngoại ngữ có bảng riêng, còn lại theo khối lớp. */
export function resolveReferenceGroup(slots: AdvisorSlots): ReferencePriceGroup | null {
  const text = normalizeVietnamese([slots.subject, slots.goal, slots.level].filter(Boolean).join(' '));
  if (EXAM_OR_LANGUAGE_PATTERN.test(text)) {
    return 'LTDH - NGOẠI NGỮ';
  }
  return gradeLevelToReferenceGroup(slots.grade_level);
}

function formatRange(range: PriceRangeVnd | null): string | null {
  if (!range) return null;
  const min = formatVndLabel(range.min);
  return range.min === range.max ? `${min}/tháng` : `${min} – ${formatVndLabel(range.max)}/tháng`;
}

/**
 * Tra bảng giá tham khảo học Offline theo nhóm lớp (và số buổi/tuần nếu đã biết).
 * Chưa rõ nhóm lớp ➜ rows rỗng + missing = ['grade_level'] (không đoán).
 */
export async function getReferencePrices(slots: AdvisorSlots): Promise<ReferencePricesResult> {
  const group = resolveReferenceGroup(slots);
  if (!group) {
    return { grade_group: null, rows: [], missing: ['grade_level'] };
  }

  const sessions = slots.sessions_per_week;
  const records = await prisma.referencePrice.findMany({
    where: { grade_group: group, ...(typeof sessions === 'number' ? { sessions_per_week: sessions } : {}) },
    orderBy: { sessions_per_week: 'asc' }
  });

  const rows = records.map((record): ReferencePriceRow => {
    const student = parsePriceRangeK(record.student_tutor_price);
    const teacher = parsePriceRangeK(record.teacher_tutor_price);
    return {
      sessions_per_week: record.sessions_per_week,
      student_tutor: student,
      student_tutor_label: formatRange(student),
      teacher_tutor: teacher,
      teacher_tutor_label: formatRange(teacher)
    };
  });
  return { grade_group: group, rows, missing: [] };
}

// ---------------------------------------------------------------------------
// 2. Soạn nháp yêu cầu mở lớp Offline (không ghi DB)
// ---------------------------------------------------------------------------

export type ClassRequestMissingField = 'grade_level' | 'subject' | 'sessions_per_week' | 'district_or_province';

export interface ClassRequestDraft {
  grade_level?: AdvisorGradeLevel;
  subject_name?: string;
  sessions_per_week?: number;
  district?: string;
  province?: string;
  /** Học phí mong muốn mỗi tháng (VND), lấy từ ngân sách người dùng đã nói. */
  desired_price?: number;
  academic_level?: string;
}

export interface ClassRequestDraftResult {
  draft: ClassRequestDraft;
  missing_fields: ClassRequestMissingField[];
  /** Thông tin liên hệ chatbox KHÔNG thu thập: người dùng tự điền trên form. */
  form_only_fields: readonly ['student_name', 'phone', 'address_detail'];
  form_url: string;
}

/** Soạn nháp từ các ô thông tin đã biết; chỉ trả thứ người dùng đã nói, thiếu gì báo thiếu đó. */
export function draftClassRequest(slots: AdvisorSlots): ClassRequestDraftResult {
  const draft: ClassRequestDraft = {};
  if (slots.grade_level) draft.grade_level = slots.grade_level;
  if (slots.subject) draft.subject_name = slots.subject;
  if (typeof slots.sessions_per_week === 'number') draft.sessions_per_week = slots.sessions_per_week;
  if (slots.district) draft.district = slots.district;
  if (slots.province) draft.province = slots.province;
  if (typeof slots.max_price === 'number') draft.desired_price = slots.max_price;
  if (slots.level) draft.academic_level = slots.level;

  const missing: ClassRequestMissingField[] = [];
  if (!draft.grade_level) missing.push('grade_level');
  if (!draft.subject_name) missing.push('subject');
  if (draft.sessions_per_week === undefined) missing.push('sessions_per_week');
  if (!draft.district && !draft.province) missing.push('district_or_province');

  return {
    draft,
    missing_fields: missing,
    form_only_fields: ['student_name', 'phone', 'address_detail'],
    form_url: ADVISOR_REQUEST_FORM_URL
  };
}

// ---------------------------------------------------------------------------
// 3. So sánh khóa học
// ---------------------------------------------------------------------------

export type CompareRejectReason = 'not_enough_courses' | 'ids_not_in_previous_cards';

export interface CompareCoursesResult {
  status: 'ok' | 'rejected';
  reason?: CompareRejectReason;
  courses: CourseCandidateData[];
  /** Id người dùng nhắc tới nhưng không nằm trong các thẻ đã hiển thị ở lượt trước. */
  rejected_ids: string[];
  cheapest_course_id: string | null;
  highest_rated_course_id: string | null;
}

function rejectCompare(reason: CompareRejectReason, rejectedIds: string[]): CompareCoursesResult {
  return {
    status: 'rejected',
    reason,
    courses: [],
    rejected_ids: rejectedIds,
    cheapest_course_id: null,
    highest_rated_course_id: null
  };
}

/**
 * So sánh 2–3 khóa học bằng dữ liệu mới nhất từ DB.
 * Chỉ nhận các id nằm trong `lastCardIds` (thẻ bot đã hiển thị ở lượt trước) để không bị lừa đưa id lạ.
 */
export async function compareCourses(
  requestedIds: readonly string[],
  lastCardIds: readonly string[]
): Promise<CompareCoursesResult> {
  const shown = new Set(lastCardIds);
  const unique = [...new Set(requestedIds)];
  const allowed = unique.filter((id) => shown.has(id));
  const rejectedIds = unique.filter((id) => !shown.has(id));

  if (rejectedIds.length > 0 && allowed.length < 2) {
    return rejectCompare('ids_not_in_previous_cards', rejectedIds);
  }
  const selectedIds = allowed.slice(0, ADVISOR_COMPARE_MAX_COURSES);
  if (selectedIds.length < 2) {
    return rejectCompare('not_enough_courses', rejectedIds);
  }

  const fetched = await fetchPublicCourseData(selectedIds);
  const byId = new Map(fetched.map((course) => [course.course_id, course]));
  const courses = selectedIds.flatMap((id) => {
    const course = byId.get(id);
    return course ? [course] : [];
  });
  if (courses.length < 2) {
    return rejectCompare('not_enough_courses', rejectedIds);
  }

  const cheapest = courses.reduce((best, course) => (course.price < best.price ? course : best));
  const rated = courses.filter((course) => course.rating !== null);
  const topRated = rated.length > 0 ? rated.reduce((best, course) => ((course.rating ?? 0) > (best.rating ?? 0) ? course : best)) : null;

  return {
    status: 'ok',
    courses,
    rejected_ids: rejectedIds,
    cheapest_course_id: courses.some((course) => course.price !== cheapest.price) ? cheapest.course_id : null,
    highest_rated_course_id:
      topRated && rated.some((course) => course.rating !== topRated.rating) ? topRated.course_id : null
  };
}

// ---------------------------------------------------------------------------
// 4. Tình trạng của học viên (chỉ cho chính họ)
// ---------------------------------------------------------------------------

export interface StudentSnapshot {
  wallet_balance: number;
  unpaid_bookings: Array<{ booking_id: string; course_id: string; course_title: string; total_amount: number }>;
  owned_course_ids: string[];
}

/**
 * Số dư ví, đơn chưa thanh toán và các khóa đã đăng ký của CHÍNH học viên đang đăng nhập.
 * Chỉ role = student; mọi truy vấn đều gắn với userId của người gọi, không nhận id người khác.
 */
export async function getStudentSnapshot(userId: string, role: AdvisorUserRole): Promise<StudentSnapshot | null> {
  if (role !== 'student' || !userId) {
    return null;
  }

  const [wallet, profile] = await Promise.all([
    prisma.wallet.findUnique({ where: { user_id: userId }, select: { balance: true } }),
    prisma.studentProfile.findUnique({ where: { user_id: userId }, select: { student_id: true } })
  ]);

  const bookings = profile
    ? await prisma.booking.findMany({
        where: { student_id: profile.student_id, status: { not: 'cancelled' } },
        select: {
          booking_id: true,
          course_id: true,
          payment_status: true,
          total_amount: true,
          course: { select: { title: true } }
        }
      })
    : [];

  return {
    wallet_balance: Number(wallet?.balance ?? 0),
    unpaid_bookings: bookings
      .filter((booking) => booking.payment_status === 'unpaid')
      .map((booking) => ({
        booking_id: booking.booking_id,
        course_id: booking.course_id,
        course_title: booking.course.title,
        total_amount: Number(booking.total_amount)
      })),
    owned_course_ids: bookings.filter((booking) => booking.payment_status === 'paid').map((booking) => booking.course_id)
  };
}

// ---------------------------------------------------------------------------
// 5. Tư vấn mua theo vai trò
// ---------------------------------------------------------------------------

export interface PurchaseAdviceCourse {
  course_id: string;
  title: string;
  price: number;
  course_type: AdvisorCourseType;
}

export type PurchaseAdviceStatus =
  | 'login_required'
  | 'not_allowed'
  | 'offline_flow'
  | 'already_enrolled'
  | 'insufficient_funds'
  | 'ready';

export interface PurchaseAdvice {
  status: PurchaseAdviceStatus;
  /** Câu giải thích bằng số liệu thật, để Gemini diễn đạt lại (không tự thêm số). */
  message: string;
  /** Số tiền còn thiếu (VND), chỉ có khi insufficient_funds. */
  shortfall?: number;
  /** Trang khóa học, nơi người dùng tự bấm thanh toán. */
  course_url?: string;
  cards: AdvisorActionCard[];
}

/**
 * Lời khuyên mua một khóa học theo vai trò và tình trạng ví. KHÔNG thực hiện thanh toán:
 * nút thanh toán thật luôn nằm ở trang khóa học.
 */
export function buildPurchaseAdvice(
  role: AdvisorUserRole,
  course: PurchaseAdviceCourse,
  snapshot: StudentSnapshot | null
): PurchaseAdvice {
  const courseUrl = `/courses/${course.course_id}`;

  if (role === 'guest') {
    return {
      status: 'login_required',
      message: `Bạn cần đăng nhập (hoặc đăng ký) bằng tài khoản học viên để đăng ký khóa "${course.title}".`,
      cards: [{ kind: 'action', action: 'login', label: 'Đăng nhập để đăng ký', url: ADVISOR_LOGIN_URL }]
    };
  }

  if (role === 'tutor' || role === 'admin') {
    const who = role === 'tutor' ? 'Gia sư' : 'Quản trị viên';
    return {
      status: 'not_allowed',
      message: `Tài khoản ${who} chỉ xem và tư vấn, không mua được khóa học. Cần dùng tài khoản học viên để đăng ký.`,
      cards: []
    };
  }

  if (course.course_type === 'offline') {
    return {
      status: 'offline_flow',
      message:
        'Học Offline (gia sư dạy tại nhà) không mua trực tiếp mà gửi yêu cầu mở lớp ở trang Tìm gia sư, sau đó Admin duyệt và giao lớp.',
      cards: [{ kind: 'action', action: 'open_request_form', label: 'Gửi yêu cầu mở lớp', url: ADVISOR_REQUEST_FORM_URL }]
    };
  }

  if (snapshot?.owned_course_ids.includes(course.course_id)) {
    return {
      status: 'already_enrolled',
      message: `Bạn đã đăng ký và thanh toán khóa "${course.title}" rồi, không cần mua lại.`,
      course_url: courseUrl,
      cards: []
    };
  }

  const balance = snapshot?.wallet_balance ?? 0;
  const unpaid = snapshot?.unpaid_bookings.find((booking) => booking.course_id === course.course_id);
  const amount = unpaid?.total_amount ?? course.price;

  if (amount > 0 && balance < amount) {
    const shortfall = amount - balance;
    return {
      status: 'insufficient_funds',
      message:
        `Học phí khóa "${course.title}" là ${formatVndLabel(amount)}, số dư ví của bạn là ${formatVndBalance(balance)} ` +
        `nên còn thiếu ${formatVndLabel(shortfall)}. Hãy nạp thêm vào ví rồi thanh toán tại trang khóa học.`,
      shortfall,
      course_url: courseUrl,
      cards: [{ kind: 'action', action: 'open_wallet', label: 'Nạp tiền vào ví', url: ADVISOR_WALLET_URL }]
    };
  }

  const pendingNote = unpaid ? ' Bạn đã có đơn đăng ký đang chờ thanh toán cho khóa này.' : '';
  return {
    status: 'ready',
    message:
      amount > 0
        ? `Số dư ví ${formatVndBalance(balance)} đủ để thanh toán học phí ${formatVndLabel(amount)}.${pendingNote} Bạn vào trang khóa học để đăng ký và thanh toán.`
        : `Khóa "${course.title}" miễn phí. Bạn vào trang khóa học để đăng ký.`,
    course_url: courseUrl,
    cards: []
  };
}

// ---------------------------------------------------------------------------
// 6. Quy tắc hoàn tiền
// ---------------------------------------------------------------------------

export interface RefundAdvice {
  /** Có cơ chế hoàn tiền hay không. Khóa Online/Video: không. */
  refundable: boolean;
  applies_to: 'offline' | 'online_video' | 'unknown';
  message: string;
}

/**
 * Quy tắc hoàn tiền đúng theo code nghiệp vụ. Khóa Online/Video KHÔNG có hoàn tiền sau khi thanh toán;
 * học Offline được gửi yêu cầu hủy lớp trong 7 ngày kể từ ngày giao lớp.
 */
export function getRefundAdvice(
  courseType?: AdvisorCourseType | null,
  policy: PolicySettings = getCachedPolicySettings()
): RefundAdvice {
  const refundDays = policy.refundWindowDays ?? REFUND_WINDOW_DAYS;
  const studentPenalty = policy.studentFaultPenaltyPercent ?? STUDENT_FAULT_PENALTY_PERCENT;
  const tutorPenalty = policy.tutorFaultPenaltyPercent ?? TUTOR_FAULT_PENALTY_PERCENT;
  const placementFee = policy.commissionRatePercent ?? PLACEMENT_FEE_PERCENT;
  const studentCommission = policy.studentCommissionPercent ?? STUDENT_COMMISSION_PERCENT;
  const allowOnlineVideoRefund = Boolean(policy.allowOnlineVideoRefund);

  const onlineVideoRefundText = allowOnlineVideoRefund
    ? 'Khóa Online và Video hiện đang mở chính sách xem xét hoàn tiền theo cấu hình mới nhất của hệ thống.'
    : 'Khóa Online và Video hiện chưa có chức năng hoàn tiền sau khi đã thanh toán, nên hãy xem kỹ nội dung và lịch học trước khi đăng ký.';
  const offlineRule =
    `Với lớp Offline, học viên hoặc gia sư được gửi yêu cầu hủy lớp và hoàn tiền trong ${refundDays} ngày kể từ ngày giao lớp; ` +
    `Admin xem xét và xác định bên có lỗi. Lỗi thuộc học viên: phạt ${studentPenalty}% học phí (hoàn ${100 - studentPenalty}%), ` +
    `gia sư được hoàn 100% phí nhận lớp (${placementFee}% học phí tháng đầu). ` +
    `Lỗi thuộc gia sư: phạt ${tutorPenalty}% phí nhận lớp (hoàn ${100 - tutorPenalty}%), học viên được hoàn 100% học phí. ` +
    `Hết ${refundDays} ngày mà không có khiếu nại, học viên được hoàn ${100 - studentCommission}% học phí tháng đầu về ví; ` +
    `nền tảng thu ${studentCommission}% từ học viên và ${placementFee}% từ gia sư, từ đó học viên trả học phí trực tiếp cho gia sư.`;

  if (courseType === 'offline') {
    return { refundable: true, applies_to: 'offline', message: offlineRule };
  }
  if (courseType === 'online' || courseType === 'video') {
    return {
      refundable: allowOnlineVideoRefund,
      applies_to: 'online_video',
      message: onlineVideoRefundText
    };
  }
  return {
    refundable: allowOnlineVideoRefund,
    applies_to: 'unknown',
    message: `${offlineRule} ${onlineVideoRefundText}`
  };
}

export const advisorTools = {
  getReferencePrices,
  draftClassRequest,
  compareCourses,
  getStudentSnapshot,
  buildPurchaseAdvice,
  getRefundAdvice
};

export default advisorTools;
