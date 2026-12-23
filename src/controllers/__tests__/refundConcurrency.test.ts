import { beforeEach, describe, expect, it, vi } from 'vitest';

// Prisma giả lập hoàn toàn: không đụng DB thật. Transaction dạng callback chạy với `tx` giả lập.
const tx = {
  offlineClassPayment: { updateMany: vi.fn() },
  refundTicket: { updateMany: vi.fn(), findUnique: vi.fn() },
  offlineClass: { updateMany: vi.fn() },
  wallet: { upsert: vi.fn() },
  transaction: { create: vi.fn() },
};

vi.mock('../../config/prisma', () => ({
  prisma: {
    $transaction: vi.fn(async (fn: (t: typeof tx) => unknown) => fn(tx)),
    classRequest: { findUnique: vi.fn(), findFirst: vi.fn(), updateMany: vi.fn(), update: vi.fn() },
    classApplication: { findFirst: vi.fn(), updateMany: vi.fn() },
    offlineClassPayment: { update: vi.fn(), updateMany: vi.fn(), findMany: vi.fn() },
    studentProfile: { findUnique: vi.fn() },
    tutorProfile: { findFirst: vi.fn() },
    refundTicket: { findUnique: vi.fn(), update: vi.fn(), updateMany: vi.fn() },
    wallet: { upsert: vi.fn() },
    transaction: { create: vi.fn(), findFirst: vi.fn() },
    user: { findFirst: vi.fn() },
    systemConfig: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('../../config/supabase', () => ({ supabaseAdmin: {} }));

import { prisma } from '../../config/prisma';
import { classRequestController, refundEscrowPaymentOnce, resolveEscrowExpiration } from '../classRequest.controller';
import { refundTicketController } from '../refundTicket.controller';
import { repairOrphanedEscrowRefunds } from '../../jobs/escrowExpiration.job';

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

beforeEach(() => {
  vi.clearAllMocks();
});

describe('refundEscrowPaymentOnce', () => {
  const params = { paymentId: 'pay-1', userId: 'u1', amount: 500_000, description: 'Hoàn', logTag: 'test' };

  it('hoàn tiền khi khoản tiền vẫn PAID', async () => {
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 1 });
    await expect(refundEscrowPaymentOnce(params)).resolves.toBe(true);
    expect(tx.offlineClassPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payment_id: 'pay-1', status: 'PAID' } }),
    );
    expect(tx.wallet.upsert).toHaveBeenCalledTimes(1);
  });

  it('không cộng ví khi luồng khác đã hoàn khoản này', async () => {
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 0 });
    await expect(refundEscrowPaymentOnce(params)).resolves.toBe(false);
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
    expect(tx.transaction.create).not.toHaveBeenCalled();
  });
});

describe('Hết hạn đóng phí / gia sư hủy nhận lớp (resolveEscrowExpiration)', () => {
  const waitingClass = {
    request_id: 'r1',
    class_code: '12345',
    status: 'WAITING_PAYMENT',
    payments: [
      { payment_id: 'p-stu', type: 'STUDENT_TUITION', status: 'PAID', payer_user_id: 'stu-u', paid_amount: 2_000_000 },
      { payment_id: 'p-tut', type: 'TUTOR_PLACEMENT_FEE', status: 'PENDING', payer_user_id: 'tut-u' },
    ],
  };

  it('lượt chạy song song đến sau (lớp đã rời WAITING_PAYMENT) không hoàn tiền', async () => {
    p.classRequest.findUnique.mockResolvedValue(waitingClass);
    p.classRequest.updateMany.mockResolvedValue({ count: 0 });

    await expect(resolveEscrowExpiration('r1', 'TUTOR')).resolves.toBeNull();
    expect(prisma.$transaction).not.toHaveBeenCalled();
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });

  it('lượt chạy đầu tiên hoàn 100% học phí cho học viên đúng 1 lần', async () => {
    p.classRequest.findUnique.mockResolvedValueOnce(waitingClass).mockResolvedValueOnce({ request_id: 'r1', status: 'OPEN' });
    p.classRequest.updateMany.mockResolvedValue({ count: 1 });
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 1 });

    const result = await resolveEscrowExpiration('r1', 'TUTOR');

    expect(result?.faultParty).toBe('TUTOR');
    expect(p.classRequest.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { request_id: 'r1', status: 'WAITING_PAYMENT' } }),
    );
    expect(tx.wallet.upsert).toHaveBeenCalledTimes(1);
    expect(tx.wallet.upsert).toHaveBeenCalledWith(
      expect.objectContaining({ where: { user_id: 'stu-u' }, update: expect.objectContaining({ balance: { increment: 2_000_000 } }) }),
    );
    // Khoản PENDING của gia sư chỉ bị chuyển EXPIRED nếu vẫn còn PENDING (không ghi đè khoản vừa được trả)
    expect(p.offlineClassPayment.updateMany).toHaveBeenCalledWith({
      where: { payment_id: 'p-tut', status: 'PENDING' },
      data: { status: 'EXPIRED' },
    });
  });
});

describe('Học viên từ chối nhận lớp (cancelStudentPayment)', () => {
  it('trả 409 và không hoàn phí cho gia sư khi lớp vừa được xử lý ở nơi khác', async () => {
    p.classRequest.findFirst.mockResolvedValue({
      request_id: 'r1',
      class_code: '12345',
      status: 'WAITING_PAYMENT',
      student_id: 'st1',
      payments: [{ payment_id: 'p-tut', type: 'TUTOR_PLACEMENT_FEE', status: 'PAID', payer_user_id: 'tut-u', paid_amount: 300_000 }],
    });
    p.studentProfile.findUnique.mockResolvedValue({ student_id: 'st1' });
    p.classRequest.updateMany.mockResolvedValue({ count: 0 });

    const res = mockRes();
    await classRequestController.cancelStudentPayment(
      { user: { user_id: '11111111-1111-1111-1111-111111111111', role: 'student' }, params: { id: '12345' } } as never,
      res as never,
    );

    expect(res.statusCode).toBe(409);
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });
});

describe('Admin duyệt yêu cầu hủy lớp (adminProcessTicket)', () => {
  const ticket = {
    ticket_id: 'tkt-1',
    class_id: 'cls-1',
    status: 'PENDING',
    student_tuition_amount: 1_000_000,
    tutor_fee_amount: 300_000,
    offline_class: {
      status: 'ACTIVE',
      class_offline_code: 'OFF1',
      student: { user_id: 'stu-u' },
      tutor: { user_id: 'tut-u' },
      payments: [
        { payment_id: 'p-stu', type: 'STUDENT_TUITION', status: 'PAID' },
        { payment_id: 'p-tut', type: 'TUTOR_PLACEMENT_FEE', status: 'PAID' },
      ],
    },
  };
  const approve = async () => {
    const res = mockRes();
    await refundTicketController.adminProcessTicket(
      { user: { user_id: 'adm', role: 'admin' }, params: { ticketId: 'tkt-1' }, body: { status: 'APPROVED', fault_type: 'TUTOR_FAULT' } } as never,
      res as never,
    );
    return res;
  };

  beforeEach(() => {
    p.refundTicket.findUnique.mockResolvedValue(ticket);
  });

  it('Admin thứ hai bấm duyệt cùng lúc: trả 409, không cộng ví', async () => {
    tx.refundTicket.updateMany.mockResolvedValue({ count: 0 });
    const res = await approve();
    expect(res.statusCode).toBe(409);
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });

  it('khoản tiền vừa được job chốt hết hạn bảo hộ: trả 409, không cộng ví', async () => {
    tx.refundTicket.updateMany.mockResolvedValue({ count: 1 });
    tx.offlineClass.updateMany.mockResolvedValue({ count: 1 });
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 0 });
    const res = await approve();
    expect(res.statusCode).toBe(409);
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });

  it('lượt duyệt hợp lệ hoàn tiền cho cả 2 bên', async () => {
    tx.refundTicket.updateMany.mockResolvedValue({ count: 1 });
    tx.offlineClass.updateMany.mockResolvedValue({ count: 1 });
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 1 });
    tx.refundTicket.findUnique.mockResolvedValue({ ticket_id: 'tkt-1', status: 'COMPLETED' });
    const res = await approve();
    expect(res.statusCode).toBe(200);
    expect(tx.wallet.upsert).toHaveBeenCalledTimes(2);
    expect(tx.offlineClassPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payment_id: 'p-stu', status: 'PAID' } }),
    );
  });

  it('từ chối ticket không ghi đè ticket vừa được duyệt', async () => {
    p.refundTicket.updateMany.mockResolvedValue({ count: 0 });
    const res = mockRes();
    await refundTicketController.adminProcessTicket(
      { user: { user_id: 'adm', role: 'admin' }, params: { ticketId: 'tkt-1' }, body: { status: 'REJECTED' } } as never,
      res as never,
    );
    expect(res.statusCode).toBe(409);
    expect(p.refundTicket.update).not.toHaveBeenCalled();
  });
});

describe('Job quét bù: khoản PAID trên lớp đã hủy', () => {
  it('không cộng ví nếu luồng khác vừa hoàn khoản này', async () => {
    p.offlineClassPayment.findMany
      .mockResolvedValueOnce([
        {
          payment_id: 'p-stu', type: 'STUDENT_TUITION', status: 'PAID', payer_user_id: 'stu-u', paid_amount: 1_000_000,
          class_request: { class_code: '12345', status: 'CANCELLED' },
        },
      ])
      .mockResolvedValueOnce([]);
    tx.offlineClassPayment.updateMany.mockResolvedValue({ count: 0 });

    await repairOrphanedEscrowRefunds();

    expect(tx.offlineClassPayment.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({ where: { payment_id: 'p-stu', status: 'PAID' } }),
    );
    expect(tx.wallet.upsert).not.toHaveBeenCalled();
  });
});
