import { prisma } from '../config/prisma';
import { env } from '../config/env';

export interface SettlementSummary {
  settled: boolean;
  classId: string;
  tutorUserId?: string;
  disbursedAmount?: number;
  reason?: string;
}

/**
 * BUG-006: Tất toán một lớp Offline sau khi hết 7 ngày bảo hộ mà không có khiếu nại đang mở.
 *
 * Chính sách đồng nhất với hệ thống:
 * - Học viên đã nộp 100% học phí tháng đầu (`STUDENT_TUITION`, trạng thái `PAID`).
 * - Gia sư đã nộp phí nhận lớp (`TUTOR_PLACEMENT_FEE`, mặc định 35% lương tháng đầu) giữ lại cho nền tảng.
 * - Khi hết `refund_deadline` và không có `RefundTicket` đang `PENDING`/`APPROVED`:
 *   1. Đổi trạng thái `OfflineClass` từ `ACTIVE` ➜ `COMPLETED` (atomic conditional update).
 *   2. Giải ngân 100% học phí tháng đầu vào ví Gia sư + ghi nhận `Transaction`.
 */
export async function settleSingleOfflineClass(
  classId: string,
  now: Date = new Date()
): Promise<SettlementSummary> {
  const offlineClass = await (prisma as any).offlineClass.findUnique({
    where: { class_id: classId },
    include: {
      tutor: { select: { user_id: true } },
      payments: true,
      refund_tickets: {
        where: { status: { in: ['PENDING', 'APPROVED'] } },
        select: { ticket_id: true, status: true },
      },
    },
  });

  if (!offlineClass) {
    return { settled: false, classId, reason: 'not_found' };
  }

  if (offlineClass.status !== 'ACTIVE') {
    return { settled: false, classId, reason: `status_${offlineClass.status}` };
  }

  if (!offlineClass.refund_deadline || new Date(offlineClass.refund_deadline).getTime() > now.getTime()) {
    return { settled: false, classId, reason: 'within_protection_window' };
  }

  if (Array.isArray(offlineClass.refund_tickets) && offlineClass.refund_tickets.length > 0) {
    return { settled: false, classId, reason: 'open_refund_ticket' };
  }

  const tutorUserId: string | null = offlineClass.tutor?.user_id || null;
  if (!tutorUserId) {
    return { settled: false, classId, reason: 'missing_tutor_user' };
  }

  const studentPayment = (offlineClass.payments || []).find(
    (p: any) => p.type === 'STUDENT_TUITION' && p.status === 'PAID'
  );
  const disbursedAmount = Number(
    studentPayment?.paid_amount || studentPayment?.required_amount || offlineClass.class_salary || 0
  );

  if (disbursedAmount <= 0) {
    return { settled: false, classId, reason: 'zero_amount' };
  }

  const settled = await (prisma as any).$transaction(async (tx: any) => {
    // Khóa nguyên tử: chỉ chuyển ACTIVE -> COMPLETED đúng 1 lần
    const claimed = await tx.offlineClass.updateMany({
      where: {
        class_id: classId,
        status: 'ACTIVE',
      },
      data: {
        status: 'COMPLETED',
        admin_note: `Tự động tất toán học phí tháng đầu sau 7 ngày bảo hộ (${now.toISOString()}).`,
      },
    });

    if (!claimed || claimed.count !== 1) {
      return false;
    }

    // Giải ngân học phí tháng đầu vào ví Gia sư (phí nhận lớp 35% thuộc nền tảng)
    await tx.wallet.upsert({
      where: { user_id: tutorUserId },
      create: { user_id: tutorUserId, balance: disbursedAmount, currency: 'VND' },
      update: { balance: { increment: disbursedAmount }, updated_at: now },
    });

    await tx.transaction.create({
      data: {
        user_id: tutorUserId,
        amount: disbursedAmount,
        payment_method: 'wallet',
        description: `Tất toán học phí tháng đầu lớp Offline MS:${offlineClass.class_offline_code || classId.slice(0, 8)} sau 7 ngày bảo hộ`,
        status: 'success',
        paid_at: now,
      },
    });

    return true;
  });

  if (!settled) {
    return { settled: false, classId, reason: 'already_settled' };
  }

  return {
    settled: true,
    classId,
    tutorUserId,
    disbursedAmount,
  };
}

/** Quét và tất toán toàn bộ các lớp Offline đã hết hạn 7 ngày bảo hộ và không có khiếu nại đang mở. */
export async function settleExpiredProtectedClasses(now: Date = new Date()): Promise<SettlementSummary[]> {
  const candidates = await (prisma as any).offlineClass.findMany({
    where: {
      status: 'ACTIVE',
      refund_deadline: { lt: now },
      refund_tickets: {
        none: { status: { in: ['PENDING', 'APPROVED'] } },
      },
    },
    select: { class_id: true },
  });

  const results: SettlementSummary[] = [];
  for (const row of candidates) {
    try {
      const res = await settleSingleOfflineClass(row.class_id, now);
      results.push(res);
    } catch (err) {
      console.error(`[offline-settlement-job] failed for class ${row.class_id}:`, err);
    }
  }
  return results;
}

export function startOfflineSettlementJob() {
  const intervalMs = env.escrowExpirationCheckIntervalMinutes * 60 * 1000;

  // Chạy 1 lượt ngay khi khởi động server
  settleExpiredProtectedClasses().catch((err) =>
    console.error('[offline-settlement-job] initial scan failed:', err)
  );

  setInterval(async () => {
    try {
      await settleExpiredProtectedClasses();
    } catch (err) {
      console.error('[offline-settlement-job] periodic scan failed:', err);
    }
  }, intervalMs);

  console.log(
    `[offline-settlement-job] started, checking every ${env.escrowExpirationCheckIntervalMinutes}min`
  );
}
