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

let isRepairOrphanedEscrowRunning = false;

export async function repairOrphanedEscrowRefunds() {
  if (isRepairOrphanedEscrowRunning) return;
  isRepairOrphanedEscrowRunning = true;
  try {
    // CHỈ quét các khoản escrow thuộc ClassRequest chưa kích hoạt (class_id = null, class_request_id != null).
    // TUYỆT ĐỐI KHÔNG quét các khoản đã thuộc OfflineClass (class_id != null) vì chúng được xử lý hoàn tiền
    // qua refundTicketController.adminProcessTicket hoặc offlineSettlement.service — nếu quét sẽ gây hoàn tiền 2 lần!

    // 1. Scan STUDENT_TUITION payments of ClassRequest (class_id = null) that are REFUNDED or (PAID on OPEN/CANCELLED/EXPIRED class)
    const suspiciousStudentPayments = await (prisma as any).offlineClassPayment.findMany({
      where: {
        type: 'STUDENT_TUITION',
        class_id: null,
        class_request_id: { not: null },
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
        class_request: {
          include: { student: { select: { user_id: true } } }
        }
      }
    });

    for (const payment of suspiciousStudentPayments) {
      // Phòng thủ kép: bỏ qua nếu bản ghi đã gắn với OfflineClass
      if (payment.class_id) continue;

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
          : await (prisma as any).transaction.findFirst({
              where: {
                user_id: studentUserId,
                amount: refundAmt,
                payment_method: 'wallet',
                AND: [
                  { description: { contains: 'Hoàn tiền 100% học phí' } },
                  { description: { contains: classCodeTag } },
                ],
                ...(payment.paid_at ? { paid_at: { gte: payment.paid_at } } : {}),
              },
            });

      if (!existingRefundTx) {
        console.log(`[repairOrphanedEscrowRefunds] Repairing missing refund of ${refundAmt} VND for student ${studentUserId} (Payment: ${payment.payment_id})`);

        await (prisma as any).$transaction(async (tx: any) => {
          // Khóa điều kiện nguyên tử để tránh job chạy chồng lấn hoặc vừa kích hoạt lớp
          const expectedStatus = payment.status === 'PAID' ? 'PAID' : 'REFUNDED';
          const claimed = await tx.offlineClassPayment.updateMany({
            where: {
              payment_id: payment.payment_id,
              class_id: null,
              status: expectedStatus,
            },
            data: {
              payer_user_id: studentUserId,
              status: 'REFUNDED',
              refunded_amount: refundAmt,
              refunded_at: new Date()
            }
          });
          if (claimed.count !== 1) return;

          if (payment.status === 'REFUNDED' && typeof tx.transaction?.findFirst === 'function') {
            const txAlreadyExists = await tx.transaction.findFirst({
              where: {
                user_id: studentUserId,
                amount: refundAmt,
                payment_method: 'wallet',
                AND: [
                  { description: { contains: 'Hoàn tiền 100% học phí' } },
                  { description: { contains: classCodeTag } },
                ],
                ...(payment.paid_at ? { paid_at: { gte: payment.paid_at } } : {}),
              },
            });
            if (txAlreadyExists) return;
          }

          await tx.wallet.upsert({
            where: { user_id: studentUserId },
            update: { balance: { increment: refundAmt }, updated_at: new Date() },
            create: { user_id: studentUserId, balance: refundAmt, currency: 'VND' }
          });

          await tx.transaction.create({
            data: {
              user_id: studentUserId,
              amount: refundAmt,
              payment_method: 'wallet',
              category: 'refund',
              direction: 'credit',
              description: `Hoàn tiền 100% học phí tháng đầu escrow ${classCodeTag} do Gia sư trễ hạn hoặc hủy nhận lớp`,
              status: 'success',
              paid_at: new Date()
            }
          });
        });
      }
    }

    // 2. Scan TUTOR_PLACEMENT_FEE payments of ClassRequest (class_id = null) that are REFUNDED or (PAID on OPEN/CANCELLED/EXPIRED class)
    const suspiciousTutorPayments = await (prisma as any).offlineClassPayment.findMany({
      where: {
        type: 'TUTOR_PLACEMENT_FEE',
        class_id: null,
        class_request_id: { not: null },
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
      // Phòng thủ kép: bỏ qua nếu bản ghi đã gắn với OfflineClass
      if (payment.class_id) continue;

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
          : await (prisma as any).transaction.findFirst({
              where: {
                user_id: tutorUserId,
                amount: refundAmt,
                payment_method: 'wallet',
                AND: [
                  { description: { contains: 'Hoàn tiền 100% phí nhận lớp' } },
                  { description: { contains: tutorClassCodeTag } },
                ],
                ...(payment.paid_at ? { paid_at: { gte: payment.paid_at } } : {}),
              },
            });

      if (!existingRefundTx) {
        console.log(`[repairOrphanedEscrowRefunds] Repairing missing refund of ${refundAmt} VND for tutor ${tutorUserId} (Payment: ${payment.payment_id})`);

        await (prisma as any).$transaction(async (tx: any) => {
          const expectedStatus = payment.status === 'PAID' ? 'PAID' : 'REFUNDED';
          const claimed = await tx.offlineClassPayment.updateMany({
            where: {
              payment_id: payment.payment_id,
              class_id: null,
              status: expectedStatus,
            },
            data: {
              payer_user_id: tutorUserId,
              status: 'REFUNDED',
              refunded_amount: refundAmt,
              refunded_at: new Date()
            }
          });
          if (claimed.count !== 1) return;

          if (payment.status === 'REFUNDED' && typeof tx.transaction?.findFirst === 'function') {
            const txAlreadyExists = await tx.transaction.findFirst({
              where: {
                user_id: tutorUserId,
                amount: refundAmt,
                payment_method: 'wallet',
                AND: [
                  { description: { contains: 'Hoàn tiền 100% phí nhận lớp' } },
                  { description: { contains: tutorClassCodeTag } },
                ],
                ...(payment.paid_at ? { paid_at: { gte: payment.paid_at } } : {}),
              },
            });
            if (txAlreadyExists) return;
          }

          await tx.wallet.upsert({
            where: { user_id: tutorUserId },
            update: { balance: { increment: refundAmt }, updated_at: new Date() },
            create: { user_id: tutorUserId, balance: refundAmt, currency: 'VND' }
          });

          await tx.transaction.create({
            data: {
              user_id: tutorUserId,
              amount: refundAmt,
              payment_method: 'wallet',
              category: 'refund',
              direction: 'credit',
              description: `Hoàn tiền 100% phí nhận lớp escrow ${tutorClassCodeTag} do Học viên trễ hạn hoặc hủy lớp`,
              status: 'success',
              paid_at: new Date()
            }
          });
        });
      }
    }
  } catch (err) {
    console.error('[repairOrphanedEscrowRefunds] Error repairing orphaned refunds:', err);
  } finally {
    isRepairOrphanedEscrowRunning = false;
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

