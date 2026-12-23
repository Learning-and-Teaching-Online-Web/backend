import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mockPrisma } = vi.hoisted(() => ({
  mockEnv: { escrowPaymentDeadlineHours: 48 },
  mockPrisma: {
    wallet: { findUnique: vi.fn() },
    studentProfile: { findUnique: vi.fn() },
    booking: { findMany: vi.fn() }
  }
}));

vi.mock('../../config/env', () => ({ env: mockEnv }));
vi.mock('../../config/prisma', () => ({ prisma: mockPrisma }));
vi.mock('../advisorRetriever.service', () => ({ fetchPublicCourseData: vi.fn() }));

import {
  buildPurchaseAdvice,
  getStudentSnapshot,
  type PurchaseAdviceCourse,
  type StudentSnapshot
} from '../advisorTools.service';

const course: PurchaseAdviceCourse = { course_id: 'c1', title: 'Toán 9', price: 500000, course_type: 'online' };

const snapshot = (overrides: Partial<StudentSnapshot> = {}): StudentSnapshot => ({
  wallet_balance: 0,
  unpaid_bookings: [],
  owned_course_ids: [],
  ...overrides
});

describe('buildPurchaseAdvice — theo vai trò', () => {
  it('4 vai trò ➜ 4 kết quả đúng', () => {
    const guest = buildPurchaseAdvice('guest', course, null);
    expect(guest.status).toBe('login_required');
    expect(guest.cards).toEqual([{ kind: 'action', action: 'login', label: 'Đăng nhập để đăng ký', url: '/auth' }]);

    const tutor = buildPurchaseAdvice('tutor', course, null);
    expect(tutor.status).toBe('not_allowed');
    expect(tutor.message).toContain('Gia sư');
    expect(tutor.cards).toEqual([]);

    const admin = buildPurchaseAdvice('admin', course, null);
    expect(admin.status).toBe('not_allowed');
    expect(admin.message).toContain('Quản trị viên');

    const student = buildPurchaseAdvice('student', course, snapshot({ wallet_balance: 900000 }));
    expect(student.status).toBe('ready');
    expect(student.course_url).toBe('/courses/c1');
  });

  it('student ví 300.000đ, khóa 500.000đ ➜ báo thiếu 200.000đ kèm thẻ nạp ví', () => {
    const advice = buildPurchaseAdvice('student', course, snapshot({ wallet_balance: 300000 }));

    expect(advice.status).toBe('insufficient_funds');
    expect(advice.shortfall).toBe(200000);
    expect(advice.message).toContain('200.000đ');
    expect(advice.cards).toEqual([
      { kind: 'action', action: 'open_wallet', label: 'Nạp tiền vào ví', url: '/student/dashboard?tab=wallet' }
    ]);
  });

  it('C6: ví 0đ ➜ báo số dư "0đ", không hiện "Miễn phí"', () => {
    const advice = buildPurchaseAdvice('student', course, snapshot({ wallet_balance: 0 }));

    expect(advice.status).toBe('insufficient_funds');
    expect(advice.message).toContain('số dư ví của bạn là 0đ');
    expect(advice.message).not.toContain('Miễn phí');
  });

  it('đã thanh toán khóa đó ➜ báo đã đăng ký, không gợi ý mua lại hay nạp ví', () => {
    const advice = buildPurchaseAdvice('student', course, snapshot({ wallet_balance: 0, owned_course_ids: ['c1'] }));

    expect(advice.status).toBe('already_enrolled');
    expect(advice.cards).toEqual([]);
    expect(advice.shortfall).toBeUndefined();
  });

  it('có đơn chờ thanh toán ➜ tính theo số tiền của đơn đó và nhắc đơn đang chờ', () => {
    const advice = buildPurchaseAdvice(
      'student',
      course,
      snapshot({
        wallet_balance: 600000,
        unpaid_bookings: [{ booking_id: 'b1', course_id: 'c1', course_title: 'Toán 9', total_amount: 500000 }]
      })
    );

    expect(advice.status).toBe('ready');
    expect(advice.message).toContain('đang chờ thanh toán');
  });

  it('khóa miễn phí ➜ không cần ví; khóa Offline ➜ dẫn tới form yêu cầu mở lớp', () => {
    const free = buildPurchaseAdvice('student', { ...course, price: 0 }, snapshot());
    expect(free.status).toBe('ready');
    expect(free.message).toContain('miễn phí');

    const offline = buildPurchaseAdvice('student', { ...course, course_type: 'offline' }, snapshot());
    expect(offline.status).toBe('offline_flow');
    expect(offline.cards[0]).toMatchObject({ action: 'open_request_form', url: '/tim-gia-su' });
  });

  it('student chưa có snapshot (chưa có ví) ➜ coi số dư 0 và báo thiếu đủ học phí', () => {
    const advice = buildPurchaseAdvice('student', course, null);
    expect(advice.status).toBe('insufficient_funds');
    expect(advice.shortfall).toBe(500000);
  });
});

describe('getStudentSnapshot — chỉ dữ liệu của chính học viên', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('chỉ role = student mới có snapshot; guest/tutor/admin ➜ null và không chạm DB', async () => {
    for (const role of ['guest', 'tutor', 'admin'] as const) {
      await expect(getStudentSnapshot('u1', role)).resolves.toBeNull();
    }
    await expect(getStudentSnapshot('', 'student')).resolves.toBeNull();
    expect(mockPrisma.wallet.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.studentProfile.findUnique).not.toHaveBeenCalled();
  });

  it('mọi truy vấn gắn với userId của người gọi; tách đúng đơn chưa trả và khóa đã sở hữu', async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ balance: 300000 });
    mockPrisma.studentProfile.findUnique.mockResolvedValue({ student_id: 's-A' });
    mockPrisma.booking.findMany.mockResolvedValue([
      { booking_id: 'b1', course_id: 'c1', payment_status: 'paid', total_amount: 400000, course: { title: 'A' } },
      { booking_id: 'b2', course_id: 'c2', payment_status: 'unpaid', total_amount: 500000, course: { title: 'B' } }
    ]);

    const result = await getStudentSnapshot('user-A', 'student');

    expect(mockPrisma.wallet.findUnique.mock.calls[0][0].where).toEqual({ user_id: 'user-A' });
    expect(mockPrisma.studentProfile.findUnique.mock.calls[0][0].where).toEqual({ user_id: 'user-A' });
    expect(mockPrisma.booking.findMany.mock.calls[0][0].where).toMatchObject({ student_id: 's-A' });
    expect(result).toEqual({
      wallet_balance: 300000,
      unpaid_bookings: [{ booking_id: 'b2', course_id: 'c2', course_title: 'B', total_amount: 500000 }],
      owned_course_ids: ['c1']
    });
  });

  it('học viên chưa có ví/hồ sơ ➜ số dư 0, không có đơn, không truy vấn booking', async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue(null);
    mockPrisma.studentProfile.findUnique.mockResolvedValue(null);

    await expect(getStudentSnapshot('user-new', 'student')).resolves.toEqual({
      wallet_balance: 0,
      unpaid_bookings: [],
      owned_course_ids: []
    });
    expect(mockPrisma.booking.findMany).not.toHaveBeenCalled();
  });

  it('snapshot không chứa thông tin nhạy cảm ngoài ví/đơn/khóa của chính mình', async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ balance: 1 });
    mockPrisma.studentProfile.findUnique.mockResolvedValue({ student_id: 's' });
    mockPrisma.booking.findMany.mockResolvedValue([]);

    const result = await getStudentSnapshot('u', 'student');

    expect(Object.keys(result ?? {}).sort()).toEqual(['owned_course_ids', 'unpaid_bookings', 'wallet_balance']);
    const select = JSON.stringify(mockPrisma.booking.findMany.mock.calls[0][0].select);
    for (const forbidden of ['phone', 'notes', 'cancelled_reason', 'platform_fee']) {
      expect(select).not.toContain(forbidden);
    }
  });
});
