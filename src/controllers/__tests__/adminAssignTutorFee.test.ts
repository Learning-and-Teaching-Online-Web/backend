import { beforeEach, describe, expect, it, vi } from 'vitest';

// Prisma giả lập hoàn toàn: không đụng DB thật
const tx = {
  offlineClassPayment: { updateMany: vi.fn() },
  wallet: { upsert: vi.fn() },
  transaction: { create: vi.fn() },
};

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (arg: unknown) =>
      typeof arg === 'function' ? (arg as (t: typeof tx) => unknown)(tx) : Promise.all(arg as unknown[]),
    ),
    classRequest: { findFirst: vi.fn(), update: vi.fn() },
    tutorProfile: { findUnique: vi.fn() },
    classApplication: { findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn(), create: vi.fn() },
    offlineClassPayment: { findMany: vi.fn(), updateMany: vi.fn(), create: vi.fn() },
    systemConfig: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('../../config/supabase', () => ({ supabaseAdmin: {} }));

import { prisma } from '../../config/prisma';
import { classRequestController } from '../classRequest.controller';

const p = prisma as unknown as Record<string, Record<string, ReturnType<typeof vi.fn>>>;

function mockRes() {
  const res: { statusCode: number; body: any; status: (c: number) => any; json: (b: any) => any } = {
    statusCode: 200,
    body: undefined,
    status(code: number) { res.statusCode = code; return res; },
    json(body: any) { res.body = body; return res; },
  };
  return res;
}

const assign = async (tutorId: string) => {
  const res = mockRes();
  await classRequestController.adminAssignTutor(
    { params: { id: '12345' }, body: { tutor_id: tutorId } } as never,
    res as never,
  );
  return res;
};

beforeEach(() => {
  vi.clearAllMocks();
  p.classRequest.findFirst.mockResolvedValue({
    request_id: 'r1', class_code: '12345', status: 'WAITING_PAYMENT', class_salary: 2_000_000, student: { user_id: 'stu-u' },
  });
  p.tutorProfile.findUnique.mockImplementation(async ({ where }: { where: { tutor_id: string } }) =>
    ({ tutor_id: where.tutor_id, user_id: `${where.tutor_id}-user`, tutor_code: `GS-${where.tutor_id}` }));
  p.classApplication.findFirst.mockResolvedValue(null);
  p.classRequest.update.mockResolvedValue({ request_id: 'r1', status: 'WAITING_PAYMENT' });
  tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 1 });
});

describe('Admin đổi gia sư khi gia sư cũ đã đóng phí nhận lớp', () => {
  it('hoàn 100% phí cho gia sư cũ và tạo nghĩa vụ đóng phí cho gia sư mới', async () => {
    p.offlineClassPayment.findMany.mockResolvedValue([
      { payment_id: 'fee-old', type: 'TUTOR_PLACEMENT_FEE', status: 'PAID', payer_user_id: 'old-user', paid_amount: 300_000 },
    ]);

    const res = await assign('new');

    expect(res.statusCode).toBe(200);
    expect(tx.offlineClassPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payment_id: 'fee-old', status: 'PAID' } }),
    );
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user_id: 'old-user' }, update: expect.objectContaining({ balance: { increment: 300_000 } }) }),
    );
    const created = p.offlineClassPayment.create.mock.calls.map((c) => c[0].data);
    expect(created).toEqual(expect.arrayContaining([
      expect.objectContaining({ type: 'TUTOR_PLACEMENT_FEE', payer_user_id: 'new-user', status: 'PENDING' }),
      expect.objectContaining({ type: 'STUDENT_TUITION', payer_user_id: 'stu-u', status: 'PENDING' }),
    ]));
  });

  it('học viên đã đóng học phí thì không tạo thêm nghĩa vụ học phí', async () => {
    p.offlineClassPayment.findMany.mockResolvedValue([
      { payment_id: 'tuition', type: 'STUDENT_TUITION', status: 'PAID', payer_user_id: 'stu-u', paid_amount: 2_000_000 },
    ]);

    await assign('new');

    const created = p.offlineClassPayment.create.mock.calls.map((c) => c[0].data);
    expect(created).toHaveLength(1);
    expect(created[0]).toMatchObject({ type: 'TUTOR_PLACEMENT_FEE', payer_user_id: 'new-user' });
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });

  it('giao lại đúng gia sư đã đóng phí thì không hoàn và không bắt đóng lại', async () => {
    p.offlineClassPayment.findMany.mockResolvedValue([
      { payment_id: 'fee-same', type: 'TUTOR_PLACEMENT_FEE', status: 'PAID', payer_user_id: 'same-user', paid_amount: 300_000 },
    ]);

    await assign('same');

    expect(tx.wallet.upsert).not.toHaveBeenCalled();
    const created = p.offlineClassPayment.create.mock.calls.map((c) => c[0].data);
    expect(created.some((d) => d.type === 'TUTOR_PLACEMENT_FEE')).toBe(false);
  });
});
