"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.refundTicketController = void 0;
const prisma_1 = require("../config/prisma");
const systemConfig_service_1 = require("../services/systemConfig.service");
/** Ticket / lớp / khoản tiền đã được xử lý ở nơi khác trong lúc transaction chạy. */
class RefundAlreadyProcessedError extends Error {
    constructor() {
        super('refund_already_processed');
    }
}
exports.refundTicketController = {
    // 1. Học viên hoặc Gia sư gửi yêu cầu hủy lớp & hoàn tiền (trong 7 ngày kể từ assigned_at)
    async createTicket(req, res) {
        try {
            const user = req.user;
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
            const offlineClass = await prisma_1.prisma.offlineClass.findFirst({
                where: isUuid
                    ? { OR: [{ class_id: classId }, { class_offline_code: classId }] }
                    : { class_offline_code: classId },
                include: {
                    payments: true,
                    student: { select: { user_id: true } },
                    tutor: { select: { user_id: true } },
                    refund_tickets: {
                        where: { status: { in: ['PENDING', 'APPROVED', 'COMPLETED'] } },
                    },
                },
            });
            if (!offlineClass) {
                return res.status(404).json({ message: 'Không tìm thấy thông tin lớp học offline.' });
            }
            // Chỉ học viên hoặc gia sư của chính lớp này (hoặc Admin) mới được gửi yêu cầu hủy lớp
            const isParticipant = user.role === 'admin' ||
                (offlineClass.student?.user_id && offlineClass.student.user_id === user.user_id) ||
                (offlineClass.tutor?.user_id && offlineClass.tutor.user_id === user.user_id) ||
                (!offlineClass.student_id && offlineClass.email && user.email &&
                    String(offlineClass.email).trim().toLowerCase() === String(user.email).trim().toLowerCase());
            if (!isParticipant) {
                return res.status(403).json({ message: 'Bạn không phải học viên hoặc gia sư của lớp học này.' });
            }
            if (offlineClass.status !== 'ACTIVE') {
                return res.status(400).json({ message: 'Lớp học hiện không ở trạng thái ACTIVE để tạo yêu cầu hủy.' });
            }
            // Check 7-day refund deadline
            const now = new Date();
            const deadline = new Date(offlineClass.refund_deadline);
            if (now > deadline) {
                return res.status(400).json({
                    message: `Đã quá thời hạn bảo hộ được phép gửi yêu cầu hủy/hoàn tiền. Hạn chót là: ${deadline.toLocaleString('vi-VN')}`,
                });
            }
            // Check if ticket already exists
            if (offlineClass.refund_tickets && offlineClass.refund_tickets.length > 0) {
                return res.status(400).json({ message: 'Lớp học này đang có một yêu cầu hủy/hoàn tiền chờ xử lý hoặc đã được duyệt.' });
            }
            // Calculate initial amounts from OfflineClassPayment
            const payments = offlineClass.payments || [];
            const studentPayment = payments.find((p) => p.type === 'STUDENT_TUITION' && p.status === 'PAID');
            const tutorPayment = payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE' && p.status === 'PAID');
            const studentTuitionAmount = studentPayment ? Number(studentPayment.paid_amount || studentPayment.required_amount) : Number(offlineClass.class_salary || 0);
            let tutorFeeAmount = tutorPayment ? Number(tutorPayment.paid_amount || tutorPayment.required_amount) : 0;
            if (!tutorPayment) {
                const commissionRate = offlineClass.commission_rate !== null && offlineClass.commission_rate !== undefined
                    ? Number(offlineClass.commission_rate)
                    : (await (0, systemConfig_service_1.getPolicySettings)()).commissionRatePercent;
                tutorFeeAmount = (0, systemConfig_service_1.computePercentAmount)(Number(offlineClass.class_salary || 0), commissionRate);
            }
            const ticket = await prisma_1.prisma.refundTicket.create({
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
        }
        catch (error) {
            console.error('Error in createTicket:', error);
            return res.status(500).json({ message: 'Lỗi khi tạo yêu cầu hoàn tiền.', error: error.message });
        }
    },
    // 2. Lấy danh sách RefundTicket (Dành cho Admin hoặc User xem ticket của mình)
    async getTickets(req, res) {
        try {
            const user = req.user;
            if (!user) {
                return res.status(401).json({ message: 'Vui lòng đăng nhập.' });
            }
            const { status, class_id } = req.query;
            const where = {};
            if (user.role !== 'admin') {
                where.requested_by = user.user_id;
            }
            if (status && status !== 'all') {
                where.status = String(status);
            }
            if (class_id) {
                where.class_id = String(class_id);
            }
            const tickets = await prisma_1.prisma.refundTicket.findMany({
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
        }
        catch (error) {
            console.error('Error in getTickets:', error);
            return res.status(500).json({ message: 'Lỗi khi lấy danh sách yêu cầu hoàn tiền.', error: error.message });
        }
    },
    // 3. Admin xử lý RefundTicket (Duyệt/từ chối, chọn fault_type và tính 10%/90% hoặc 20%/80%)
    async adminProcessTicket(req, res) {
        try {
            const adminUser = req.user;
            if (!adminUser || adminUser.role !== 'admin') {
                return res.status(403).json({ message: 'Chỉ Admin mới có quyền xử lý yêu cầu hủy lớp / hoàn tiền.' });
            }
            const ticketId = String(req.params.ticketId || '').trim();
            const { status, fault_type, admin_note } = req.body;
            const ticket = await prisma_1.prisma.refundTicket.findUnique({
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
            // Action: REJECT
            if (status === 'REJECTED') {
                // Chỉ từ chối khi ticket chưa bị xử lý ở nơi khác (tránh ghi đè ticket đã duyệt và hoàn tiền)
                const rejectClaim = await prisma_1.prisma.refundTicket.updateMany({
                    where: { ticket_id: ticketId, status: ticket.status },
                    data: {
                        status: 'REJECTED',
                        admin_note: admin_note || 'Không đủ căn cứ để hủy lớp và hoàn tiền.',
                        processed_by: adminUser.user_id,
                        processed_at: new Date(),
                    },
                });
                if (rejectClaim.count === 0) {
                    return res.status(409).json({ message: 'Yêu cầu này vừa được xử lý ở nơi khác.' });
                }
                const updatedTicket = await prisma_1.prisma.refundTicket.findUnique({ where: { ticket_id: ticketId } });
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
            const policy = await (0, systemConfig_service_1.getPolicySettings)();
            const studentTuition = Number(ticket.student_tuition_amount || 0);
            const tutorFee = Number(ticket.tutor_fee_amount || 0);
            let studentPenalty = 0;
            let studentRefund = 0;
            let tutorPenalty = 0;
            let tutorRefund = 0;
            if (fault_type === 'STUDENT_FAULT') {
                studentPenalty = (0, systemConfig_service_1.computePercentAmount)(studentTuition, policy.studentFaultPenaltyPercent);
                studentRefund = studentTuition - studentPenalty;
                tutorPenalty = 0;
                tutorRefund = tutorFee;
            }
            else {
                tutorPenalty = (0, systemConfig_service_1.computePercentAmount)(tutorFee, policy.tutorFaultPenaltyPercent);
                tutorRefund = tutorFee - tutorPenalty;
                studentPenalty = 0;
                studentRefund = studentTuition;
            }
            const offlineClass = ticket.offline_class || {};
            let studentUserId = offlineClass.student?.user_id || null;
            let tutorUserId = offlineClass.tutor?.user_id || null;
            if (!studentUserId && offlineClass.email) {
                const u = await prisma_1.prisma.user.findFirst({
                    where: { email: { equals: offlineClass.email, mode: 'insensitive' } },
                    select: { user_id: true },
                });
                studentUserId = u?.user_id || null;
            }
            const payments = offlineClass.payments || [];
            const studentPayment = payments.find((p) => p.type === 'STUDENT_TUITION');
            const tutorPayment = payments.find((p) => p.type === 'TUTOR_PLACEMENT_FEE');
            // Phòng thủ: tiền đặt cọc đã được chốt (vd. đã hoàn phần còn lại khi hết thời hạn bảo hộ) thì không hoàn lần hai.
            const settledPayment = [studentPayment, tutorPayment].find((p) => p && p.status !== 'PAID');
            if (offlineClass.status !== 'ACTIVE' || settledPayment) {
                return res.status(409).json({
                    message: 'Khoản tiền giữ chỗ của lớp này đã được xử lý trước đó, không thể hoàn tiền thêm lần nữa.',
                });
            }
            // Execute transaction: Credit wallets, update payments, update class, set ticket COMPLETED.
            // Mỗi bước chỉ thực hiện khi bản ghi còn ở đúng trạng thái đã đọc (ticket chưa xử lý, lớp ACTIVE,
            // khoản tiền PAID), nên 2 Admin bấm duyệt cùng lúc hoặc job chốt hết hạn bảo hộ chạy song song
            // thì chỉ một bên hoàn tiền, bên còn lại bị rollback.
            const faultDescriptionReason = fault_type === 'TUTOR_FAULT' ? 'Lỗi từ phía Gia sư' : 'Lỗi từ phía Học viên';
            const processResult = await prisma_1.prisma.$transaction(async (tx) => {
                const ticketClaim = await tx.refundTicket.updateMany({
                    where: { ticket_id: ticketId, status: ticket.status },
                    data: {
                        fault_type: fault_type,
                        admin_note: admin_note || null,
                        status: 'COMPLETED',
                        student_penalty_amount: studentPenalty,
                        student_refund_amount: studentRefund,
                        tutor_penalty_amount: tutorPenalty,
                        tutor_refund_amount: tutorRefund,
                        processed_by: adminUser.user_id,
                        processed_at: new Date(),
                    },
                });
                if (ticketClaim.count === 0)
                    throw new RefundAlreadyProcessedError();
                const classClaim = await tx.offlineClass.updateMany({
                    where: { class_id: ticket.class_id, status: 'ACTIVE' },
                    data: {
                        status: 'CANCELLED',
                        admin_note: `Lớp bị hủy qua RefundTicket (${fault_type}). ${admin_note || ''}`,
                    },
                });
                if (classClaim.count === 0)
                    throw new RefundAlreadyProcessedError();
                for (const [payment, penalty, refund] of [
                    [studentPayment, studentPenalty, studentRefund],
                    [tutorPayment, tutorPenalty, tutorRefund],
                ]) {
                    if (!payment)
                        continue;
                    const paymentClaim = await tx.offlineClassPayment.updateMany({
                        where: { payment_id: payment.payment_id, status: 'PAID' },
                        data: {
                            status: penalty > 0 ? 'PARTIALLY_REFUNDED' : 'REFUNDED',
                            penalty_amount: penalty,
                            refunded_amount: refund,
                            refunded_at: new Date(),
                        },
                    });
                    if (paymentClaim.count === 0)
                        throw new RefundAlreadyProcessedError();
                }
                if (studentUserId && studentRefund > 0) {
                    await tx.wallet.upsert({
                        where: { user_id: studentUserId },
                        create: { user_id: studentUserId, balance: studentRefund },
                        update: { balance: { increment: studentRefund }, updated_at: new Date() },
                    });
                    await tx.transaction.create({
                        data: {
                            user_id: studentUserId,
                            amount: studentRefund,
                            payment_method: 'wallet',
                            category: 'refund',
                            direction: 'credit',
                            description: `Hoàn tiền hủy lớp Offline (Mã lớp gốc: ${offlineClass.class_offline_code || ''}) - Lý do: ${faultDescriptionReason}`,
                            status: 'refunded',
                            paid_at: new Date(),
                        },
                    });
                }
                if (tutorUserId && tutorRefund > 0) {
                    await tx.wallet.upsert({
                        where: { user_id: tutorUserId },
                        create: { user_id: tutorUserId, balance: tutorRefund },
                        update: { balance: { increment: tutorRefund }, updated_at: new Date() },
                    });
                    await tx.transaction.create({
                        data: {
                            user_id: tutorUserId,
                            amount: tutorRefund,
                            payment_method: 'wallet',
                            category: 'refund',
                            direction: 'credit',
                            description: `Hoàn phí nhận lớp Offline (Mã lớp gốc: ${offlineClass.class_offline_code || ''}) - Lý do: ${faultDescriptionReason}`,
                            status: 'refunded',
                            paid_at: new Date(),
                        },
                    });
                }
                return tx.refundTicket.findUnique({ where: { ticket_id: ticketId } });
            }).catch((err) => {
                if (err instanceof RefundAlreadyProcessedError)
                    return err;
                throw err;
            });
            if (processResult instanceof RefundAlreadyProcessedError) {
                return res.status(409).json({
                    message: 'Yêu cầu hoặc khoản tiền giữ chỗ của lớp này vừa được xử lý ở nơi khác, không thể hoàn tiền thêm lần nữa.',
                });
            }
            const updatedTicket = processResult;
            return res.json({
                message: 'Đã xử lý chốt hủy lớp và hoàn tiền thành công!',
                data: updatedTicket,
            });
        }
        catch (error) {
            console.error('Error in adminProcessTicket:', error);
            return res.status(500).json({ message: 'Lỗi khi xử lý yêu cầu hoàn tiền.', error: error.message });
        }
    },
};
