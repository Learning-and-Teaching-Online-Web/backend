import { beforeEach, describe, expect, it, vi } from 'vitest';

// Prisma giả lập hoàn toàn: không đụng DB thật
vi.mock('../../config/prisma', () => ({
  prisma: {
    classRequest: { findFirst: vi.fn(), findMany: vi.fn(), count: vi.fn(), update: vi.fn() },
    studentProfile: { findUnique: vi.fn() },
    offlineClass: { findFirst: vi.fn() },
    refundTicket: { create: vi.fn() },
    tutorProfile: { findMany: vi.fn(), findUnique: vi.fn() },
    course: { findUnique: vi.fn() },
    document: { findMany: vi.fn() },
    booking: { findFirst: vi.fn() },
    systemConfig: { findMany: vi.fn(async () => []) },
  },
}));
vi.mock('../../config/supabase', () => ({ supabaseAdmin: {} }));

import { prisma } from '../../config/prisma';
import { classRequestController } from '../classRequest.controller';
import { refundTicketController } from '../refundTicket.controller';
import { documentController } from '../document.controller';
import { tutorRepository } from '../../repositories/tutor.repository';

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

describe('Q6: học viên không được tự duyệt bài đăng', () => {
  it('trả 403 khi học viên chuyển PENDING_ADMIN -> OPEN', async () => {
    p.classRequest.findFirst.mockResolvedValue({ request_id: 'r1', status: 'PENDING_ADMIN', student_id: 'st1' });
    p.studentProfile.findUnique.mockResolvedValue({ student_id: 'st1' });
    const res = mockRes();
    await classRequestController.updateMyRequest(
      { user: { user_id: '11111111-1111-1111-1111-111111111111', role: 'student' }, params: { id: 'r1' }, body: { status: 'OPEN' } } as never,
      res as never,
    );
    expect(res.statusCode).toBe(403);
    expect(p.classRequest.update).not.toHaveBeenCalled();
  });
});

describe('Q7: yêu cầu hủy lớp chỉ dành cho người trong lớp', () => {
  it('trả 403 với người ngoài lớp', async () => {
    p.offlineClass.findFirst.mockResolvedValue({
      class_id: 'c1', status: 'ACTIVE', refund_deadline: new Date(Date.now() + 86_400_000),
      student_id: 'st1', student: { user_id: 'student-user' }, tutor: { user_id: 'tutor-user' },
      refund_tickets: [], payments: [],
    });
    const res = mockRes();
    await refundTicketController.createTicket(
      { user: { user_id: 'stranger', role: 'student', email: 'x@y.z' }, params: { classId: 'OFF1' }, body: { reason: 'abc' } } as never,
      res as never,
    );
    expect(res.statusCode).toBe(403);
    expect(p.refundTicket.create).not.toHaveBeenCalled();
  });
});

describe('S7: API công khai không trả thông tin liên hệ', () => {
  it('danh sách lớp OPEN không có SĐT / email học viên', async () => {
    p.classRequest.count.mockResolvedValue(1);
    p.classRequest.findMany.mockResolvedValue([
      { request_id: 'r1', class_code: '12345', phone: '0900000000', email: 'parent@x.com', address_detail: 'Q1', student_id: 'st1' },
    ]);
    const res = mockRes();
    await classRequestController.getOpenClasses({ query: {} } as never, res as never);
    const item = res.body.data[0];
    expect(item.phone).toBeUndefined();
    expect(item.email).toBeUndefined();
    expect(item.address_detail).toBe('Q1');
  });

  it('chi tiết lớp theo mã 5 số không có SĐT / email / thanh toán khi chưa đăng nhập', async () => {
    p.classRequest.findFirst.mockResolvedValue({
      request_id: 'r1', class_code: '12345', phone: '0900000000', email: 'parent@x.com', applications: [], payments: [{ paid_amount: 1 }],
    });
    p.tutorProfile.findMany.mockResolvedValue([]);
    const res = mockRes();
    await classRequestController.getDetail({ params: { id: '12345' } } as never, res as never);
    expect(res.body.data.phone).toBeUndefined();
    expect(res.body.data.email).toBeUndefined();
    expect(res.body.data.payments).toBeUndefined();
  });

  it('danh sách gia sư công khai không có SĐT, ảnh CCCD, email', async () => {
    p.tutorProfile.findMany.mockResolvedValue([
      { tutor_id: 't1', full_name: 'A', phone: '0911', id_card_front_url: 'https://cccd', admin_note: 'x', user: { email: 'a@b.c' } },
    ]);
    const [tutor] = await tutorRepository.findAll();
    expect(tutor.phone).toBeUndefined();
    expect(tutor.id_card_front_url).toBeUndefined();
    expect(tutor.admin_note).toBeUndefined();
    expect(tutor.user.email).toBeUndefined();
    expect(tutor.full_name).toBe('A');
  });
});

describe('Q5: tài liệu khóa trả phí', () => {
  beforeEach(() => {
    p.course.findUnique.mockResolvedValue({ tutor_id: 't1', price: 500_000 });
    p.document.findMany.mockResolvedValue([{ document_id: 'd1', title: 'Đề cương', file_url: 'https://file' }]);
  });

  it('khách chưa đăng nhập không nhận được link tải', async () => {
    const res = mockRes();
    await documentController.getByCourse({ params: { courseId: 'c1' } } as never, res as never);
    expect(res.body.data[0].title).toBe('Đề cương');
    expect(res.body.data[0].file_url).toBeNull();
  });

  it('admin vẫn nhận được link tải', async () => {
    const res = mockRes();
    await documentController.getByCourse({ params: { courseId: 'c1' }, user: { id: 'adm', role: 'admin' } } as never, res as never);
    expect(res.body.data[0].file_url).toBe('https://file');
  });
});
