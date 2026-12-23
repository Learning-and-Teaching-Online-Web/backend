import { beforeEach, describe, expect, it, vi } from 'vitest';

// Prisma giả lập hoàn toàn: không đụng DB thật
const tx = {
  payout: { findUnique: vi.fn(), updateMany: vi.fn() },
  tutorProfile: { findUnique: vi.fn() },
  wallet: { findUnique: vi.fn(), update: vi.fn() },
};

vi.mock('../../config/prisma', () => ({
  prisma: { $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)) },
}));

import { adminRepository } from '../admin.repository';

function setup(currentStatus: string) {
  tx.payout.findUnique
    .mockResolvedValueOnce({ payout_id: 'po1', tutor_id: 't1', amount: 500_000, status: currentStatus })
    .mockResolvedValueOnce({ payout_id: 'po1', status: 'done' });
  tx.tutorProfile.findUnique.mockResolvedValue({ tutor_id: 't1', user_id: 'tutor-u' });
  tx.wallet.findUnique.mockResolvedValue({ balance: 0, frozen_balance: 500_000 });
  tx.payout.updateMany.mockResolvedValue({ count: 1 });
}

beforeEach(() => {
  vi.resetAllMocks();
});

describe('Admin xử lý yêu cầu rút tiền', () => {
  it('yêu cầu đang "processing" hoàn tất được (trừ tiền tạm giữ)', async () => {
    setup('processing');
    await adminRepository.updatePayoutStatus('po1', 'completed' as never, 'adm');
    expect(tx.payout.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payout_id: 'po1', status: 'processing' }, data: expect.objectContaining({ status: 'completed' }) }),
    );
    expect(tx.wallet.update).toHaveBeenCalledWith({
      where: { user_id: 'tutor-u' },
      data: { frozen_balance: { decrement: 500_000 } },
    });
  });

  it('yêu cầu đang "processing" chuyển thất bại thì trả tiền về số dư', async () => {
    setup('processing');
    await adminRepository.updatePayoutStatus('po1', 'failed' as never, 'adm');
    expect(tx.wallet.update).toHaveBeenCalledWith({
      where: { user_id: 'tutor-u' },
      data: { frozen_balance: { decrement: 500_000 }, balance: { increment: 500_000 } },
    });
  });

  it('chuyển pending ➜ processing không đụng ví', async () => {
    setup('pending');
    await adminRepository.updatePayoutStatus('po1', 'processing' as never, 'adm');
    expect(tx.payout.updateMany).toHaveBeenCalledTimes(1);
    expect(tx.wallet.update).not.toHaveBeenCalled();
  });

  it('Admin khác vừa xử lý (khóa thất bại) ➜ báo lỗi, không trừ tiền tạm giữ', async () => {
    setup('pending');
    tx.payout.updateMany.mockResolvedValue({ count: 0 });
    await expect(adminRepository.updatePayoutStatus('po1', 'completed' as never, 'adm')).rejects.toThrow(/vừa được xử lý/);
    expect(tx.wallet.update).not.toHaveBeenCalled();
  });

  it('yêu cầu đã hoàn tất không xử lý lại được', async () => {
    setup('completed');
    await expect(adminRepository.updatePayoutStatus('po1', 'failed' as never, 'adm')).rejects.toThrow(/đã được xử lý/);
    expect(tx.wallet.update).not.toHaveBeenCalled();
  });
});
