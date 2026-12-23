import { afterEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../config/prisma';
import * as systemConfigService from '../systemConfig.service';
import { bookingService } from '../booking.service';
import { paymentService } from '../payment.service';

// Q8: khóa học đã đủ sĩ số khi tiền ZaloPay về ➜ hủy đơn, tự hoàn 100% vào ví người trả sau.
// Mọi lệnh Prisma đều được giả lập (spy), không đụng database thật.
describe('Q8: kiểm tra sĩ số khi ZaloPay báo thanh toán thành công', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  function setup(paidSeats: number) {
    vi.spyOn(prisma.transaction, 'findUnique').mockResolvedValue({
      transaction_id: 'tx-zp-1',
      user_id: 'student-late',
      booking_id: 'bk-late',
      amount: 1_000_000,
      status: 'pending',
      zalopay_order_id: '261223_000001',
      zalopay_trans_id: null,
      zalopay_callback_data: { purpose: 'course_booking', bookingId: 'bk-late', courseId: 'course-1on1' },
      booking: {
        booking_id: 'bk-late',
        course_id: 'course-1on1',
        course: { course_id: 'course-1on1', title: 'Toán 1-1', type: 'online', max_students: 1, tutor: { user_id: 'tutor-u' } },
      },
    } as never);
    vi.spyOn(systemConfigService, 'getPolicySettings').mockResolvedValue({
      ...systemConfigService.DEFAULT_POLICY_SETTINGS,
      platformFeePercent: 10,
    });

    const tx = {
      $queryRaw: vi.fn().mockResolvedValue([]),
      transaction: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), create: vi.fn().mockResolvedValue({}), update: vi.fn().mockResolvedValue({}) },
      booking: { updateMany: vi.fn().mockResolvedValue({ count: 1 }), count: vi.fn().mockResolvedValue(paidSeats) },
      wallet: { upsert: vi.fn().mockResolvedValue({ balance: 1_000_000 }), findUnique: vi.fn().mockResolvedValue({ balance: 0 }) },
    };
    vi.spyOn(prisma, '$transaction').mockImplementation((async (cb: (t: unknown) => Promise<unknown>) => cb(tx)) as never);
    const genSessions = vi.spyOn(bookingService, 'generateClassSessionsForBooking').mockResolvedValue(undefined);
    return { tx, genSessions };
  }

  const finalize = () =>
    paymentService.finalizeZaloPaySuccess({ transactionId: 'tx-zp-1', zpTransId: '1', gatewayPayload: {} as never, source: 'query' });

  it('khóa đã đủ chỗ: khóa dòng khóa học, hủy đơn, hoàn 100% vào ví học viên, không cộng ví gia sư', async () => {
    const { tx, genSessions } = setup(1);

    const result = await finalize();

    expect(result.autoRefundedToWallet).toBe(true);
    expect(tx.$queryRaw).toHaveBeenCalledTimes(1);
    expect(tx.booking.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ status: 'cancelled' }) }),
    );
    expect(tx.wallet.upsert).toHaveBeenCalledTimes(1);
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user_id: 'student-late' }, update: expect.objectContaining({ balance: { increment: 1_000_000 } }) }),
    );
    expect(tx.transaction.create).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ category: 'refund', description: expect.stringContaining('đủ số lượng học viên') }) }),
    );
    expect(genSessions).not.toHaveBeenCalled();
  });

  it('khóa còn chỗ: xác nhận đơn và cộng ví gia sư như bình thường', async () => {
    const { tx } = setup(0);

    const result = await finalize();

    expect(result.autoRefundedToWallet).toBe(false);
    expect(tx.booking.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ data: expect.objectContaining({ payment_status: 'paid', status: 'confirmed' }) }),
    );
    expect(tx.wallet.upsert).toHaveBeenCalledWith(expect.objectContaining({ where: { user_id: 'tutor-u' } }));
  });
});
