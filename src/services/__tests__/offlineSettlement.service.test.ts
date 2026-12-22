import { beforeEach, describe, expect, it, vi } from 'vitest';

// Mock Prisma: không đụng DB thật. $transaction(fn) chạy callback với tx giả lập.
const tx = {
  offlineClassPayment: { updateMany: vi.fn() },
  refundTicket: { findFirst: vi.fn() },
  wallet: { upsert: vi.fn() },
  transaction: { create: vi.fn() },
};

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: any) => fn(tx)),
    offlineClass: { findMany: vi.fn() },
    user: { findFirst: vi.fn() },
  },
}));

const policyState = { studentCommissionPercent: 15, refundWindowDays: 7 };
vi.mock('../systemConfig.service', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../systemConfig.service')>();
  return {
    ...actual,
    getPolicySettings: vi.fn(async () => ({ ...actual.DEFAULT_POLICY_SETTINGS, ...policyState })),
  };
});

import { prisma } from '../../config/prisma';
import {
  computeDepositSettlement,
  settleExpiredProtectionWindows,
} from '../offlineSettlement.service';

const NOW = new Date('2026-12-21T03:00:00.000Z');

function makeClass(overrides: Record<string, unknown> = {}) {
  return {
    class_id: 'cls-1',
    class_offline_code: 'LOP001',
    status: 'ACTIVE',
    refund_deadline: new Date('2026-12-20T03:00:00.000Z'),
    student: { user_id: 'stu-u1' },
    payments: [
      {
        payment_id: 'pay-stu-1',
        type: 'STUDENT_TUITION',
        status: 'PAID',
        payer_user_id: 'stu-u1',
        required_amount: 2_000_000,
        paid_amount: 2_000_000,
      },
    ],
    ...overrides,
  };
}

const findMany = (prisma as any).offlineClass.findMany as ReturnType<typeof vi.fn>;

describe('offlineSettlement.service — hoàn tiền đặt cọc khi hết thời hạn bảo hộ', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    policyState.studentCommissionPercent = 15;
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 1 });
    tx.refundTicket.findFirst.mockResolvedValue(null);
  });

  it('1. computeDepositSettlement: 2.000.000 với 15% -> giữ 300.000, hoàn 1.700.000', () => {
    expect(computeDepositSettlement(2_000_000, 15)).toEqual({
      paid: 2_000_000,
      commission: 300_000,
      refund: 1_700_000,
    });
    expect(computeDepositSettlement(0, 15)).toEqual({ paid: 0, commission: 0, refund: 0 });
  });

  it('2. Lớp hết hạn bảo hộ, không khiếu nại -> hoàn đúng 85% vào ví học viên và tạo 1 giao dịch hoàn tiền', async () => {
    findMany.mockResolvedValue([makeClass()]);

    const result = await settleExpiredProtectionWindows(NOW);

    expect(result).toEqual({ settled: 1, skipped: 0 });
    expect(tx.offlineClassPayment.updateMany).toHaveBeenCalledWith({
      where: { payment_id: 'pay-stu-1', status: 'PAID' },
      data: expect.objectContaining({
        status: 'PARTIALLY_REFUNDED',
        refunded_amount: 1_700_000,
        penalty_amount: 0,
        refunded_at: NOW,
      }),
    });
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user_id: 'stu-u1' },
        update: expect.objectContaining({ balance: { increment: 1_700_000 } }),
      }),
    );
    expect(tx.transaction.create).toHaveBeenCalledTimes(1);
    const txData = tx.transaction.create.mock.calls[0][0].data;
    expect(txData).toMatchObject({
      user_id: 'stu-u1',
      amount: 1_700_000,
      category: 'refund',
      direction: 'credit',
      status: 'refunded',
    });
    expect(txData.description).toMatch(/^Hoàn 85% học phí tháng đầu/);
  });

  it('3. Truy vấn chỉ lấy lớp ACTIVE, đã quá hạn bảo hộ, không còn khiếu nại PENDING/APPROVED và học phí còn PAID', async () => {
    findMany.mockResolvedValue([]);

    await settleExpiredProtectionWindows(NOW);

    expect(findMany).toHaveBeenCalledWith(
      expect.objectContaining({
        where: {
          status: 'ACTIVE',
          refund_deadline: { lt: NOW },
          refund_tickets: { none: { status: { in: ['PENDING', 'APPROVED'] } } },
          payments: { some: { type: 'STUDENT_TUITION', status: 'PAID' } },
        },
      }),
    );
  });

  it('4. Chạy lần hai (học phí đã không còn PAID, updateMany count = 0) -> không cộng ví lần nữa', async () => {
    findMany.mockResolvedValue([makeClass()]);
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 0 });

    const result = await settleExpiredProtectionWindows(NOW);

    expect(result).toEqual({ settled: 0, skipped: 1 });
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('5. Khiếu nại vừa được gửi giữa lúc quét và lúc chốt -> rollback, không hoàn tiền', async () => {
    findMany.mockResolvedValue([makeClass()]);
    tx.refundTicket.findFirst.mockResolvedValue({ ticket_id: 'tkt-late' });

    const result = await settleExpiredProtectionWindows(NOW);

    expect(result).toEqual({ settled: 0, skipped: 1 });
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });

  it('6. QTV đổi hoa hồng học viên thành 20% -> hoàn 80% (1.600.000)', async () => {
    policyState.studentCommissionPercent = 20;
    findMany.mockResolvedValue([makeClass()]);

    await settleExpiredProtectionWindows(NOW);

    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ update: expect.objectContaining({ balance: { increment: 1_600_000 } }) }),
    );
    expect(tx.transaction.create.mock.calls[0][0].data.description).toMatch(/^Hoàn 80%/);
  });

  it('7. Một lớp lỗi DB thì bỏ qua (rollback, lần sau thử lại), các lớp khác vẫn được hoàn', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    findMany.mockResolvedValue([
      makeClass(),
      makeClass({
        class_id: 'cls-2',
        payments: [{ payment_id: 'pay-stu-2', type: 'STUDENT_TUITION', status: 'PAID', payer_user_id: 'stu-u2', paid_amount: 1_000_000 }],
      }),
    ]);
    tx.wallet.upsert.mockRejectedValueOnce(new Error('db down'));

    const result = await settleExpiredProtectionWindows(NOW);

    expect(result).toEqual({ settled: 1, skipped: 1 });
    expect(tx.wallet.upsert).toHaveBeenLastCalledWith(
      expect.objectContaining({ where: { user_id: 'stu-u2' } }),
    );
    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });
});
