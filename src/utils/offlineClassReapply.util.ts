export type ClassApplicationStatusValue =
  | 'PENDING'
  | 'APPROVED'
  | 'APPROVED_WAITING_FEE'
  | 'REJECTED'
  | 'EXPIRED'
  | 'CANCELLED';

export type EscrowPaymentStatusValue =
  | 'PENDING'
  | 'PAID'
  | 'REFUNDED'
  | 'PARTIALLY_REFUNDED'
  | 'EXPIRED';

export type EscrowPaymentTypeValue = 'STUDENT_TUITION' | 'TUTOR_PLACEMENT_FEE';

export interface TutorApplicationSnapshot {
  application_id: string;
  status: ClassApplicationStatusValue | string;
  created_at?: Date | string | null;
  updated_at?: Date | string | null;
}

export interface EscrowPaymentSnapshot {
  payment_id: string;
  payer_user_id?: string | null;
  type: EscrowPaymentTypeValue | string;
  status: EscrowPaymentStatusValue | string;
  required_amount?: number | string | { toString(): string } | null;
  created_at?: Date | string | null;
}

export type ReapplyDecision<T extends TutorApplicationSnapshot> =
  | { action: 'block_active'; application: T }
  | { action: 'reactivate'; application: T }
  | { action: 'create_new'; application: null };

export interface EscrowPaymentEligibilityInput {
  classStatus: string;
  paymentDeadline?: Date | string | null;
  nowMs?: number;
}

export type EscrowPaymentEligibilityResult =
  | { ok: true }
  | { ok: false; reason: 'invalid_status' | 'deadline_expired'; message: string };

const ACTIVE_APPLICATION_STATUS_SET: ReadonlySet<string> = new Set<ClassApplicationStatusValue>([
  'PENDING',
  'APPROVED',
  'APPROVED_WAITING_FEE',
]);

const REAPPLICABLE_APPLICATION_STATUS_SET: ReadonlySet<string> =
  new Set<ClassApplicationStatusValue>(['EXPIRED', 'CANCELLED', 'REJECTED']);

const PAYMENT_STATUS_PRIORITY: Readonly<Record<string, number>> = {
  PAID: 4,
  PENDING: 3,
  REFUNDED: 2,
  PARTIALLY_REFUNDED: 2,
  EXPIRED: 1,
};

function toTimestampMs(val?: Date | string | null): number {
  if (!val) return 0;
  const ms = val instanceof Date ? val.getTime() : new Date(val).getTime();
  return Number.isFinite(ms) ? ms : 0;
}

export function isActiveClassApplicationStatus(status?: string | null): boolean {
  if (!status) return false;
  return ACTIVE_APPLICATION_STATUS_SET.has(status);
}

export function isReapplicableClassApplicationStatus(status?: string | null): boolean {
  if (!status) return false;
  return REAPPLICABLE_APPLICATION_STATUS_SET.has(status);
}

/**
 * Chọn đơn ứng tuyển có hiệu lực cao nhất của một gia sư trên cùng một ClassRequest:
 * Ưu tiên đơn đang hoạt động (APPROVED / APPROVED_WAITING_FEE / PENDING) trước các đơn cũ (EXPIRED / CANCELLED / REJECTED),
 * sau đó lấy đơn có updated_at / created_at mới nhất.
 */
export function pickLatestTutorApplication<T extends TutorApplicationSnapshot>(
  applications: readonly T[] | null | undefined,
): T | null {
  if (!applications || applications.length === 0) return null;

  const sorted = [...applications].sort((a, b) => {
    const aActive = isActiveClassApplicationStatus(a.status) ? 1 : 0;
    const bActive = isActiveClassApplicationStatus(b.status) ? 1 : 0;
    if (aActive !== bActive) return bActive - aActive;

    const aTime = Math.max(toTimestampMs(a.updated_at), toTimestampMs(a.created_at));
    const bTime = Math.max(toTimestampMs(b.updated_at), toTimestampMs(b.created_at));
    return bTime - aTime;
  });

  return sorted[0] ?? null;
}

/**
 * Phân loại hành động khi gia sư gửi yêu cầu ứng tuyển vào một lớp đang OPEN:
 * - block_active: Đã có đơn PENDING/APPROVED đang hiệu lực -> chặn tạo trùng.
 * - reactivate: Có đơn cũ EXPIRED/CANCELLED/REJECTED -> tái kích hoạt về PENDING.
 * - create_new: Chưa từng có đơn -> tạo đơn mới.
 */
export function classifyExistingTutorApplication<T extends TutorApplicationSnapshot>(
  applications: readonly T[] | null | undefined,
): ReapplyDecision<T> {
  if (!applications || applications.length === 0) {
    return { action: 'create_new', application: null };
  }

  const activeCandidate = pickLatestTutorApplication(
    applications.filter((app) => isActiveClassApplicationStatus(app.status)),
  );
  if (activeCandidate) {
    return { action: 'block_active', application: activeCandidate };
  }

  const reapplicableCandidate = pickLatestTutorApplication(
    applications.filter((app) => isReapplicableClassApplicationStatus(app.status)),
  );
  if (reapplicableCandidate) {
    return { action: 'reactivate', application: reapplicableCandidate };
  }

  return { action: 'create_new', application: null };
}

/**
 * Chọn bản ghi phí nhận lớp (TUTOR_PLACEMENT_FEE) đúng lượt hiện tại của gia sư:
 * Ưu tiên PAID > PENDING > REFUNDED/PARTIALLY_REFUNDED > EXPIRED, và trong cùng mức ưu tiên chọn bản ghi mới nhất.
 * Nhờ đó khi lớp được giao lại ở lượt 2, dòng PENDING mới không bị dòng EXPIRED của lượt 1 che khuất.
 */
export function pickEffectiveTutorEscrowPayment<T extends EscrowPaymentSnapshot>(
  payments: readonly T[] | null | undefined,
  tutorUserId: string,
  allowUnownedFallback: boolean,
): T | null {
  if (!payments || payments.length === 0) return null;

  const tutorFeePayments = payments.filter((p) => p.type === 'TUTOR_PLACEMENT_FEE');
  if (tutorFeePayments.length === 0) return null;

  const ownedPayments = tutorFeePayments.filter((p) => p.payer_user_id === tutorUserId);
  const candidates =
    ownedPayments.length > 0
      ? ownedPayments
      : allowUnownedFallback
        ? tutorFeePayments
        : [];

  if (candidates.length === 0) return null;

  const sorted = [...candidates].sort((a, b) => {
    const aPriority = PAYMENT_STATUS_PRIORITY[a.status] ?? 0;
    const bPriority = PAYMENT_STATUS_PRIORITY[b.status] ?? 0;
    if (aPriority !== bPriority) return bPriority - aPriority;

    return toTimestampMs(b.created_at) - toTimestampMs(a.created_at);
  });

  return sorted[0] ?? null;
}

/**
 * Kiểm tra lớp còn hợp lệ để nộp tiền giữ chỗ (Escrow) hay không:
 * - Lớp bắt buộc phải đang ở trạng thái WAITING_PAYMENT.
 * - Nếu có payment_deadline và đã quá giờ hiện tại -> chặn thanh toán ngay (tránh trừ tiền trên lớp đã hết hạn).
 */
export function validateEscrowPaymentEligibility(
  input: EscrowPaymentEligibilityInput,
): EscrowPaymentEligibilityResult {
  if (input.classStatus !== 'WAITING_PAYMENT') {
    if (input.classStatus === 'EXPIRED') {
      return {
        ok: false,
        reason: 'invalid_status',
        message: 'Lớp học đã hết thời hạn nộp phí giữ chỗ (EXPIRED), không thể thực hiện thanh toán.',
      };
    }
    if (input.classStatus === 'CANCELLED') {
      return {
        ok: false,
        reason: 'invalid_status',
        message: 'Lớp học đã bị hủy (CANCELLED), không thể thực hiện thanh toán.',
      };
    }
    return {
      ok: false,
      reason: 'invalid_status',
      message: `Lớp học hiện ở trạng thái ${input.classStatus}, không còn trong giai đoạn chờ nộp phí giữ chỗ.`,
    };
  }

  if (input.paymentDeadline) {
    const deadlineMs = toTimestampMs(input.paymentDeadline);
    const currentMs = input.nowMs ?? Date.now();
    if (deadlineMs > 0 && deadlineMs <= currentMs) {
      return {
        ok: false,
        reason: 'deadline_expired',
        message: 'Đã hết thời hạn nộp phí giữ chỗ (Escrow), phiên thanh toán đã tự động đóng.',
      };
    }
  }

  return { ok: true };
}


