import { beforeEach, describe, expect, it, vi } from 'vitest';

// Prisma giả lập hoàn toàn: không đụng DB thật
const tx = {
  $queryRaw: vi.fn(async () => []),
  booking: { updateMany: vi.fn(), update: vi.fn(), count: vi.fn(async () => 0) },
  wallet: { updateMany: vi.fn(), upsert: vi.fn() },
  transaction: { create: vi.fn() },
  offlineClassPayment: { updateMany: vi.fn() },
};

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (arg: unknown) =>
      typeof arg === 'function' ? (arg as (t: typeof tx) => unknown)(tx) : Promise.all(arg as unknown[]),
    ),
    booking: { findUnique: vi.fn(), update: vi.fn(), count: vi.fn() },
    courseSchedule: { update: vi.fn() },
    tutorProfile: { findUnique: vi.fn(), findFirst: vi.fn() },
    wallet: { upsert: vi.fn(), findUnique: vi.fn(), update: vi.fn() },
    transaction: { create: vi.fn(), findFirst: vi.fn() },
    offlineClassPayment: { findMany: vi.fn(), update: vi.fn() },
    user: { findFirst: vi.fn() },
    courseLesson: { count: vi.fn() },
    systemConfig: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('../../repositories/user.repository', () => ({ userRepository: { findById: vi.fn() } }));
vi.mock('../../repositories/course.repository', () => ({ courseRepository: { findById: vi.fn() } }));
vi.mock('../../repositories/booking.repository', () => ({
  bookingRepository: {
    findStudentProfileByUserId: vi.fn(),
    createStudentProfile: vi.fn(),
    findByStudentIdAndCourse: vi.fn(),
    insert: vi.fn(),
    markScheduleBooked: vi.fn(),
  },
}));

import { prisma } from '../../config/prisma';
import { tutorRepository } from '../../repositories/tutor.repository';
import { bookingService, COURSE_FULL_MESSAGE } from '../booking.service';
import { userRepository } from '../../repositories/user.repository';
import { courseRepository } from '../../repositories/course.repository';
import { bookingRepository } from '../../repositories/booking.repository';
import { repairOrphanedEscrowRefunds } from '../../jobs/escrowExpiration.job';

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;
const bookingRepo = bookingRepository as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.clearAllMocks();
});

describe('S3: gia sư duyệt lượt đặt lớp', () => {
  it('không cộng tiền vào ví khi duyệt', async () => {
    p.booking.findUnique.mockResolvedValue({
      booking_id: 'b1', status: 'pending', total_amount: 1_000_000, schedule_id: null, course: { tutor_id: 't1' },
    });
    p.booking.update.mockResolvedValue({ booking_id: 'b1', status: 'confirmed' });

    await tutorRepository.updateBookingStatus('b1', 'confirmed', 't1');

    expect(p.wallet.upsert).not.toHaveBeenCalled();
    expect(p.transaction.create).not.toHaveBeenCalled();
  });

  it('từ chối gia sư không sở hữu khóa học', async () => {
    p.booking.findUnique.mockResolvedValue({
      booking_id: 'b1', status: 'pending', total_amount: 1_000_000, course: { tutor_id: 'other-tutor' },
    });
    await expect(tutorRepository.updateBookingStatus('b1', 'confirmed', 't1')).rejects.toThrow(/không có quyền/);
    expect(p.booking.update).not.toHaveBeenCalled();
  });

  it('duyệt lại đơn đã duyệt không tăng booked_count lần nữa', async () => {
    p.booking.findUnique.mockResolvedValue({
      booking_id: 'b1', status: 'confirmed', schedule_id: 's1', course: { tutor_id: 't1' },
    });
    await tutorRepository.updateBookingStatus('b1', 'confirmed', 't1');
    expect(p.booking.update).not.toHaveBeenCalled();
    expect(p.courseSchedule.update).not.toHaveBeenCalled();
  });
});

describe('S4: job quét bù hoàn tiền', () => {
  const refundedStudentPayment = {
    payment_id: 'pay-1',
    type: 'STUDENT_TUITION',
    status: 'REFUNDED',
    payer_user_id: 'stu-u1',
    paid_amount: 4_000_000,
    refunded_amount: 4_000_000,
    paid_at: new Date('2026-08-01T00:00:00Z'),
    refunded_at: new Date('2026-08-20T09:00:00Z'),
    offline_class: { class_offline_code: 'OFF123' },
    class_request: { class_code: '88682', student: { user_id: 'stu-u1' } },
  };

  it('không hoàn lần 2 khi đã hoàn qua yêu cầu hủy lớp (mô tả khác)', async () => {
    p.offlineClassPayment.findMany.mockResolvedValueOnce([refundedStudentPayment]).mockResolvedValueOnce([]);
    // Giao dịch hoàn tiền từ RefundTicket: mô tả "Hoàn tiền hủy lớp Offline (Mã lớp gốc: OFF123)"
    p.transaction.findFirst.mockResolvedValue({ transaction_id: 'tx-ticket' });

    await repairOrphanedEscrowRefunds();

    const where = p.transaction.findFirst.mock.calls[0][0].where;
    // Điều kiện tìm phải nhận ra cả mã lớp offline và thời điểm refunded_at, không chỉ mô tả "Hoàn tiền 100% học phí"
    expect(JSON.stringify(where)).toContain('OFF123');
    expect(JSON.stringify(where)).not.toContain('Hoàn tiền 100% học phí');
    expect(p.wallet.upsert).not.toHaveBeenCalled();
    expect(p.transaction.create).not.toHaveBeenCalled();
  });

  it('vẫn hoàn bù khi thật sự chưa có giao dịch hoàn tiền', async () => {
    p.offlineClassPayment.findMany.mockResolvedValueOnce([refundedStudentPayment]).mockResolvedValueOnce([]);
    p.transaction.findFirst.mockResolvedValue(null);
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 1 });

    await repairOrphanedEscrowRefunds();

    expect(prisma.$transaction).toHaveBeenCalledTimes(1);
    // Khóa theo đúng trạng thái + refunded_at đã đọc
    expect(tx.offlineClassPayment.updateMany).toHaveBeenCalledWith(expect.objectContaining({
      where: { payment_id: 'pay-1', status: 'REFUNDED', refunded_at: refundedStudentPayment.refunded_at },
    }));
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user_id: 'stu-u1' }, update: expect.objectContaining({ balance: { increment: 4_000_000 } }) }),
    );
  });
});

describe('Q1 / Q8: đăng ký khóa học', () => {
  const baseCourse = {
    course_id: 'c1',
    status: 'published',
    type: 'online',
    price: 500_000,
    max_students: 1,
    tutor: { user: { status: 'active' } },
    schedules: [{ schedule_id: 's1', booked_count: 0, max_slot: 1, status: 'upcoming' }],
  };

  beforeEach(() => {
    (userRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue({ role: 'student' });
    bookingRepo.findStudentProfileByUserId.mockResolvedValue({ student_id: 'st1' });
    bookingRepo.findByStudentIdAndCourse.mockResolvedValue(null);
    bookingRepo.insert.mockResolvedValue({ booking_id: 'b-new' });
  });

  it('không đánh dấu buổi học là "completed" khi đăng ký', async () => {
    (courseRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(baseCourse);
    p.booking.count.mockResolvedValue(0);
    await bookingService.createBooking('u1', 'c1', 's1');
    expect(bookingRepo.markScheduleBooked).not.toHaveBeenCalled();
  });

  it('từ chối lịch học không thuộc khóa học', async () => {
    (courseRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(baseCourse);
    p.booking.count.mockResolvedValue(0);
    await expect(bookingService.createBooking('u1', 'c1', 'schedule-of-other-course')).rejects.toThrow(
      'Lịch học không thuộc khóa học này',
    );
    expect(bookingRepo.insert).not.toHaveBeenCalled();
  });

  it('từ chối khi khóa học đã đủ sĩ số (đếm lượt đã thanh toán)', async () => {
    (courseRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue(baseCourse);
    p.booking.count.mockResolvedValue(1);
    await expect(bookingService.createBooking('u1', 'c1')).rejects.toThrow(COURSE_FULL_MESSAGE);
    expect(p.booking.count).toHaveBeenCalledWith({
      where: { course_id: 'c1', payment_status: 'paid', status: { notIn: ['cancelled', 'refunded'] } },
    });
  });

  it('khóa video không giới hạn sĩ số', async () => {
    (courseRepository.findById as ReturnType<typeof vi.fn>).mockResolvedValue({
      ...baseCourse, type: 'video', schedules: [], lessons: [{ approval_status: 'approved' }],
    });
    p.booking.count.mockResolvedValue(100);
    await expect(bookingService.createBooking('u1', 'c1')).resolves.toEqual({ booking_id: 'b-new' });
  });
});

describe('Q3: thanh toán khóa học bằng ví', () => {
  beforeEach(() => {
    p.booking.findUnique.mockResolvedValue({
      booking_id: 'b1', student_id: 'st1', course_id: 'c1', status: 'pending', payment_status: 'unpaid',
      total_amount: 1_000_000,
      course: { course_id: 'c1', title: 'Toán', type: 'offline', status: 'published', max_students: 5, tutor: { user_id: 'tutor-u', user: { status: 'active' } } },
    });
    bookingRepo.findStudentProfileByUserId.mockResolvedValue({ student_id: 'st1' });
    p.wallet.findUnique.mockResolvedValue({ balance: 1_000_000 });
    p.booking.count.mockResolvedValue(0);
    tx.booking.updateMany.mockResolvedValue({ count: 1 });
    tx.booking.update.mockResolvedValue({ booking_id: 'b1', status: 'confirmed' });
  });

  it('trừ ví có điều kiện số dư trong transaction; số dư không đủ thì không cộng tiền gia sư', async () => {
    tx.wallet.updateMany.mockResolvedValue({ count: 0 }); // yêu cầu đồng thời khác đã trừ trước
    await expect(bookingService.payBooking('stu-u', 'b1')).rejects.toThrow(/Số dư ví học viên không đủ/);
    expect(tx.wallet.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user_id: 'stu-u', balance: { gte: 1_000_000 } } }),
    );
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });

  it('đơn đã được yêu cầu khác thanh toán thì không trừ tiền lần 2', async () => {
    tx.booking.updateMany.mockResolvedValue({ count: 0 });
    await expect(bookingService.payBooking('stu-u', 'b1')).rejects.toThrow(/đã được thanh toán/);
    expect(tx.wallet.updateMany).not.toHaveBeenCalled();
  });
});
