import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { prisma } from '../../config/prisma';
import { env } from '../../config/env';
import { bookingRepository } from '../../repositories/booking.repository';
import { bookingService } from '../booking.service';
import * as systemConfigService from '../systemConfig.service';
import { PaymentError, paymentService } from '../payment.service';
import { computeHmacSha256 } from '../../utils/zalopay.util';

describe('payment.service (ZaloPay Sandbox v2)', () => {
  const originalKey1 = env.zalopayKey1;
  const originalKey2 = env.zalopayKey2;
  const originalAppId = env.zalopayAppId;

  beforeEach(() => {
    vi.clearAllMocks();
    env.zalopayAppId = 2553;
    env.zalopayKey1 = 'PcY4iZIKFCIdgZvA6ueMcMHHUbRLYjPL';
    env.zalopayKey2 = 'kLtgPl8YESDmyABkQgeZByOUJsbcpNI2';
  });

  afterEach(() => {
    vi.restoreAllMocks();
    env.zalopayAppId = originalAppId;
    env.zalopayKey1 = originalKey1;
    env.zalopayKey2 = originalKey2;
  });

  it('1. getPaymentConfig trả đúng cấu hình cổng ZaloPay và Mock', () => {
    const cfg = paymentService.getPaymentConfig();
    expect(cfg.zalopayEnabled).toBe(true);
    expect(cfg.minAmount).toBe(1000);
    expect(cfg.maxAmount).toBe(100_000_000);
  });

  it('2. Happy Path: createZaloPayOrder nạp ví học viên tạo transaction pending và trả orderUrl', async () => {
    const createTxSpy = vi.spyOn(prisma.transaction, 'create').mockResolvedValue({
      transaction_id: 'tx-wallet-001',
      user_id: 'student-user-1',
      amount: 200000,
      status: 'pending',
    } as never);

    const fetchMock = vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        return_code: 1,
        return_message: 'Giao dịch thành công',
        order_url: 'https://sbgateway.zalopay.vn/openinapp?order=abc',
        zp_trans_token: 'token-xyz',
      }),
    } as Response);

    const result = await paymentService.createZaloPayOrder('student-user-1', 'student', {
      purpose: 'wallet_deposit',
      amount: 200000,
    });

    expect(createTxSpy).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.transactionId).toBe('tx-wallet-001');
    expect(result.orderUrl).toBe('https://sbgateway.zalopay.vn/openinapp?order=abc');
    expect(result.amount).toBe(200000);
    expect(result.purpose).toBe('wallet_deposit');
  });

  it('3. Edge Case: createZaloPayOrder chặn số tiền dưới 1.000đ và chặn Admin nạp ví', async () => {
    await expect(
      paymentService.createZaloPayOrder('student-user-1', 'student', {
        purpose: 'wallet_deposit',
        amount: 500,
      })
    ).rejects.toMatchObject({ statusCode: 400 });

    await expect(
      paymentService.createZaloPayOrder('admin-user-1', 'admin', {
        purpose: 'wallet_deposit',
        amount: 100000,
      })
    ).rejects.toMatchObject({ statusCode: 403 });
  });

  it('4. Edge Case: createZaloPayOrder mua khóa học chặn nếu booking đã thanh toán hoặc không đúng chủ sở hữu', async () => {
    vi.spyOn(prisma.booking, 'findUnique').mockResolvedValue({
      booking_id: 'bk-1',
      student_id: 'student-profile-owner',
      course_id: 'course-1',
      payment_status: 'unpaid',
      status: 'pending',
      total_amount: 500000,
      course: { course_id: 'course-1', title: 'Toán 12', type: 'online', status: 'published' },
    } as never);

    vi.spyOn(bookingRepository, 'findStudentProfileByUserId').mockResolvedValue({
      student_id: 'student-profile-other',
    } as never);

    await expect(
      paymentService.createZaloPayOrder('other-user', 'student', {
        purpose: 'course_booking',
        bookingId: 'bk-1',
      })
    ).rejects.toMatchObject({ statusCode: 403 });

    vi.spyOn(prisma.booking, 'findUnique').mockResolvedValue({
      booking_id: 'bk-1',
      student_id: 'student-profile-owner',
      course_id: 'course-1',
      payment_status: 'paid',
      status: 'confirmed',
      total_amount: 500000,
      course: { course_id: 'course-1', title: 'Toán 12', type: 'online', status: 'published' },
    } as never);

    vi.spyOn(bookingRepository, 'findStudentProfileByUserId').mockResolvedValue({
      student_id: 'student-profile-owner',
    } as never);

    await expect(
      paymentService.createZaloPayOrder('owner-user', 'student', {
        purpose: 'course_booking',
        bookingId: 'bk-1',
      })
    ).rejects.toMatchObject({ statusCode: 400 });
  });

  it('5. Edge Case: khi ZaloPay trả return_code != 1, transaction được đánh dấu failed', async () => {
    vi.spyOn(prisma.transaction, 'create').mockResolvedValue({
      transaction_id: 'tx-fail-1',
    } as never);
    const updateSpy = vi.spyOn(prisma.transaction, 'update').mockResolvedValue({} as never);
    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        return_code: 2,
        return_message: 'Giao dịch thất bại',
        sub_return_message: 'Invalid app_trans_id',
      }),
    } as Response);

    await expect(
      paymentService.createZaloPayOrder('student-1', 'student', {
        purpose: 'wallet_deposit',
        amount: 100000,
      })
    ).rejects.toBeInstanceOf(PaymentError);

    expect(updateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { transaction_id: 'tx-fail-1' },
        data: expect.objectContaining({ status: 'failed' }),
      })
    );
  });

  it('6. handleZaloPayCallback từ chối MAC không hợp lệ (return_code = -1)', async () => {
    const res = await paymentService.handleZaloPayCallback({
      data: JSON.stringify({ app_trans_id: '261218_111111' }),
      mac: 'invalid_mac_signature',
    });

    expect(res).toEqual({
      return_code: -1,
      return_message: 'mac not equal',
    });
  });

  it('7. Happy Path + Idempotency: handleZaloPayCallback hợp lệ cộng tiền ví đúng 1 lần', async () => {
    const callbackDataStr = JSON.stringify({
      app_id: 2553,
      app_trans_id: '261218_888888',
      app_time: 1700000000000,
      app_user: 'user1',
      amount: 300000,
      embed_data: '{}',
      item: '[]',
      zp_trans_id: 261218000999,
      server_time: 1700000010000,
      channel: 38,
    });
    const validMac = computeHmacSha256(callbackDataStr, env.zalopayKey2);

    vi.spyOn(prisma.transaction, 'findFirst').mockResolvedValue({
      transaction_id: 'tx-cb-1',
      user_id: 'user-1',
      booking_id: null,
      amount: 300000,
      status: 'pending',
    } as never);

    vi.spyOn(prisma.transaction, 'findUnique').mockResolvedValue({
      transaction_id: 'tx-cb-1',
      user_id: 'user-1',
      booking_id: null,
      amount: 300000,
      status: 'pending',
      zalopay_trans_id: null,
      zalopay_callback_data: { purpose: 'wallet_deposit' },
      booking: null,
    } as never);

    const walletUpsertMock = vi.fn().mockResolvedValue({ balance: 500000 });
    const txUpdateManyMock = vi
      .fn()
      .mockResolvedValueOnce({ count: 1 }) // lần 1: claim thành công
      .mockResolvedValueOnce({ count: 0 }); // lần 2: đã xử lý -> idempotent

    const walletFindUniqueMock = vi.fn().mockResolvedValue({ balance: 500000 });

    vi.spyOn(prisma, '$transaction').mockImplementation((async (callback: (tx: unknown) => Promise<unknown>) => {
      return await callback({
        transaction: { updateMany: txUpdateManyMock },
        wallet: { upsert: walletUpsertMock, findUnique: walletFindUniqueMock },
      });
    }) as never);

    const first = await paymentService.handleZaloPayCallback({
      data: callbackDataStr,
      mac: validMac,
    });
    const second = await paymentService.handleZaloPayCallback({
      data: callbackDataStr,
      mac: validMac,
    });

    expect(first).toEqual({ return_code: 1, return_message: 'success' });
    expect(second).toEqual({ return_code: 1, return_message: 'success' });
    expect(walletUpsertMock).toHaveBeenCalledTimes(1);
  });

  it('8. Happy Path: verifyAndSyncZaloPayOrder query return_code=1 xác nhận khóa học và cộng ví gia sư', async () => {
    vi.spyOn(prisma.transaction, 'findFirst').mockResolvedValue({
      transaction_id: 'tx-course-1',
      user_id: 'student-user-1',
      booking_id: 'bk-100',
      amount: 1000000,
      status: 'pending',
      zalopay_order_id: '261218_555555',
      zalopay_trans_id: null,
      zalopay_callback_data: { purpose: 'course_booking', bookingId: 'bk-100', courseId: 'course-100' },
      booking: { course_id: 'course-100' },
    } as never);

    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        return_code: 1,
        return_message: 'Giao dịch thành công',
        zp_trans_id: 261218001234,
        amount: 1000000,
      }),
    } as Response);

    vi.spyOn(prisma.transaction, 'findUnique').mockResolvedValue({
      transaction_id: 'tx-course-1',
      user_id: 'student-user-1',
      booking_id: 'bk-100',
      amount: 1000000,
      status: 'pending',
      zalopay_order_id: '261218_555555',
      zalopay_trans_id: null,
      zalopay_callback_data: { purpose: 'course_booking', bookingId: 'bk-100', courseId: 'course-100' },
      booking: {
        booking_id: 'bk-100',
        course_id: 'course-100',
        course: {
          title: 'Vật Lý 12',
          type: 'online',
          tutor: { user_id: 'tutor-user-99' },
        },
      },
    } as never);

    vi.spyOn(systemConfigService, 'getPolicySettings').mockResolvedValue({
      ...systemConfigService.DEFAULT_POLICY_SETTINGS,
      platformFeePercent: 10,
    });

    const bookingUpdateManyMock = vi.fn().mockResolvedValue({ count: 1 });
    const walletUpsertMock = vi.fn().mockResolvedValue({ balance: 900000 });
    const txCreateMock = vi.fn().mockResolvedValue({});
    const walletFindUniqueMock = vi.fn().mockResolvedValue({ balance: 0 });

    vi.spyOn(prisma, '$transaction').mockImplementation((async (callback: (tx: unknown) => Promise<unknown>) => {
      return await callback({
        transaction: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          create: txCreateMock,
        },
        booking: { updateMany: bookingUpdateManyMock },
        wallet: { upsert: walletUpsertMock, findUnique: walletFindUniqueMock },
      });
    }) as never);

    const genSessionsSpy = vi
      .spyOn(bookingService, 'generateClassSessionsForBooking')
      .mockResolvedValue(undefined);

    const verified = await paymentService.verifyAndSyncZaloPayOrder('student-user-1', '261218_555555');

    expect(verified.status).toBe('success');
    expect(verified.purpose).toBe('course_booking');
    expect(verified.courseId).toBe('course-100');
    expect(bookingUpdateManyMock).toHaveBeenCalledTimes(1);
    expect(walletUpsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user_id: 'tutor-user-99' },
        update: expect.objectContaining({ balance: { increment: 900000 } }),
      })
    );
    expect(genSessionsSpy).toHaveBeenCalledWith('bk-100');
  });

  it('9. Edge Case: verifyAndSyncZaloPayOrder chặn người dùng khác truy vấn (403) và đánh dấu failed khi ZaloPay trả return_code=2', async () => {
    vi.spyOn(prisma.transaction, 'findFirst').mockResolvedValue({
      transaction_id: 'tx-other',
      user_id: 'owner-user',
      booking_id: null,
      amount: 100000,
      status: 'pending',
      zalopay_order_id: '261218_777777',
      zalopay_callback_data: { purpose: 'wallet_deposit' },
      booking: null,
    } as never);

    await expect(
      paymentService.verifyAndSyncZaloPayOrder('intruder-user', '261218_777777')
    ).rejects.toMatchObject({ statusCode: 403 });

    vi.spyOn(globalThis, 'fetch').mockResolvedValue({
      ok: true,
      json: async () => ({
        return_code: 2,
        return_message: 'Giao dịch đã bị hủy',
      }),
    } as Response);
    const updateManySpy = vi.spyOn(prisma.transaction, 'updateMany').mockResolvedValue({ count: 1 } as never);

    const failedRes = await paymentService.verifyAndSyncZaloPayOrder('owner-user', '261218_777777');
    expect(failedRes.status).toBe('failed');
    expect(updateManySpy).toHaveBeenCalledTimes(1);
  });
});
