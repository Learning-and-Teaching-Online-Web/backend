import { prisma } from '../config/prisma';
import { env } from '../config/env';
import { resolveEscrowExpiration } from '../controllers/classRequest.controller';
import { settleExpiredProtectionWindows } from '../services/offlineSettlement.service';

async function runProtectionSettlement() {
  try {
    const { settled } = await settleExpiredProtectionWindows();
    if (settled > 0) {
      console.log(`[escrow-expiration-job] Đã hoàn tiền đặt cọc cho ${settled} lớp Offline hết thời hạn bảo hộ.`);
    }
  } catch (err) {
    console.error('[escrow-expiration-job] protection settlement failed:', err);
  }
}

/**
 * Khoản tiền giữ chỗ đã ở trạng thái REFUNDED nghĩa là đã có luồng nghiệp vụ hoàn tiền
 * (hết hạn thanh toán, từ chối/hủy nhận lớp, hoặc yêu cầu hủy lớp RefundTicket).
 * Mô tả giao dịch hoàn tiền mỗi luồng một khác, nên không thể chỉ dò theo mô tả.
 * Coi là đã hoàn nếu tìm thấy giao dịch hoàn tiền (credit) cùng người nhận, cùng số tiền và:
 *  - mô tả chứa mã lớp (MS:<class_code> hoặc mã lớp offline), hoặc
 *  - ghi nhận cùng thời điểm với refunded_at của khoản tiền (trong 10 phút).
 */
async function findExistingRefundTx(payment: any, userId: string, refundAmt: number, classCodeTag: string) {
  const codeConditions: any[] = [{ description: { contains: classCodeTag } }];
  const offlineCode = payment.offline_class?.class_offline_code;
  if (offlineCode) {
    codeConditions.push({ description: { contains: String(offlineCode) } });
  }

  const orConditions: any[] = [{ OR: codeConditions }];
  if (payment.refunded_at) {
    const refundedAt = new Date(payment.refunded_at).getTime();
    const windowMs = 10 * 60 * 1000;
    orConditions.push({
      paid_at: { gte: new Date(refundedAt - windowMs), lte: new Date(refundedAt + windowMs) },
    });
  }

  return (prisma as any).transaction.findFirst({
    where: {
      user_id: userId,
      amount: refundAmt,
      payment_method: 'wallet',
      OR: [{ category: 'refund' }, { direction: 'credit' }, { description: { contains: 'Hoàn' } }],
      AND: [{ OR: orConditions }],
      ...(payment.paid_at ? { created_at: { gte: payment.paid_at } } : {}),
    },
  });
}

/**
 * Ghi nhận hoàn tiền bù đúng 1 lần: trong cùng transaction chỉ cập nhật khoản tiền khi nó vẫn ở đúng trạng thái
 * đã đọc (PAID, hoặc REFUNDED với cùng refunded_at), rồi mới cộng ví. Nếu luồng khác (Admin, hết hạn, từ chối
 * nhận lớp, lần quét khác) vừa xử lý khoản này thì bỏ qua, không cộng thêm.
 */
async function creditRepairRefundOnce(payment: any, userId: string, refundAmt: number, description: string) {
  await (prisma as any).$transaction(async (tx: any) => {
    const claim = await tx.offlineClassPayment.updateMany({
      where: {
        payment_id: payment.payment_id,
        status: payment.status,
        ...(payment.status === 'REFUNDED' ? { refunded_at: payment.refunded_at ?? null } : {}),
      },
      data: {
        payer_user_id: userId,
        status: 'REFUNDED',
        refunded_amount: refundAmt,
        refunded_at: new Date(),
      },
    });
    if (claim.count === 0) {
      console.warn(`[repairOrphanedEscrowRefunds] Payment ${payment.payment_id} đã được xử lý ở nơi khác, bỏ qua.`);
      return;
    }
    await tx.wallet.upsert({
      where: { user_id: userId },
      update: { balance: { increment: refundAmt }, updated_at: new Date() },
      create: { user_id: userId, balance: refundAmt, currency: 'VND' },
    });
    await tx.transaction.create({
      data: {
        user_id: userId,
        amount: refundAmt,
        payment_method: 'wallet',
        category: 'refund',
        direction: 'credit',
        description,
        status: 'success',
        paid_at: new Date(),
      },
    });
  });
}

export async function repairOrphanedEscrowRefunds() {
  try {
    // 1. Scan STUDENT_TUITION payments that are REFUNDED or (PAID on OPEN/CANCELLED/EXPIRED class)
    const suspiciousStudentPayments = await (prisma as any).offlineClassPayment.findMany({
      where: {
        type: 'STUDENT_TUITION',
        OR: [
          { status: 'REFUNDED' },
          {
            status: 'PAID',
            class_request: { status: { in: ['OPEN', 'CANCELLED', 'EXPIRED'] } }
          }
        ]
      },
      include: {
        transaction: true,
        offline_class: { select: { class_offline_code: true } },
        class_request: {
          include: { student: { select: { user_id: true } } }
        }
      }
    });

    for (const payment of suspiciousStudentPayments) {
      const refundAmt = Number(payment.refunded_amount || payment.paid_amount || payment.required_amount || 0);
      if (refundAmt <= 0) continue;

      let studentUserId = payment.payer_user_id || payment.transaction?.user_id || null;
      if (!studentUserId) {
        if (payment.class_request?.student?.user_id) {
          studentUserId = payment.class_request.student.user_id;
        } else if (payment.class_request?.email) {
          const u = await (prisma as any).user.findFirst({
            where: { email: { equals: payment.class_request.email, mode: 'insensitive' } },
            select: { user_id: true }
          });
          studentUserId = u?.user_id || null;
        }
      }

      if (!studentUserId) {
        console.warn(`[repairOrphanedEscrowRefunds] Could not resolve studentUserId for payment ${payment.payment_id}`);
        continue;
      }

      const classCodeTag = `MS:${payment.class_request?.class_code || payment.payment_id.slice(0, 8)}`;
      const existingRefundTx =
        payment.status === 'PAID'
          ? null
          : await findExistingRefundTx(payment, studentUserId, refundAmt, classCodeTag);

      if (!existingRefundTx) {
        console.log(`[repairOrphanedEscrowRefunds] Repairing missing refund of ${refundAmt} VND for student ${studentUserId} (Payment: ${payment.payment_id})`);

        await creditRepairRefundOnce(payment, studentUserId, refundAmt, `Hoàn tiền 100% học phí tháng đầu escrow MS:${payment.class_request?.class_code || payment.payment_id.slice(0, 8)} do Gia sư từ chối/hủy nhận lớp (tự động quét bù)`);
      }
    }

    // 2. Scan TUTOR_PLACEMENT_FEE payments that are REFUNDED or (PAID on OPEN/CANCELLED/EXPIRED class)
    const suspiciousTutorPayments = await (prisma as any).offlineClassPayment.findMany({
      where: {
        type: 'TUTOR_PLACEMENT_FEE',
        OR: [
          { status: 'REFUNDED' },
          {
            status: 'PAID',
            class_request: { status: { in: ['OPEN', 'CANCELLED', 'EXPIRED'] } }
          }
        ]
      },
      include: {
        transaction: true,
        offline_class: { select: { class_offline_code: true } },
        class_request: {
          include: {
            applications: {
              include: { tutor: { select: { user_id: true } } }
            }
          }
        }
      }
    });

    for (const payment of suspiciousTutorPayments) {
      const refundAmt = Number(payment.refunded_amount || payment.paid_amount || payment.required_amount || 0);
      if (refundAmt <= 0) continue;

      let tutorUserId = payment.payer_user_id || payment.transaction?.user_id || null;
      if (!tutorUserId) {
        const approvedApp = (payment.class_request?.applications || []).find((a: any) => a.tutor?.user_id);
        tutorUserId = approvedApp?.tutor?.user_id || null;
      }
      if (!tutorUserId && payment.class_request?.selected_tutor_code) {
        const tp = await (prisma as any).tutorProfile.findFirst({
          where: { tutor_code: { equals: String(payment.class_request.selected_tutor_code).trim(), mode: 'insensitive' } },
          select: { user_id: true }
        });
        tutorUserId = tp?.user_id || null;
      }

      if (!tutorUserId) {
        console.warn(`[repairOrphanedEscrowRefunds] Could not resolve tutorUserId for payment ${payment.payment_id}`);
        continue;
      }

      const tutorClassCodeTag = `MS:${payment.class_request?.class_code || payment.payment_id.slice(0, 8)}`;
      const existingRefundTx =
        payment.status === 'PAID'
          ? null
          : await findExistingRefundTx(payment, tutorUserId, refundAmt, tutorClassCodeTag);

      if (!existingRefundTx) {
        console.log(`[repairOrphanedEscrowRefunds] Repairing missing refund of ${refundAmt} VND for tutor ${tutorUserId} (Payment: ${payment.payment_id})`);

        await creditRepairRefundOnce(payment, tutorUserId, refundAmt, `Hoàn tiền 100% phí nhận lớp escrow MS:${payment.class_request?.class_code || payment.payment_id.slice(0, 8)} do Học viên từ chối/hủy nhận lớp (tự động quét bù)`);
      }
    }
  } catch (err) {
    console.error('[repairOrphanedEscrowRefunds] Error repairing orphaned refunds:', err);
  }
}

export function startEscrowExpirationJob() {
  const intervalMs = env.escrowExpirationCheckIntervalMinutes * 60 * 1000;
  
  // Run an immediate scan & repair on startup
  repairOrphanedEscrowRefunds().catch((err) =>
    console.error('[escrow-expiration-job] initial repair scan failed:', err)
  );
  void runProtectionSettlement();

  setInterval(async () => {
    try {
      const overdue = await (prisma as any).classRequest.findMany({
        where: { status: 'WAITING_PAYMENT', payment_deadline: { lt: new Date() } },
        select: { request_id: true },
      });
      for (const { request_id } of overdue) {
        await resolveEscrowExpiration(request_id).catch((err) =>
          console.error(`[escrow-expiration-job] failed for ${request_id}:`, err)
        );
      }
      await repairOrphanedEscrowRefunds();
      await runProtectionSettlement();
    } catch (err) {
      console.error('[escrow-expiration-job] scan failed:', err);
    }
  }, intervalMs);
  console.log(`[escrow-expiration-job] started, checking every ${env.escrowExpirationCheckIntervalMinutes}min`);
}

