import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockTx, mockTransaction } = vi.hoisted(() => {
  const tx = {
    payout: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    tutorProfile: {
      findUnique: vi.fn(),
    },
    wallet: {
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
    booking: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    courseSchedule: {
      update: vi.fn(),
    },
    transaction: {
      create: vi.fn(),
    },
  };

  return {
    mockTx: tx,
    mockTransaction: vi.fn(async (cb: (client: typeof tx) => Promise<unknown>) => cb(tx)),
  };
});

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: mockTransaction,
    systemConfig: {
      findMany: vi.fn().mockResolvedValue([]),
    },
  },
}));

vi.mock('../../config/supabase', () => ({
  supabaseAdmin: {
    storage: {
      createBucket: vi.fn(),
      from: vi.fn(),
    },
  },
}));

import { adminRepository } from '../admin.repository';
import { tutorRepository } from '../tutor.repository';

describe('Financial atomic guards against double-click races', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('adminRepository.updatePayoutStatus không hoàn/trừ ví khi payout đã bị claim bởi request khác', async () => {
    mockTx.payout.findUnique.mockResolvedValue({
      payout_id: 'po-1',
      tutor_id: 'tutor-1',
      amount: 500000,
      status: 'pending',
    });
    // Request song song thứ 2 nhận count = 0 vì request 1 đã đổi status khỏi pending
    mockTx.payout.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      adminRepository.updatePayoutStatus('po-1', 'failed', 'admin-1'),
    ).rejects.toThrow('Yêu cầu rút tiền này đã được xử lý trước đó.');

    expect(mockTx.wallet.updateMany).not.toHaveBeenCalled();
  });

  it('tutorRepository.updateBookingStatus không cộng ví gia sư lần 2 khi booking không còn pending', async () => {
    mockTx.booking.findUnique.mockResolvedValue({
      booking_id: 'bk-1',
      status: 'confirmed',
      total_amount: 1000000,
      schedule_id: 'sch-1',
      course: { tutor_id: 'tutor-1' },
    });
    mockTx.booking.updateMany.mockResolvedValue({ count: 0 });

    await expect(
      tutorRepository.updateBookingStatus('bk-1', 'confirmed'),
    ).rejects.toThrow('Yêu cầu đặt lớp này đã được xử lý trước đó.');

    expect(mockTx.wallet.upsert).not.toHaveBeenCalled();
    expect(mockTx.transaction.create).not.toHaveBeenCalled();
  });
});
