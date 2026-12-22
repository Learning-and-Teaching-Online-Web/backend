import { describe, it, expect, vi, beforeEach } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    classRequest: { count: vi.fn(), findMany: vi.fn(), findFirst: vi.fn() },
    offlineClass: { findFirst: vi.fn() },
    tutorProfile: { findMany: vi.fn(), findUnique: vi.fn() }
  }
}));
vi.mock('../../config/prisma', () => ({ prisma: mockPrisma }));

import { classRequestController } from '../classRequest.controller';

const PHONE = '0900000001';
const EMAIL = 'hv@test.com';

const makeRes = () => {
  const res: any = { statusCode: 200, body: null };
  res.status = (code: number) => { res.statusCode = code; return res; };
  res.json = (body: any) => { res.body = body; return res; };
  return res;
};

const classRequest = (over: object = {}) => ({
  request_id: 'r1',
  class_code: '89513',
  student_id: 'stu-1',
  student_name: 'Nguyễn Văn A',
  phone: PHONE,
  email: EMAIL,
  address_detail: 'Bình Chiểu',
  class_salary: 2000000,
  status: 'OPEN',
  selected_tutor_code: null,
  subject: { name: 'Tiếng Anh' },
  student: { user_id: 'u-owner' },
  applications: [
    { application_id: 'a1', applicant_phone: '0900000002', tutor: { tutor_id: 't1', user_id: 'u-applied', phone: '0900000002' } }
  ],
  payments: [{ payment_id: 'p1' }],
  ...over
});

const getDetail = async (user?: object) => {
  const res = makeRes();
  await classRequestController.getDetail({ params: { id: '89513' }, user } as any, res);
  return res.body.data;
};

beforeEach(() => {
  vi.resetAllMocks();
  mockPrisma.tutorProfile.findMany.mockResolvedValue([]);
});

describe('Ẩn thông tin liên hệ học viên ở API lớp Offline', () => {
  it('GET /open không trả SĐT, email học viên', async () => {
    mockPrisma.classRequest.count.mockResolvedValue(1);
    mockPrisma.classRequest.findMany.mockResolvedValue([classRequest()]);
    const res = makeRes();

    await classRequestController.getOpenClasses({ query: {} } as any, res);

    const text = JSON.stringify(res.body);
    expect(text).not.toContain(PHONE);
    expect(text).not.toContain(EMAIL);
    expect(res.body.data[0]).toMatchObject({ code: '89513', subject_name: 'Tiếng Anh', desired_price: 2000000 });
  });

  it.each([
    ['khách chưa đăng nhập', undefined],
    ['học viên khác', { user_id: 'u-x', email: 'x@test.com', role: 'student' }],
    ['gia sư chưa ứng tuyển', { user_id: 'u-y', email: 'y@test.com', role: 'tutor' }]
  ])('GET /:id ẩn liên hệ và thanh toán với %s', async (_label, user) => {
    mockPrisma.classRequest.findFirst.mockResolvedValue(classRequest());
    const data = await getDetail(user);

    expect(JSON.stringify(data)).not.toContain(PHONE);
    expect(JSON.stringify(data)).not.toContain(EMAIL);
    expect(data.payments).toBeUndefined();
    expect(data.applications).toHaveLength(1);
    expect(data.student_name).toBe('Nguyễn Văn A');
  });

  it.each([
    ['admin', { user_id: 'u-ad', role: 'admin' }],
    ['học viên tạo lớp', { user_id: 'u-owner', email: 'other@test.com', role: 'student' }],
    ['gia sư đã ứng tuyển', { user_id: 'u-applied', role: 'tutor' }]
  ])('GET /:id vẫn trả SĐT cho %s', async (_label, user) => {
    mockPrisma.classRequest.findFirst.mockResolvedValue(classRequest());
    expect((await getDetail(user)).phone).toBe(PHONE);
  });

  it('GET /:id trả SĐT cho gia sư được chỉ định, không trả cho gia sư khác', async () => {
    mockPrisma.classRequest.findFirst.mockResolvedValue(classRequest({ selected_tutor_code: '7650' }));
    mockPrisma.tutorProfile.findUnique.mockResolvedValueOnce({ tutor_code: '7650' });
    expect((await getDetail({ user_id: 'u-sel', role: 'tutor' })).phone).toBe(PHONE);

    mockPrisma.tutorProfile.findUnique.mockResolvedValueOnce({ tutor_code: '2907' });
    expect((await getDetail({ user_id: 'u-other', role: 'tutor' })).phone).toBeUndefined();
  });

  it('GET /:id của lớp đang dạy chỉ trả liên hệ và ticket cho người trong lớp', async () => {
    mockPrisma.classRequest.findFirst.mockResolvedValue(null);
    mockPrisma.offlineClass.findFirst.mockResolvedValue({
      class_id: 'c1',
      class_offline_code: '89513',
      student_name: 'Nguyễn Văn A',
      phone: PHONE,
      email: EMAIL,
      commission_rate: 35,
      status: 'ACTIVE',
      tutor: { tutor_id: 't1', user_id: 'u-tutor', full_name: 'GS B', phone: '0900000002' },
      student: { student_id: 'stu-1', user_id: 'u-owner', full_name: 'Nguyễn Văn A', phone: PHONE },
      payments: [],
      refund_tickets: [{ status: 'PENDING', requester: { email: EMAIL } }]
    });

    const outsider = JSON.stringify(await getDetail());
    for (const secret of [PHONE, EMAIL, '0900000002']) expect(outsider).not.toContain(secret);
    expect((await getDetail({ user_id: 'u-tutor', role: 'tutor' })).phone).toBe(PHONE);
    expect((await getDetail({ user_id: 'u-owner', role: 'student' })).refund_tickets).toHaveLength(1);
  });
});
