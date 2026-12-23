import { describe, it, expect, vi, beforeEach } from 'vitest';

// Mock Prisma client: không đụng DB thật
const tx = {
  booking: { findUnique: vi.fn(), updateMany: vi.fn() },
  wallet: { upsert: vi.fn() },
  transaction: { create: vi.fn(), aggregate: vi.fn() },
  adminLog: { create: vi.fn() }
};

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: any) => fn(tx)),
    booking: { findUnique: vi.fn() },
    refreshToken: { deleteMany: vi.fn() },
    courseSchedule: { updateMany: vi.fn() },
    user: { findUnique: vi.fn() },
    wallet: { findUnique: vi.fn(), updateMany: vi.fn() },
    payout: { create: vi.fn() }
  }
}));

vi.mock('../../repositories/user.repository', () => ({
  userRepository: { findById: vi.fn() }
}));

vi.mock('../../repositories/course.repository', () => ({
  courseRepository: { findById: vi.fn() }
}));

vi.mock('../../repositories/booking.repository', () => ({
  bookingRepository: {
    findStudentProfileByUserId: vi.fn(),
    createStudentProfile: vi.fn(),
    findByStudentIdAndCourse: vi.fn(),
    insert: vi.fn(),
    markScheduleBooked: vi.fn()
  }
}));

import { prisma } from '../../config/prisma';
import {
  computeSuggestedRefund,
  computeClawback,
  refundBooking,
  handleUserSuspended
} from '../tutorRefund.service';
import { tutorRepository } from '../../repositories/tutor.repository';
import { bookingService } from '../booking.service';
import { userRepository } from '../../repositories/user.repository';
import { courseRepository } from '../../repositories/course.repository';
import { bookingRepository } from '../../repositories/booking.repository';

const BOOKING = {
  booking_id: 'b-1',
  total_amount: 2_000_000,
  platform_fee: 200_000,
  course: { title: 'Toán 12', tutor: { user_id: 'tutor-user' } },
  student: { user_id: 'student-user' }
};

describe('computeSuggestedRefund', () => {
  it('khóa 10 buổi, đã dạy 4 ➜ hoàn 60%', () => {
    expect(computeSuggestedRefund(2_000_000, 10, 4)).toBe(1_200_000);
  });
  it('chưa dạy buổi nào ➜ hoàn 100%', () => {
    expect(computeSuggestedRefund(500_000, 8, 0)).toBe(500_000);
  });
  it('số buổi đã dạy vượt tổng ➜ hoàn 0, không âm', () => {
    expect(computeSuggestedRefund(500_000, 8, 12)).toBe(0);
  });
  it('không xác định được tổng số phần (video chưa có bài duyệt) ➜ hoàn 100%', () => {
    expect(computeSuggestedRefund(300_000, 0, 0)).toBe(300_000);
  });
  it('khóa miễn phí ➜ 0', () => {
    expect(computeSuggestedRefund(0, 10, 0)).toBe(0);
  });
  it('làm tròn tới đồng', () => {
    expect(computeSuggestedRefund(100_000, 3, 1)).toBe(66_667);
  });
});

describe('computeClawback', () => {
  it('thu hồi theo đúng tỉ lệ gia sư đã nhận (90%)', () => {
    expect(computeClawback(1_200_000, 2_000_000, 1_800_000)).toBe(1_080_000);
  });
  it('booking cũ gia sư nhận 100% (platform_fee = 0) ➜ thu hồi bằng tiền hoàn', () => {
    expect(computeClawback(500_000, 500_000, 500_000)).toBe(500_000);
  });
  it('không bao giờ thu hồi quá số gia sư đã nhận', () => {
    expect(computeClawback(2_000_000, 2_000_000, 1_800_000)).toBe(1_800_000);
  });
  it('gia sư chưa nhận gì ➜ 0', () => {
    expect(computeClawback(1_000, 2_000, 0)).toBe(0);
  });
  it('không bao giờ thu hồi quá số tiền hoàn cho học viên (booking bị cộng ví trùng, gia sư nhận > học phí)', () => {
    expect(computeClawback(1_000_000, 1_000_000, 1_800_000)).toBe(1_000_000);
    expect(computeClawback(500_000, 1_000_000, 1_800_000)).toBe(500_000);
  });
});

describe('refundBooking', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    tx.booking.findUnique.mockResolvedValue(BOOKING);
    tx.booking.updateMany.mockResolvedValue({ count: 1 });
    tx.transaction.aggregate.mockResolvedValue({ _sum: { amount: 1_800_000 } });
  });

  it('hoàn 1.200.000 + thu hồi ví gia sư 1.080.000, ghi giao dịch và admin log', async () => {
    const result = await refundBooking({ bookingId: 'b-1', amount: 1_200_000, clawbackFromTutor: true, adminId: 'admin-1' });

    expect(result).toEqual({ booking_id: 'b-1', refund_amount: 1_200_000, clawback_amount: 1_080_000, platform_absorbed: 120_000 });
    expect(tx.wallet.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { user_id: 'student-user' },
      update: expect.objectContaining({ balance: { increment: 1_200_000 } })
    }));
    expect(tx.wallet.upsert).toHaveBeenCalledWith(expect.objectContaining({
      where: { user_id: 'tutor-user' },
      update: expect.objectContaining({ balance: { decrement: 1_080_000 } }),
      create: expect.objectContaining({ balance: -1_080_000 })
    }));
    const descriptions = tx.transaction.create.mock.calls.map((c: any) => c[0].data.description);
    expect(descriptions[0]).toBe('Hoàn tiền khóa học: Toán 12');
    expect(descriptions[0].toLowerCase()).not.toContain('phí'); // ví học viên phải hiện là khoản cộng
    expect(descriptions[1]).toContain('Thu hồi tiền khóa học');
    expect(tx.adminLog.create).toHaveBeenCalledWith(expect.objectContaining({
      data: expect.objectContaining({ action: 'REFUND_BOOKING', target_id: 'b-1' })
    }));
  });

  it('chỉ chuyển trạng thái khi đơn còn confirmed + paid', async () => {
    await refundBooking({ bookingId: 'b-1', amount: 1_000, clawbackFromTutor: false });
    expect(tx.booking.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { booking_id: 'b-1', status: 'confirmed', payment_status: 'paid' },
      data: expect.objectContaining({ status: 'refunded', payment_status: 'refunded' })
    }));
  });

  it('không trừ ví gia sư khi bỏ chọn thu hồi (nền tảng chịu)', async () => {
    const result = await refundBooking({ bookingId: 'b-1', amount: 500_000, clawbackFromTutor: false });
    expect(result.clawback_amount).toBe(0);
    expect(result.platform_absorbed).toBe(500_000);
    expect(tx.wallet.upsert).toHaveBeenCalledTimes(1);
    expect(tx.transaction.create).toHaveBeenCalledTimes(1);
  });

  it('hoàn lần 2 (đơn đã refunded) ➜ báo lỗi, không cộng tiền', async () => {
    tx.booking.updateMany.mockResolvedValue({ count: 0 });
    await expect(refundBooking({ bookingId: 'b-1', amount: 1_000, clawbackFromTutor: true }))
      .rejects.toThrow('đã được hoàn tiền');
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('số tiền vượt quá học phí ➜ báo lỗi', async () => {
    await expect(refundBooking({ bookingId: 'b-1', amount: 2_000_001, clawbackFromTutor: true }))
      .rejects.toThrow('không được vượt quá');
    expect(tx.booking.updateMany).not.toHaveBeenCalled();
  });

  it.each([0, -5, 1.5, NaN])('số tiền không hợp lệ (%s) ➜ báo lỗi', async (amount) => {
    await expect(refundBooking({ bookingId: 'b-1', amount, clawbackFromTutor: true }))
      .rejects.toThrow('số nguyên dương');
    expect(prisma.$transaction).not.toHaveBeenCalled();
  });

  it('booking cũ thiếu log giao dịch của gia sư ➜ suy ra từ total_amount - platform_fee', async () => {
    tx.transaction.aggregate.mockResolvedValue({ _sum: { amount: null } });
    const result = await refundBooking({ bookingId: 'b-1', amount: 1_000_000, clawbackFromTutor: true });
    expect(result.clawback_amount).toBe(900_000);
  });
});

describe('handleUserSuspended', () => {
  it('thu hồi refresh token và chỉ hủy buổi online chưa diễn ra', async () => {
    (prisma.refreshToken.deleteMany as any).mockResolvedValue({ count: 2 });
    (prisma.courseSchedule.updateMany as any).mockResolvedValue({ count: 5 });

    const result = await handleUserSuspended('tutor-user');

    expect(result).toEqual({ revokedTokens: 2, cancelledSessions: 5 });
    const arg = (prisma.courseSchedule.updateMany as any).mock.calls[0][0];
    expect(arg.where.status).toBe('upcoming');
    expect(arg.where.start_time.gt).toBeInstanceOf(Date);
    expect(arg.where.course).toEqual({ type: 'online', tutor: { user_id: 'tutor-user' } });
    expect(arg.data).toEqual({ status: 'cancelled' });
  });
});

describe('tutorRepository.withdrawFunds khi bị khóa', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    (tx as any).user = { findUnique: vi.fn() };
    (tx as any).payout = { create: vi.fn().mockResolvedValue({ payout_id: 'p-1' }) };
    (tx.wallet as any).updateMany = vi.fn().mockResolvedValue({ count: 1 });
  });

  it('gia sư bị khóa ➜ không cho rút, không trừ ví', async () => {
    (tx as any).user.findUnique.mockResolvedValue({ status: 'suspended' });
    await expect(tutorRepository.withdrawFunds('tutor-user', 't-1', 100_000, 'VCB', '123'))
      .rejects.toThrow('đang bị khóa');
    expect((tx.wallet as any).updateMany).not.toHaveBeenCalled();
  });

  it('số dư không đủ (trừ có điều kiện không khớp dòng nào) ➜ báo lỗi', async () => {
    (tx as any).user.findUnique.mockResolvedValue({ status: 'active' });
    (tx.wallet as any).updateMany.mockResolvedValue({ count: 0 });
    await expect(tutorRepository.withdrawFunds('tutor-user', 't-1', 100_000, 'VCB', '123'))
      .rejects.toThrow('Số dư ví không đủ');
    expect((tx as any).payout.create).not.toHaveBeenCalled();
  });

  it('tài khoản active, đủ số dư ➜ tạo lệnh rút', async () => {
    (tx as any).user.findUnique.mockResolvedValue({ status: 'active' });
    const payout = await tutorRepository.withdrawFunds('tutor-user', 't-1', 100_000, 'VCB', '123');
    expect(payout).toEqual({ payout_id: 'p-1' });
    expect((tx.wallet as any).updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { user_id: 'tutor-user', balance: { gte: 100_000 } }
    }));
  });
});

describe('bookingService chặn đăng ký & thanh toán khi đơn đã hoàn tiền hoặc gia sư bị khóa', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    vi.mocked(userRepository.findById).mockResolvedValue({ user_id: 'stu-user', role: 'student' } as never);
    vi.mocked(bookingRepository.findStudentProfileByUserId).mockResolvedValue({ student_id: 'stu-1' } as never);
  });

  it('createBooking chặn đăng ký khóa học của gia sư đang bị khóa (suspended)', async () => {
    vi.mocked(courseRepository.findById).mockResolvedValue({
      course_id: 'c-1',
      status: 'published',
      type: 'online',
      price: 500_000,
      tutor: { user: { status: 'suspended' } }
    } as never);

    await expect(bookingService.createBooking('stu-user', 'c-1'))
      .rejects.toThrow('đang bị khóa');
    expect(bookingRepository.insert).not.toHaveBeenCalled();
  });

  it('payBooking chặn thanh toán lại đơn đã ở trạng thái refunded', async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue({
      booking_id: 'b-refunded',
      student_id: 'stu-1',
      status: 'refunded',
      payment_status: 'refunded',
      total_amount: 500_000,
      course: { type: 'online', status: 'published', tutor: { user: { status: 'active' } } }
    } as never);

    await expect(bookingService.payBooking('stu-user', 'b-refunded'))
      .rejects.toThrow('đã được hoàn tiền');
    expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
  });

  it('payBooking chặn thanh toán đơn chờ trả tiền khi gia sư đã bị khóa (suspended)', async () => {
    vi.mocked(prisma.booking.findUnique).mockResolvedValue({
      booking_id: 'b-unpaid',
      student_id: 'stu-1',
      status: 'pending',
      payment_status: 'unpaid',
      total_amount: 500_000,
      course: { type: 'online', status: 'published', tutor: { user: { status: 'suspended' } } }
    } as never);

    await expect(bookingService.payBooking('stu-user', 'b-unpaid'))
      .rejects.toThrow('đang bị khóa');
    expect(prisma.wallet.findUnique).not.toHaveBeenCalled();
  });
});
