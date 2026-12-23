import { beforeEach, describe, expect, it, vi } from 'vitest';

const {
  mockFindMany,
  mockTxFindFirst,
  mockTransaction,
  mockTxClient,
} = vi.hoisted(() => {
  const txClient = {
    offlineClassPayment: {
      updateMany: vi.fn(),
    },
    wallet: {
      upsert: vi.fn(),
    },
    transaction: {
      findFirst: vi.fn(),
      create: vi.fn(),
    },
  };

  return {
    mockFindMany: vi.fn(),
    mockTxFindFirst: vi.fn(),
    mockTxClient: txClient,
    mockTransaction: vi.fn(async (cb: (tx: typeof txClient) => Promise<unknown>) => cb(txClient)),
  };
});

vi.mock('../../config/prisma', () => ({
  prisma: {
    offlineClassPayment: {
      findMany: mockFindMany,
    },
    transaction: {
      findFirst: mockTxFindFirst,
    },
    $transaction: mockTransaction,
  },
}));

import { repairOrphanedEscrowRefunds } from '../escrowExpiration.job';

describe('escrowExpiration.job — repairOrphanedEscrowRefunds', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('chỉ truy vấn các payment có class_id = null và class_request_id != null để không hoàn tiền lần 2 cho OfflineClass đã hủy qua RefundTicket', async () => {
    mockFindMany.mockResolvedValue([]);

    await repairOrphanedEscrowRefunds();

    expect(mockFindMany).toHaveBeenCalledTimes(2);
    expect(mockFindMany).toHaveBeenNthCalledWith(
      1,
      expect.objectContaining({
        where: expect.objectContaining({
          type: 'STUDENT_TUITION',
          class_id: null,
          class_request_id: { not: null },
        }),
      }),
    );
    expect(mockFindMany).toHaveBeenNthCalledWith(
      2,
      expect.objectContaining({
        where: expect.objectContaining({
          type: 'TUTOR_PLACEMENT_FEE',
          class_id: null,
          class_request_id: { not: null },
        }),
      }),
    );
    expect(mockTransaction).not.toHaveBeenCalled();
  });

  it('phòng thủ kép: bỏ qua hoàn tiền bù nếu payment đã có class_id (thuộc OfflineClass)', async () => {
    mockFindMany
      .mockResolvedValueOnce([
        {
          payment_id: 'afeb21a2-0000-0000-0000-000000000001',
          class_id: 'offline-class-80772',
          class_request_id: null,
          payer_user_id: 'student-user-1',
          type: 'STUDENT_TUITION',
          status: 'REFUNDED',
          refunded_amount: 3_000_000,
          paid_amount: 3_000_000,
          required_amount: 3_000_000,
        },
      ])
      .mockResolvedValueOnce([
        {
          payment_id: 'bfeb21a2-0000-0000-0000-000000000002',
          class_id: 'offline-class-80772',
          class_request_id: null,
          payer_user_id: 'tutor-user-1',
          type: 'TUTOR_PLACEMENT_FEE',
          status: 'REFUNDED',
          refunded_amount: 1_050_000,
          paid_amount: 1_050_000,
          required_amount: 1_050_000,
        },
      ]);

    await repairOrphanedEscrowRefunds();

    expect(mockTransaction).not.toHaveBeenCalled();
    expect(mockTxClient.wallet.upsert).not.toHaveBeenCalled();
  });

  it('kiểm tra lại giao dịch hoàn tiền bên trong transaction để không cộng ví 2 lần với payment đang ở trạng thái REFUNDED', async () => {
    mockFindMany
      .mockResolvedValueOnce([
        {
          payment_id: 'cfeb21a2-0000-0000-0000-000000000003',
          class_id: null,
          class_request_id: 'req-123',
          payer_user_id: 'student-user-1',
          type: 'STUDENT_TUITION',
          status: 'REFUNDED',
          refunded_amount: 2_000_000,
          paid_amount: 2_000_000,
          required_amount: 2_000_000,
          class_request: { class_code: '99112' },
        },
      ])
      .mockResolvedValueOnce([]);
    mockTxFindFirst.mockResolvedValueOnce(null);
    mockTxClient.offlineClassPayment.updateMany.mockResolvedValueOnce({ count: 1 });
    // Bên trong tx đã thấy giao dịch hoàn tiền vừa được lượt chạy khác ghi trước đó
    mockTxClient.transaction.findFirst.mockResolvedValueOnce({ transaction_id: 'tx-existing' });

    await repairOrphanedEscrowRefunds();

    expect(mockTransaction).toHaveBeenCalledTimes(1);
    expect(mockTxClient.wallet.upsert).not.toHaveBeenCalled();
    expect(mockTxClient.transaction.create).not.toHaveBeenCalled();
  });
});
