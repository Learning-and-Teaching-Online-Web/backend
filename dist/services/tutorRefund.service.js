"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.CLAWBACK_DESCRIPTION_PREFIX = exports.REFUND_DESCRIPTION_PREFIX = void 0;
exports.computeSuggestedRefund = computeSuggestedRefund;
exports.computeClawback = computeClawback;
exports.handleUserSuspended = handleUserSuspended;
exports.getAffectedBookings = getAffectedBookings;
exports.refundBooking = refundBooking;
const prisma_1 = require("../config/prisma");
exports.REFUND_DESCRIPTION_PREFIX = 'Hoàn tiền khóa học';
exports.CLAWBACK_DESCRIPTION_PREFIX = 'Thu hồi tiền khóa học';
// ---------------------------------------------------------------------------
// Hàm tính toán thuần (dễ test)
// ---------------------------------------------------------------------------
/** Số tiền gợi ý hoàn = tổng tiền × phần chưa học / tổng phần, làm tròn tới đồng. */
function computeSuggestedRefund(totalAmount, totalUnits, doneUnits) {
    const total = Math.max(0, Math.round(totalAmount));
    if (total === 0)
        return 0;
    if (!Number.isFinite(totalUnits) || totalUnits <= 0)
        return total;
    const done = Math.min(Math.max(0, Math.floor(doneUnits)), totalUnits);
    return Math.round((total * (totalUnits - done)) / totalUnits);
}
/** Số tiền thu hồi từ gia sư = tiền hoàn × (gia sư đã nhận / tổng tiền booking). */
function computeClawback(refundAmount, totalAmount, tutorReceived) {
    if (totalAmount <= 0 || tutorReceived <= 0 || refundAmount <= 0)
        return 0;
    const value = Math.round((refundAmount * tutorReceived) / totalAmount);
    // Không thu hồi quá số gia sư đã nhận, và không quá số tiền thực hoàn cho học viên
    // (booking từng bị cộng ví trùng có tutorReceived > totalAmount ➜ tỉ lệ > 100%).
    return Math.min(value, Math.round(tutorReceived), Math.round(refundAmount));
}
// ---------------------------------------------------------------------------
// 1. Khi khóa tài khoản
// ---------------------------------------------------------------------------
async function handleUserSuspended(userId) {
    const revoked = await prisma_1.prisma.refreshToken.deleteMany({ where: { user_id: userId } });
    // Hủy các buổi online CHƯA diễn ra của gia sư (buổi đã dạy / đang dạy giữ nguyên)
    const cancelled = await prisma_1.prisma.courseSchedule.updateMany({
        where: {
            status: 'upcoming',
            start_time: { gt: new Date() },
            course: { type: 'online', tutor: { user_id: userId } }
        },
        data: { status: 'cancelled' }
    });
    return { revokedTokens: revoked.count, cancelledSessions: cancelled.count };
}
// ---------------------------------------------------------------------------
// 2. Danh sách đơn bị ảnh hưởng
// ---------------------------------------------------------------------------
async function sumTransactions(where) {
    const agg = await prisma_1.prisma.transaction.aggregate({ where, _sum: { amount: true } });
    return Number(agg._sum.amount ?? 0);
}
/** Số tiền gia sư đã thực nhận từ booking (giao dịch cộng vào ví gia sư, trừ các khoản thu hồi). */
async function getTutorReceived(bookingId, tutorUserId, totalAmount, platformFee) {
    const received = await sumTransactions({
        booking_id: bookingId,
        user_id: tutorUserId,
        status: 'success',
        NOT: { description: { startsWith: exports.CLAWBACK_DESCRIPTION_PREFIX } }
    });
    // Booking cũ có thể thiếu log giao dịch ➜ suy ra từ total_amount - platform_fee
    return received > 0 ? received : Math.max(0, totalAmount - platformFee);
}
async function getProgressUnits(booking, course) {
    if (course.type === 'video') {
        const lessonWhere = { course_id: booking.course_id, approval_status: 'approved' };
        const [totalUnits, doneUnits] = await Promise.all([
            prisma_1.prisma.courseLesson.count({ where: lessonWhere }),
            prisma_1.prisma.lessonProgress.count({
                where: { student_id: booking.student_id, is_completed: true, lesson: lessonWhere }
            })
        ]);
        return { unitLabel: 'bài', totalUnits, doneUnits };
    }
    // Online: buổi được tính "đã dạy" nếu đã hoàn thành/đang dạy, hoặc học viên có điểm danh có mặt/đi muộn
    const doneUnits = await prisma_1.prisma.courseSchedule.count({
        where: {
            course_id: booking.course_id,
            OR: [
                { status: { in: ['completed', 'ongoing'] } },
                { attendances: { some: { student_id: booking.student_id, status: { in: ['present', 'late'] } } } }
            ]
        }
    });
    const totalUnits = Math.max(1, course.total_sessions || 1);
    return { unitLabel: 'buổi', totalUnits, doneUnits: Math.min(doneUnits, totalUnits) };
}
async function getAffectedBookings(tutorId) {
    const tutor = await prisma_1.prisma.tutorProfile.findUnique({
        where: { tutor_id: tutorId },
        select: {
            tutor_id: true,
            user_id: true,
            full_name: true,
            user: { select: { email: true, status: true } }
        }
    });
    if (!tutor) {
        throw new Error('Không tìm thấy gia sư');
    }
    const [wallet, pendingPayouts, bookings] = await Promise.all([
        prisma_1.prisma.wallet.findUnique({ where: { user_id: tutor.user_id } }),
        prisma_1.prisma.payout.findMany({
            where: { tutor_id: tutorId, status: { in: ['pending', 'processing'] } },
            select: { payout_id: true, amount: true, status: true, created_at: true }
        }),
        prisma_1.prisma.booking.findMany({
            where: {
                course: { tutor_id: tutorId },
                OR: [
                    { status: 'confirmed', payment_status: 'paid' },
                    { status: 'refunded' }
                ]
            },
            include: {
                course: { select: { course_id: true, title: true, type: true, total_sessions: true } },
                student: { select: { student_id: true, user_id: true, full_name: true, student_code: true, user: { select: { email: true } } } }
            },
            orderBy: { created_at: 'desc' }
        })
    ]);
    const items = await Promise.all(bookings.map(async (booking) => {
        const totalAmount = Number(booking.total_amount);
        const platformFee = Number(booking.platform_fee);
        const [tutorReceived, progress, refundedAmount] = await Promise.all([
            getTutorReceived(booking.booking_id, tutor.user_id, totalAmount, platformFee),
            getProgressUnits(booking, booking.course),
            sumTransactions({
                booking_id: booking.booking_id,
                user_id: booking.student.user_id,
                status: 'success',
                description: { startsWith: exports.REFUND_DESCRIPTION_PREFIX }
            })
        ]);
        const isRefunded = booking.status === 'refunded';
        const suggestedRefund = isRefunded ? 0 : computeSuggestedRefund(totalAmount, progress.totalUnits, progress.doneUnits);
        return {
            booking_id: booking.booking_id,
            status: booking.status,
            payment_status: booking.payment_status,
            created_at: booking.created_at,
            course: booking.course,
            student: {
                student_id: booking.student.student_id,
                full_name: booking.student.full_name,
                student_code: booking.student.student_code,
                email: booking.student.user?.email ?? null
            },
            total_amount: totalAmount,
            tutor_received: tutorReceived,
            unit_label: progress.unitLabel,
            total_units: progress.totalUnits,
            done_units: progress.doneUnits,
            suggested_refund: suggestedRefund,
            suggested_clawback: computeClawback(suggestedRefund, totalAmount, tutorReceived),
            refunded_amount: refundedAmount,
            can_refund: !isRefunded && totalAmount > 0
        };
    }));
    return {
        tutor: {
            tutor_id: tutor.tutor_id,
            user_id: tutor.user_id,
            full_name: tutor.full_name,
            email: tutor.user?.email ?? null,
            account_status: tutor.user?.status ?? null,
            wallet_balance: Number(wallet?.balance ?? 0),
            frozen_balance: Number(wallet?.frozen_balance ?? 0)
        },
        pending_payouts: pendingPayouts.map((p) => ({ ...p, amount: Number(p.amount) })),
        bookings: items
    };
}
async function refundBooking(input) {
    const amount = Number(input.amount);
    if (!Number.isInteger(amount) || amount <= 0) {
        throw new Error('Số tiền hoàn phải là số nguyên dương (VND).');
    }
    const note = input.note?.trim() || null;
    return prisma_1.prisma.$transaction(async (tx) => {
        const booking = await tx.booking.findUnique({
            where: { booking_id: input.bookingId },
            include: {
                course: { select: { title: true, tutor: { select: { user_id: true } } } },
                student: { select: { user_id: true } }
            }
        });
        if (!booking) {
            throw new Error('Không tìm thấy đơn đăng ký');
        }
        const totalAmount = Number(booking.total_amount);
        if (amount > totalAmount) {
            throw new Error(`Số tiền hoàn không được vượt quá số tiền học viên đã trả (${totalAmount.toLocaleString('vi-VN')}đ).`);
        }
        // Khóa đơn: chỉ 1 request chuyển được confirmed/paid ➜ refunded (chống bấm 2 lần / gọi song song)
        const now = new Date();
        const locked = await tx.booking.updateMany({
            where: { booking_id: booking.booking_id, status: 'confirmed', payment_status: 'paid' },
            data: {
                status: 'refunded',
                payment_status: 'refunded',
                cancelled_by: input.adminId ?? null,
                cancelled_reason: note ?? 'Hoàn tiền do gia sư bị khóa tài khoản',
                cancelled_at: now,
                updated_at: now
            }
        });
        if (locked.count !== 1) {
            throw new Error('Đơn này đã được hoàn tiền hoặc không còn ở trạng thái đã thanh toán.');
        }
        const title = booking.course.title;
        const studentUserId = booking.student.user_id;
        const tutorUserId = booking.course.tutor.user_id;
        // Cộng ví học viên (mô tả KHÔNG chứa chữ "phí" để ví học viên hiển thị là khoản cộng)
        await tx.wallet.upsert({
            where: { user_id: studentUserId },
            create: { user_id: studentUserId, balance: amount, currency: 'VND' },
            update: { balance: { increment: amount }, updated_at: now }
        });
        await tx.transaction.create({
            data: {
                user_id: studentUserId,
                booking_id: booking.booking_id,
                amount,
                payment_method: 'wallet',
                category: 'refund',
                direction: 'credit',
                description: `${exports.REFUND_DESCRIPTION_PREFIX}: ${title}`,
                status: 'success',
                paid_at: now
            }
        });
        // Thu hồi từ ví gia sư theo đúng tỉ lệ gia sư đã nhận của booking này (ví có thể âm)
        let clawback = 0;
        if (input.clawbackFromTutor) {
            const received = await tx.transaction.aggregate({
                where: {
                    booking_id: booking.booking_id,
                    user_id: tutorUserId,
                    status: 'success',
                    NOT: { description: { startsWith: exports.CLAWBACK_DESCRIPTION_PREFIX } }
                },
                _sum: { amount: true }
            });
            const receivedAmount = Number(received._sum.amount ?? 0) || Math.max(0, totalAmount - Number(booking.platform_fee));
            clawback = computeClawback(amount, totalAmount, receivedAmount);
            if (clawback > 0) {
                await tx.wallet.upsert({
                    where: { user_id: tutorUserId },
                    create: { user_id: tutorUserId, balance: -clawback, currency: 'VND' },
                    update: { balance: { decrement: clawback }, updated_at: now }
                });
                await tx.transaction.create({
                    data: {
                        user_id: tutorUserId,
                        booking_id: booking.booking_id,
                        amount: clawback,
                        payment_method: 'wallet',
                        category: 'clawback',
                        direction: 'debit',
                        description: `${exports.CLAWBACK_DESCRIPTION_PREFIX}: ${title} (hoàn cho học viên)`,
                        status: 'success',
                        paid_at: now
                    }
                });
            }
        }
        if (input.adminId) {
            await tx.adminLog.create({
                data: {
                    admin_id: input.adminId,
                    action: 'REFUND_BOOKING',
                    target_type: 'BOOKING',
                    target_id: booking.booking_id,
                    details_json: {
                        refund_amount: amount,
                        clawback_amount: clawback,
                        clawback_from_tutor: input.clawbackFromTutor,
                        platform_absorbed: amount - clawback,
                        total_amount: totalAmount,
                        note
                    }
                }
            });
        }
        return {
            booking_id: booking.booking_id,
            refund_amount: amount,
            clawback_amount: clawback,
            platform_absorbed: amount - clawback
        };
    });
}
