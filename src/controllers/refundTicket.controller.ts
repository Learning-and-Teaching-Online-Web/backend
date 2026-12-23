import { Request, Response } from 'express';
import { prisma } from '../config/prisma';
import { computePercentAmount, getPolicySettings } from '../services/systemConfig.service';
import { platformCommissionService } from '../services/platformCommission.service';

export const refundTicketController = {
  // 1. Học viên hoặc Gia sư gửi yêu cầu hủy lớp & hoàn tiền (trong 7 ngày kể từ assigned_at)
  async createTicket(req: Request, res: Response) {
    try {
      const user = (req as any).user;
      if (!user) {
        return res.status(401).json({ message: 'Vui lòng đăng nhập.' });
      }

      const classId = String(req.params.classId || '').trim();
      const uuidRegex = /^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$/;
      const isUuid = uuidRegex.test(classId);

      const { reason } = req.body;

      if (!reason || !String(reason).trim()) {
        return res.status(400).json({ message: 'Vui lòng điền lý do yêu cầu hủy lớp / hoàn tiền.' });
      }

      const offlineClass = await (prisma as any).offlineClass.findFirst({
        where: isUuid
          ? { OR: [{ class_id: classId }, { class_offline_code: classId }] }
          : { class_offline_code: classId },
        include: {
          student: { select: { user_id: true } },
          tutor: { select: { user_id: true } },
          payments: true,
          refund_tickets: {
            where: { status: { in: ['PENDING', 'APPROVED', 'COMPLETED'] } },
          },
        },
      });

      if (!offlineClass) {
        return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học offline.' });
      }

      // Verify caller belongs to this offline class (assigned student, assigned tutor, or admin)
      const isAssignedTutor = offlineClass.tutor?.user_id === user.user_id;
      const isAssignedStudent =
        offlineClass.student?.user_id === user.user_id ||
        (!offlineClass.student?.user_id &&
          offlineClass.email &&
          user.email &&
          String(offlineClass.email).toLowerCase() === String(user.email).toLowerCase());
      if (user.role !== 'admin' && !isAssignedTutor && !isAssignedStudent) {
        return res.status(403).json({ message: 'Bạn không có quyền gửi yêu cầu hủy cho lớp học này.' });
      }

      if (offlineClass.status !== 'ACTIVE') {
        return res.status(400).json({ message: 'Lớp học hiện không ở trạng thái ACTIVE để tạo yêu cầu hủy.' });
      }

      // Check protection window refund_deadline
      const now = new Date();
      const deadline = offlineClass.refund_deadline ? new Date(offlineClass.refund_deadline) : null;
      if (!deadline || Number.isNaN(deadline.getTime()) || now > deadline) {
        return res.status(400).json({
          message: deadline && !Number.isNaN(deadline.getTime())
            ? `Đã quá thời hạn bảo hộ được phép gửi yêu cầu hủy/hoàn tiền. Hạn chót là: ${deadline.toLocaleString('vi-VN')}`
            : 'Lớp học này không có thời hạn bảo hộ hoàn tiền hợp lệ.',
        });
      }

      // Check if ticket already exists
      if (offlineClass.refund_tickets && offlineClass.refund_tickets.length > 0) {
        return res.status(400).json({ message: 'Lớp học này đang có một yêu cầu hủy/hoàn tiền chờ xử lý hoặc đã được duyệt.' });
      }

      // Calculate initial amounts from OfflineClassPayment
      const payments = offlineClass.payments || [];
      const studentPayment = payments.find((p: any) => p.type === 'STUDENT_TUITION' && p.status === 'PAID');
      const tutorPayment = payments.find((p: any) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PAID');

      const studentTuitionAmount = studentPayment ? Number(studentPayment.paid_amount || studentPayment.required_amount) : Number(offlineClass.class_salary || 0);
      let tutorFeeAmount = tutorPayment ? Number(tutorPayment.paid_amount || tutorPayment.required_amount) : 0;
      if (!tutorPayment) {
        const commissionRate = offlineClass.commission_rate !== null && offlineClass.commission_rate !== undefined
          ? Number(offlineClass.commission_rate)
          : (await getPolicySettings()).commissionRatePercent;
        tutorFeeAmount = computePercentAmount(Number(offlineClass.class_salary || 0), commissionRate);
      }

      const ticket = await (prisma as any).refundTicket.create({
        data: {
          class_id: offlineClass.class_id,
          requested_by: user.user_id,
          reason: String(reason).trim(),
          status: 'PENDING',
          student_tuition_amount: studentTuitionAmount,
          student_penalty_amount: 0,
          student_refund_amount: 0,
          tutor_fee_amount: tutorFeeAmount,
          tutor_penalty_amount: 0,
          tutor_refund_amount: 0,
        },
        include: {
          offline_class: true,
          requester: {
            select: {
              user_id: true,
              email: true,
              role: true,
              student_profile: { select: { full_name: true, phone: true } },
              tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
              admin_profile: { select: { full_name: true, phone: true } },
            },
          },
        },
      });

      return res.status(201).json({
        message: 'Đã gửi yêu cầu hủy lớp thành công! Admin sẽ kiểm tra và xác minh căn cứ trong thời gian sớm nhất.',
        data: ticket,
      });
    } catch (error: any) {
      console.error('Error in createTicket:', error);
      return res.status(500).json({ message: 'Lỗi khi tạo yêu cầu hoàn tiền.', error: error.message });
    }
  },

  // 2. Lấy danh sách RefundTicket (Dành cho Admin hoặc User xem ticket của mình)
  async getTickets(req: Request, res: Response) {
    try {
      const user = (req as any).user;
      if (!user) {
        return res.status(401).json({ message: 'Vui lòng đăng nhập.' });
      }

      const { status, class_id } = req.query;
      const where: any = {};

      if (user.role !== 'admin') {
        where.requested_by = user.user_id;
      }

      if (status && status !== 'all') {
        where.status = String(status);
      }

      if (class_id) {
        where.class_id = String(class_id);
      }

      const tickets = await (prisma as any).refundTicket.findMany({
        where,
        orderBy: { requested_at: 'desc' },
        include: {
          offline_class: {
            include: {
              tutor: { select: { full_name: true, phone: true } },
              student: { select: { full_name: true, phone: true } },
            },
          },
          requester: {
            select: {
              user_id: true,
              email: true,
              role: true,
              student_profile: { select: { full_name: true, phone: true } },
              tutor_profile: { select: { full_name: true, phone: true, tutor_code: true } },
              admin_profile: { select: { full_name: true, phone: true } },
            },
          },
          processed_admin: { select: { email: true } },
        },
      });

      return res.json({ data: tickets });
    } catch (error: any) {
      console.error('Error in getTickets:', error);
      return res.status(500).json({ message: 'Lỗi khi lấy danh sách yêu cầu hoàn tiền.', error: error.message });
    }
  },

  // 3. Admin xử lý RefundTicket (Duyệt/từ chối, chọn fault_type và tính 10%/90% hoặc 20%/80%)
  async adminProcessTicket(req: Request, res: Response) {
    try {
      const adminUser = (req as any).user;
      if (!adminUser || adminUser.role !== 'admin') {
        return res.status(403).json({ message: 'Chỉ Admin mới có quyền xử lý yêu cầu hủy lớp / hoàn tiền.' });
      }

      const ticketId = String(req.params.ticketId || '').trim();
      const { status, fault_type, admin_note } = req.body;

      const ticket = await (prisma as any).refundTicket.findUnique({
        where: { ticket_id: ticketId },
        include: {
          offline_class: {
            include: {
              tutor: { select: { tutor_id: true, user_id: true } },
              student: { select: { student_id: true, user_id: true } },
              payments: true,
            },
          },
        },
      });

      if (!ticket) {
        return res.status(404).json({ message: 'Không tìm thấy yêu cầu hoàn tiền.' });
      }

      if (ticket.status === 'COMPLETED' || ticket.status === 'REJECTED') {
        return res.status(400).json({ message: `Yêu cầu này đã được xử lý ở trạng thái ${ticket.status}.` });
      }

      // Action: REJECT (atomic claim)
      if (status === 'REJECTED') {
        const trimmedRejectNote = typeof admin_note === 'string' && admin_note.trim() ? admin_note.trim() : null;
        const claimedReject = await (prisma as any).refundTicket.updateMany({
          where: {
            ticket_id: ticketId,
            status: { notIn: ['COMPLETED', 'REJECTED'] },
          },
          data: {
            status: 'REJECTED',
            admin_note: trimmedRejectNote || 'Không đủ căn cứ để hủy lớp và hoàn tiền.',
            processed_by: adminUser.user_id,
            processed_at: new Date(),
          },
        });

        if (claimedReject.count !== 1) {
          return res.status(409).json({
            message: 'Yêu cầu hoàn tiền này đã được xử lý trước đó.',
          });
        }

        const updatedTicket = await (prisma as any).refundTicket.findUnique({
          where: { ticket_id: ticketId },
        });

        return res.json({
          message: 'Đã từ chối yêu cầu hủy lớp. Lớp học tiếp tục duy trì trạng thái ACTIVE.',
          data: updatedTicket,
        });
      }

      // Action: APPROVE & COMPLETE
      if (!fault_type || !['STUDENT_FAULT', 'TUTOR_FAULT'].includes(fault_type)) {
        return res.status(400).json({
          message: 'Vui lòng xác định bên có lỗi (fault_type): STUDENT_FAULT (lỗi Học viên) hoặc TUTOR_FAULT (lỗi Gia sư).',
        });
      }

      const policy = await getPolicySettings();
      const studentTuition = Number(ticket.student_tuition_amount || 0);
      const tutorFee = Number(ticket.tutor_fee_amount || 0);

      let studentPenalty = 0;
      let studentRefund = 0;
      let tutorPenalty = 0;
      let tutorRefund = 0;

      if (fault_type === 'STUDENT_FAULT') {
        studentPenalty = computePercentAmount(studentTuition, policy.studentFaultPenaltyPercent);
        studentRefund = studentTuition - studentPenalty;
        tutorPenalty = 0;
        tutorRefund = tutorFee;
      } else {
        tutorPenalty = computePercentAmount(tutorFee, policy.tutorFaultPenaltyPercent);
        tutorRefund = tutorFee - tutorPenalty;
        studentPenalty = 0;
        studentRefund = studentTuition;
      }

      const offlineClass = ticket.offline_class || {};
      let studentUserId = offlineClass.student?.user_id || null;
      let tutorUserId = offlineClass.tutor?.user_id || null;

      if (!studentUserId && offlineClass.email) {
        const u = await (prisma as any).user.findFirst({
          where: { email: { equals: offlineClass.email, mode: 'insensitive' } },
          select: { user_id: true },
        });
        studentUserId = u?.user_id || null;
      }

      const payments = offlineClass.payments || [];
      const studentPayment = payments.find((p: any) => p.type === 'STUDENT_TUITION');
      const tutorPayment = payments.find((p: any) => p.type === 'TUTOR_PLACEMENT_FEE');

      // Phòng thủ: tiền đặt cọc đã được chốt (vd. đã hoàn phần còn lại khi hết thời hạn bảo hộ) thì không hoàn lần hai.
      const settledPayment = [studentPayment, tutorPayment].find((p: any) => p && p.status !== 'PAID');
      if (offlineClass.status !== 'ACTIVE' || settledPayment) {
        return res.status(409).json({
          message: 'Khoản tiền giữ chỗ của lớp này đã được xử lý trước đó, không thể hoàn tiền thêm lần nữa.',
        });
      }

      const trimmedAdminNote = typeof admin_note === 'string' && admin_note.trim() ? admin_note.trim() : null;
      const now = new Date();
      const faultLabel = fault_type === 'TUTOR_FAULT' ? 'Lỗi từ phía Gia sư' : 'Lỗi từ phía Học viên';
      const classCodeLabel = offlineClass.class_offline_code || ticket.class_id.slice(0, 8);

      // Execute atomic transaction: claim ticket + active class + payments first so concurrent clicks cannot double-refund,
      // then credit wallets, record transactions with admin_note, and update platform commission logs.
      let updatedTicket: any;
      try {
        updatedTicket = await (prisma as any).$transaction(async (tx: any) => {
          const claimedTicket = await tx.refundTicket.updateMany({
            where: {
              ticket_id: ticketId,
              status: { notIn: ['COMPLETED', 'REJECTED'] },
            },
            data: {
              fault_type: fault_type as any,
              admin_note: trimmedAdminNote,
              status: 'COMPLETED',
              student_penalty_amount: studentPenalty,
              student_refund_amount: studentRefund,
              tutor_penalty_amount: tutorPenalty,
              tutor_refund_amount: tutorRefund,
              processed_by: adminUser.user_id,
              processed_at: now,
            },
          });

          if (claimedTicket.count !== 1) {
            throw Object.assign(
              new Error('Yêu cầu hoàn tiền này đã được xử lý trước đó.'),
              { statusCode: 409 },
            );
          }

          const claimedClass = await tx.offlineClass.updateMany({
            where: {
              class_id: ticket.class_id,
              status: 'ACTIVE',
            },
            data: {
              status: 'CANCELLED',
              admin_note: `Lớp bị hủy qua RefundTicket (${fault_type}). ${trimmedAdminNote || ''}`.trim(),
            },
          });

          if (claimedClass.count !== 1) {
            throw Object.assign(
              new Error('Khoản tiền giữ chỗ của lớp này đã được xử lý trước đó, không thể hoàn tiền thêm lần nữa.'),
              { statusCode: 409 },
            );
          }

          if (studentPayment) {
            const claimedStudentPay = await tx.offlineClassPayment.updateMany({
              where: { payment_id: studentPayment.payment_id, status: 'PAID' },
              data: {
                status: studentPenalty > 0 ? 'PARTIALLY_REFUNDED' : 'REFUNDED',
                penalty_amount: studentPenalty,
                refunded_amount: studentRefund,
                refunded_at: now,
              },
            });
            if (claimedStudentPay.count !== 1) {
              throw Object.assign(
                new Error('Khoản học phí của lớp này đã được hoàn trước đó.'),
                { statusCode: 409 },
              );
            }
          }

          if (tutorPayment) {
            const claimedTutorPay = await tx.offlineClassPayment.updateMany({
              where: { payment_id: tutorPayment.payment_id, status: 'PAID' },
              data: {
                status: tutorPenalty > 0 ? 'PARTIALLY_REFUNDED' : 'REFUNDED',
                penalty_amount: tutorPenalty,
                refunded_amount: tutorRefund,
                refunded_at: now,
              },
            });
            if (claimedTutorPay.count !== 1) {
              throw Object.assign(
                new Error('Khoản phí nhận lớp của lớp này đã được hoàn trước đó.'),
                { statusCode: 409 },
              );
            }
          }

          if (studentUserId && studentRefund > 0) {
            await tx.wallet.upsert({
              where: { user_id: studentUserId },
              create: { user_id: studentUserId, balance: studentRefund },
              update: { balance: { increment: studentRefund }, updated_at: now },
            });
            await tx.transaction.create({
              data: {
                user_id: studentUserId,
                amount: studentRefund,
                payment_method: 'wallet',
                category: 'refund',
                direction: 'credit',
                description: `Hoàn tiền hủy lớp Offline (Mã lớp: MS: ${classCodeLabel}) - ${faultLabel}${studentPenalty > 0 ? ` (khấu trừ ${policy.studentFaultPenaltyPercent}% phí phạt)` : ' (hoàn 100%)'}`,
                admin_note: trimmedAdminNote,
                status: 'refunded',
                paid_at: now,
              },
            });
          }

          if (tutorUserId && tutorRefund > 0) {
            await tx.wallet.upsert({
              where: { user_id: tutorUserId },
              create: { user_id: tutorUserId, balance: tutorRefund },
              update: { balance: { increment: tutorRefund }, updated_at: now },
            });
            await tx.transaction.create({
              data: {
                user_id: tutorUserId,
                amount: tutorRefund,
                payment_method: 'wallet',
                category: 'refund',
                direction: 'credit',
                description: `Hoàn phí nhận lớp Offline (Mã lớp: MS: ${classCodeLabel}) - ${faultLabel}${tutorPenalty > 0 ? ` (khấu trừ ${policy.tutorFaultPenaltyPercent}% phí phạt)` : ' (hoàn 100%)'}`,
                admin_note: trimmedAdminNote,
                status: 'refunded',
                paid_at: now,
              },
            });
          }

          // Reverse original offline placement fee commission log (since class was cancelled in protection window)
          await platformCommissionService.reverseOfflinePlacementFee(
            tx,
            { offlinePaymentId: tutorPayment?.payment_id || null, offlineClassId: ticket.class_id },
            `Hủy lớp Offline trong hạn bảo hộ (${faultLabel})${trimmedAdminNote ? `: ${trimmedAdminNote}` : ''}`
          );

          // Record retained penalty revenue log (10% student penalty or 20% tutor penalty)
          const isStudentFault = fault_type === 'STUDENT_FAULT';
          const penaltyAmount = isStudentFault ? studentPenalty : tutorPenalty;
          if (penaltyAmount > 0) {
            await platformCommissionService.recordRefundPenalty(tx, {
              refundTicketId: ticketId,
              offlineClassId: ticket.class_id,
              offlinePaymentId: (isStudentFault ? studentPayment?.payment_id : tutorPayment?.payment_id) || null,
              sourceUserId: isStudentFault ? studentUserId : tutorUserId,
              classCode: offlineClass.class_offline_code || null,
              faultType: fault_type,
              grossAmount: isStudentFault ? studentTuition : tutorFee,
              penaltyRate: isStudentFault ? policy.studentFaultPenaltyPercent : policy.tutorFaultPenaltyPercent,
              penaltyAmount,
              adminNote: trimmedAdminNote,
              occurredAt: now,
            });
          }

          return await tx.refundTicket.findUnique({
            where: { ticket_id: ticketId },
          });
        });
      } catch (txErr: any) {
        if (txErr?.statusCode === 409) {
          return res.status(409).json({ message: txErr.message });
        }
        throw txErr;
      }

      return res.json({
        message: 'Đã xử lý chốt hủy lớp và hoàn tiền thành công!',
        data: updatedTicket,
      });
    } catch (error: any) {
      console.error('Error in adminProcessTicket:', error);
      return res.status(500).json({ message: 'Lỗi khi xử lý yêu cầu hoàn tiền.', error: error.message });
    }
  },
};
