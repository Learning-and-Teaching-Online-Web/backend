import { prisma } from '../config/prisma';
import { getPolicySettings } from './systemConfig.service';
import { isPaidBooking, resolveBookingPlatformFee } from '../utils/adminStats.util';

type PrismaLike = any;

export interface RecordCourseCommissionInput {
  bookingId: string;
  sourceUserId?: string | null;
  courseTitle?: string | null;
  grossAmount: number;
  commissionAmount: number;
  commissionRate?: number;
  occurredAt?: Date;
  status?: 'RECORDED' | 'REVERSED';
  reversedAt?: Date | null;
  reversedReason?: string | null;
}

export interface RecordOfflinePlacementFeeInput {
  offlinePaymentId: string;
  offlineClassId?: string | null;
  sourceUserId?: string | null;
  classCode?: string | null;
  grossAmount: number;
  commissionRate: number;
  commissionAmount: number;
  occurredAt?: Date;
  status?: 'RECORDED' | 'REVERSED';
  reversedAt?: Date | null;
  reversedReason?: string | null;
}

export interface RecordRefundPenaltyInput {
  refundTicketId: string;
  offlineClassId?: string | null;
  offlinePaymentId?: string | null;
  sourceUserId?: string | null;
  classCode?: string | null;
  faultType: 'STUDENT_FAULT' | 'TUTOR_FAULT';
  grossAmount: number;
  penaltyRate: number;
  penaltyAmount: number;
  adminNote?: string | null;
  occurredAt?: Date;
}

function calcRate(grossAmount: number, commissionAmount: number, explicitRate?: number): number {
  if (typeof explicitRate === 'number' && Number.isFinite(explicitRate) && explicitRate >= 0) {
    return Math.round(explicitRate * 100) / 100;
  }
  if (grossAmount <= 0) return 0;
  return Math.round((commissionAmount / grossAmount) * 10000) / 100;
}

function formatClassRef(classCode?: string | null, fallbackId?: string | null): string {
  const clean = String(classCode || '').replace(/^MS:\s*/i, '').trim();
  if (clean) return `MS: ${clean}`;
  if (fallbackId) return `Lớp #${fallbackId.slice(0, 8)}`;
  return 'Lớp Offline';
}

export const platformCommissionService = {
  async recordCourseCommission(tx: PrismaLike, input: RecordCourseCommissionInput) {
    if (!tx?.platformCommissionLog || !input.bookingId || input.commissionAmount <= 0) return null;
    const rate = calcRate(input.grossAmount, input.commissionAmount, input.commissionRate);
    const title = (input.courseTitle || 'Khóa học').trim();
    const status = input.status || 'RECORDED';

    return await tx.platformCommissionLog.upsert({
      where: {
        source_type_booking_id: {
          source_type: 'COURSE_COMMISSION',
          booking_id: input.bookingId,
        },
      },
      create: {
        source_type: 'COURSE_COMMISSION',
        status,
        booking_id: input.bookingId,
        source_user_id: input.sourceUserId || null,
        reference_code: title,
        gross_amount: input.grossAmount,
        commission_rate: rate,
        commission_amount: input.commissionAmount,
        description: `Hoa hồng khóa học (${rate}%): ${title}`,
        occurred_at: input.occurredAt || new Date(),
        reversed_at: status === 'REVERSED' ? (input.reversedAt || new Date()) : null,
        reversed_reason: status === 'REVERSED' ? (input.reversedReason || 'Đơn khóa học đã được hoàn tiền') : null,
      },
      update: {
        status,
        gross_amount: input.grossAmount,
        commission_rate: rate,
        commission_amount: input.commissionAmount,
        reference_code: title,
        description: `Hoa hồng khóa học (${rate}%): ${title}`,
        ...(status === 'REVERSED'
          ? {
              reversed_at: input.reversedAt || new Date(),
              reversed_reason: input.reversedReason || 'Đơn khóa học đã được hoàn tiền',
            }
          : {}),
      },
    });
  },

  async reverseCourseCommission(tx: PrismaLike, bookingId: string, reason?: string | null) {
    if (!tx?.platformCommissionLog || !bookingId) return null;
    return await tx.platformCommissionLog.updateMany({
      where: {
        source_type: 'COURSE_COMMISSION',
        booking_id: bookingId,
        status: 'RECORDED',
      },
      data: {
        status: 'REVERSED',
        reversed_at: new Date(),
        reversed_reason: reason?.trim() || 'Hoàn tiền khóa học cho học viên',
      },
    });
  },

  async recordOfflinePlacementFee(tx: PrismaLike, input: RecordOfflinePlacementFeeInput) {
    if (!tx?.platformCommissionLog || !input.offlinePaymentId || input.commissionAmount <= 0) return null;
    const rate = calcRate(input.grossAmount, input.commissionAmount, input.commissionRate);
    const ref = formatClassRef(input.classCode, input.offlineClassId);
    const status = input.status || 'RECORDED';

    return await tx.platformCommissionLog.upsert({
      where: {
        source_type_offline_payment_id: {
          source_type: 'OFFLINE_PLACEMENT_FEE',
          offline_payment_id: input.offlinePaymentId,
        },
      },
      create: {
        source_type: 'OFFLINE_PLACEMENT_FEE',
        status,
        offline_class_id: input.offlineClassId || null,
        offline_payment_id: input.offlinePaymentId,
        source_user_id: input.sourceUserId || null,
        reference_code: ref,
        gross_amount: input.grossAmount,
        commission_rate: rate,
        commission_amount: input.commissionAmount,
        description: `Phí nhận lớp Offline (${rate}%) — ${ref}`,
        occurred_at: input.occurredAt || new Date(),
        reversed_at: status === 'REVERSED' ? (input.reversedAt || new Date()) : null,
        reversed_reason: status === 'REVERSED' ? (input.reversedReason || 'Lớp Offline bị hủy trong thời hạn bảo hộ') : null,
      },
      update: {
        status,
        offline_class_id: input.offlineClassId || null,
        gross_amount: input.grossAmount,
        commission_rate: rate,
        commission_amount: input.commissionAmount,
        reference_code: ref,
        description: `Phí nhận lớp Offline (${rate}%) — ${ref}`,
        ...(status === 'REVERSED'
          ? {
              reversed_at: input.reversedAt || new Date(),
              reversed_reason: input.reversedReason || 'Lớp Offline bị hủy trong thời hạn bảo hộ',
            }
          : {}),
      },
    });
  },

  async reverseOfflinePlacementFee(
    tx: PrismaLike,
    target: { offlinePaymentId?: string | null; offlineClassId?: string | null },
    reason?: string | null
  ) {
    if (!tx?.platformCommissionLog) return null;
    const where: any = {
      source_type: 'OFFLINE_PLACEMENT_FEE',
      status: 'RECORDED',
    };
    if (target.offlinePaymentId) {
      where.offline_payment_id = target.offlinePaymentId;
    } else if (target.offlineClassId) {
      where.offline_class_id = target.offlineClassId;
    } else {
      return null;
    }

    return await tx.platformCommissionLog.updateMany({
      where,
      data: {
        status: 'REVERSED',
        reversed_at: new Date(),
        reversed_reason: reason?.trim() || 'Hoàn trả phí nhận lớp do hủy lớp trong hạn bảo hộ',
      },
    });
  },

  async recordRefundPenalty(tx: PrismaLike, input: RecordRefundPenaltyInput) {
    if (!tx?.platformCommissionLog || !input.refundTicketId || input.penaltyAmount <= 0) return null;
    const rate = calcRate(input.grossAmount, input.penaltyAmount, input.penaltyRate);
    const ref = formatClassRef(input.classCode, input.offlineClassId);
    const faultLabel = input.faultType === 'TUTOR_FAULT' ? 'Lỗi từ phía Gia sư' : 'Lỗi từ phía Học viên';
    const baseDesc = `Tiền phạt giữ lại hủy lớp Offline (${rate}% — ${faultLabel}) — ${ref}`;
    const fullDesc = input.adminNote?.trim() ? `${baseDesc}. Ghi chú Admin: ${input.adminNote.trim()}` : baseDesc;

    return await tx.platformCommissionLog.upsert({
      where: {
        source_type_refund_ticket_id: {
          source_type: 'REFUND_PENALTY',
          refund_ticket_id: input.refundTicketId,
        },
      },
      create: {
        source_type: 'REFUND_PENALTY',
        status: 'RECORDED',
        offline_class_id: input.offlineClassId || null,
        offline_payment_id: input.offlinePaymentId || null,
        refund_ticket_id: input.refundTicketId,
        source_user_id: input.sourceUserId || null,
        reference_code: ref,
        gross_amount: input.grossAmount,
        commission_rate: rate,
        commission_amount: input.penaltyAmount,
        description: fullDesc,
        occurred_at: input.occurredAt || new Date(),
      },
      update: {
        offline_class_id: input.offlineClassId || null,
        offline_payment_id: input.offlinePaymentId || null,
        source_user_id: input.sourceUserId || null,
        reference_code: ref,
        gross_amount: input.grossAmount,
        commission_rate: rate,
        commission_amount: input.penaltyAmount,
        description: fullDesc,
      },
    });
  },

  async backfillAll() {
    const policy = await getPolicySettings();
    let courseCount = 0;
    let offlineFeeCount = 0;
    let penaltyCount = 0;

    // 1. Backfill Bookings (paid / completed / confirmed / refunded)
    const bookings = await prisma.booking.findMany({
      where: {
        OR: [
          { payment_status: 'paid' },
          { status: { in: ['confirmed', 'completed', 'refunded'] } },
        ],
      },
      include: {
        course: { select: { title: true } },
        student: { select: { user_id: true } },
      },
    });

    for (const b of bookings) {
      const totalAmount = Number(b.total_amount || 0);
      if (totalAmount <= 0) continue;

      const isPaid = isPaidBooking({ status: b.status, payment_status: b.payment_status });
      const isRefunded = b.status === 'refunded' || b.payment_status === 'refunded';
      if (!isPaid && !isRefunded) continue;

      const fee = resolveBookingPlatformFee(
        { total_amount: totalAmount, platform_fee: Number(b.platform_fee || 0) },
        policy.platformFeePercent
      );
      if (fee <= 0) continue;

      await this.recordCourseCommission(prisma, {
        bookingId: b.booking_id,
        sourceUserId: b.student?.user_id || null,
        courseTitle: b.course?.title || 'Khóa học',
        grossAmount: totalAmount,
        commissionAmount: fee,
        occurredAt: b.created_at,
        status: isRefunded ? 'REVERSED' : 'RECORDED',
        reversedAt: isRefunded ? (b.cancelled_at || b.updated_at) : null,
        reversedReason: isRefunded ? (b.cancelled_reason || 'Hoàn tiền khóa học') : null,
      });
      courseCount += 1;
    }

    // 2. Backfill OfflineClassPayment (TUTOR_PLACEMENT_FEE for activated / refunded classes)
    const offlinePayments = await (prisma as any).offlineClassPayment.findMany({
      where: {
        type: 'TUTOR_PLACEMENT_FEE',
        status: { in: ['PAID', 'REFUNDED', 'PARTIALLY_REFUNDED'] },
        class_id: { not: null },
      },
      include: {
        offline_class: {
          select: {
            class_id: true,
            class_offline_code: true,
            class_salary: true,
            commission_rate: true,
            status: true,
            assigned_at: true,
          },
        },
      },
    });

    for (const p of offlinePayments) {
      const paidAmt = Number(p.paid_amount ?? p.required_amount ?? 0);
      if (paidAmt <= 0) continue;
      const cls = p.offline_class;
      const grossSalary = Number(cls?.class_salary || 0) || paidAmt;
      const rate = cls?.commission_rate !== null && cls?.commission_rate !== undefined
        ? Number(cls.commission_rate)
        : policy.commissionRatePercent;
      const isReversed = p.status === 'REFUNDED' || p.status === 'PARTIALLY_REFUNDED';

      await this.recordOfflinePlacementFee(prisma, {
        offlinePaymentId: p.payment_id,
        offlineClassId: p.class_id,
        sourceUserId: p.payer_user_id,
        classCode: cls?.class_offline_code || null,
        grossAmount: grossSalary,
        commissionRate: rate,
        commissionAmount: paidAmt,
        occurredAt: p.paid_at || cls?.assigned_at || p.created_at,
        status: isReversed ? 'REVERSED' : 'RECORDED',
        reversedAt: isReversed ? (p.refunded_at || p.updated_at) : null,
        reversedReason: isReversed ? 'Lớp Offline bị hủy trong hạn bảo hộ và đã hoàn phí' : null,
      });
      offlineFeeCount += 1;
    }

    // 3. Backfill RefundTicket penalties (COMPLETED tickets with student or tutor penalty > 0)
    const tickets = await (prisma as any).refundTicket.findMany({
      where: {
        status: 'COMPLETED',
        fault_type: { in: ['STUDENT_FAULT', 'TUTOR_FAULT'] },
      },
      include: {
        offline_class: {
          include: {
            student: { select: { user_id: true } },
            tutor: { select: { user_id: true } },
            payments: true,
          },
        },
      },
    });

    for (const t of tickets) {
      const isStudentFault = t.fault_type === 'STUDENT_FAULT';
      const penaltyAmount = isStudentFault
        ? Number(t.student_penalty_amount || 0)
        : Number(t.tutor_penalty_amount || 0);
      if (penaltyAmount <= 0) continue;

      const grossAmount = isStudentFault
        ? Number(t.student_tuition_amount || 0)
        : Number(t.tutor_fee_amount || 0);
      const payments = t.offline_class?.payments || [];
      const matchedPayment = payments.find((p: any) =>
        p.type === (isStudentFault ? 'STUDENT_TUITION' : 'TUTOR_PLACEMENT_FEE')
      );
      const sourceUserId = matchedPayment?.payer_user_id
        || (isStudentFault ? t.offline_class?.student?.user_id : t.offline_class?.tutor?.user_id)
        || null;

      await this.recordRefundPenalty(prisma, {
        refundTicketId: t.ticket_id,
        offlineClassId: t.class_id,
        offlinePaymentId: matchedPayment?.payment_id || null,
        sourceUserId,
        classCode: t.offline_class?.class_offline_code || null,
        faultType: t.fault_type,
        grossAmount,
        penaltyRate: grossAmount > 0 ? Math.round((penaltyAmount / grossAmount) * 10000) / 100 : (isStudentFault ? policy.studentFaultPenaltyPercent : policy.tutorFaultPenaltyPercent),
        penaltyAmount,
        adminNote: t.admin_note,
        occurredAt: t.processed_at || t.updated_at || t.created_at,
      });
      penaltyCount += 1;
    }

    return { courseCount, offlineFeeCount, penaltyCount };
  },
};
