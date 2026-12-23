"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.OPEN_TICKET_STATUSES = void 0;
exports.computeDepositSettlement = computeDepositSettlement;
exports.settleExpiredProtectionWindows = settleExpiredProtectionWindows;
const prisma_1 = require("../config/prisma");
const systemConfig_service_1 = require("./systemConfig.service");
/**
 * Chốt tiền đặt cọc lớp Offline khi hết thời hạn bảo hộ (refund_deadline).
 *
 * Học viên đã nộp 100% học phí tháng đầu làm tiền đặt cọc. Hết thời hạn bảo hộ mà lớp vẫn ACTIVE
 * và không còn khiếu nại đang chờ xử lý: nền tảng giữ lại studentCommissionPercent% làm hoa hồng,
 * phần còn lại hoàn về ví học viên. Từ đó học viên trả học phí trực tiếp cho gia sư.
 *
 * An toàn khi chạy lặp (job 15 phút/lần): khoản học phí được "khóa" bằng updateMany có điều kiện
 * status = PAID trong cùng transaction với việc cộng ví, nên mỗi lớp chỉ được hoàn đúng một lần.
 */
/** Khiếu nại ở các trạng thái này nghĩa là lớp chưa được chốt (Admin chưa xử lý xong). */
exports.OPEN_TICKET_STATUSES = ['PENDING', 'APPROVED'];
/** Tách tiền đặt cọc thành phần hoa hồng nền tảng giữ lại và phần hoàn cho học viên. */
function computeDepositSettlement(paid, studentCommissionPercent) {
    const safePaid = Math.max(0, Number(paid) || 0);
    const commission = (0, systemConfig_service_1.computePercentAmount)(safePaid, studentCommissionPercent);
    return { paid: safePaid, commission, refund: Math.max(0, safePaid - commission) };
}
async function resolveStudentUserId(offlineClass, payment) {
    if (payment?.payer_user_id)
        return payment.payer_user_id;
    if (offlineClass?.student?.user_id)
        return offlineClass.student.user_id;
    if (offlineClass?.email) {
        const user = await prisma_1.prisma.user.findFirst({
            where: { email: { equals: offlineClass.email, mode: 'insensitive' } },
            select: { user_id: true },
        });
        return user?.user_id || null;
    }
    return null;
}
async function settleExpiredProtectionWindows(now = new Date()) {
    const policy = await (0, systemConfig_service_1.getPolicySettings)();
    const classes = await prisma_1.prisma.offlineClass.findMany({
        where: {
            status: 'ACTIVE',
            refund_deadline: { lt: now },
            refund_tickets: { none: { status: { in: [...exports.OPEN_TICKET_STATUSES] } } },
            payments: { some: { type: 'STUDENT_TUITION', status: 'PAID' } },
        },
        include: {
            payments: { where: { type: 'STUDENT_TUITION', status: 'PAID' } },
            student: { select: { user_id: true } },
        },
    });
    let settled = 0;
    let skipped = 0;
    for (const offlineClass of classes) {
        const payment = (offlineClass.payments || [])[0];
        if (!payment) {
            skipped++;
            continue;
        }
        const studentUserId = await resolveStudentUserId(offlineClass, payment);
        if (!studentUserId) {
            console.warn(`[offlineSettlement] Không xác định được học viên của lớp ${offlineClass.class_id}, bỏ qua.`);
            skipped++;
            continue;
        }
        const paidAmount = Number(payment.paid_amount ?? payment.required_amount ?? 0);
        const { commission, refund } = computeDepositSettlement(paidAmount, policy.studentCommissionPercent);
        const classCode = offlineClass.class_offline_code || String(offlineClass.class_id).slice(0, 8);
        const done = await prisma_1.prisma.$transaction(async (tx) => {
            // Khóa khoản học phí: chỉ một lần chạy duy nhất chuyển được từ PAID sang PARTIALLY_REFUNDED.
            const claimed = await tx.offlineClassPayment.updateMany({
                where: { payment_id: payment.payment_id, status: 'PAID' },
                data: {
                    status: refund > 0 ? 'PARTIALLY_REFUNDED' : 'PAID',
                    refunded_amount: refund,
                    penalty_amount: 0,
                    refunded_at: now,
                    updated_at: now,
                },
            });
            if (claimed.count !== 1)
                return false;
            // Khiếu nại có thể vừa được tạo/chuyển trạng thái giữa lúc quét và lúc khóa ➜ kiểm tra lại trong transaction.
            const openTicket = await tx.refundTicket.findFirst({
                where: { class_id: offlineClass.class_id, status: { in: [...exports.OPEN_TICKET_STATUSES] } },
                select: { ticket_id: true },
            });
            if (openTicket) {
                throw new Error(`OPEN_TICKET:${offlineClass.class_id}`);
            }
            if (refund > 0) {
                await tx.wallet.upsert({
                    where: { user_id: studentUserId },
                    create: { user_id: studentUserId, balance: refund },
                    update: { balance: { increment: refund }, updated_at: now },
                });
                await tx.transaction.create({
                    data: {
                        user_id: studentUserId,
                        amount: refund,
                        payment_method: 'wallet',
                        category: 'refund',
                        direction: 'credit',
                        description: `Hoàn ${100 - policy.studentCommissionPercent}% học phí tháng đầu lớp Offline MS:${classCode} sau ${policy.refundWindowDays} ngày bảo hộ (nền tảng giữ ${commission.toLocaleString('vi-VN')}đ hoa hồng)`,
                        status: 'refunded',
                        paid_at: now,
                    },
                });
            }
            return true;
        }).catch((err) => {
            if (!String(err?.message || '').startsWith('OPEN_TICKET:')) {
                // Một lớp lỗi không chặn các lớp còn lại; transaction đã rollback nên lần chạy sau sẽ thử lại.
                console.error(`[offlineSettlement] Chốt lớp ${offlineClass.class_id} thất bại:`, err);
            }
            return false;
        });
        if (done)
            settled++;
        else
            skipped++;
    }
    return { settled, skipped };
}
