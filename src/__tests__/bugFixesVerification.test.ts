/**
 * bugFixesVerification.test.ts
 * Kiểm thử xác minh cho BUG-001 đến BUG-007 (mock 100%, không chạm DB Supabase thật).
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import jwt from 'jsonwebtoken';

// --- Mock Prisma & UserRepo (hoisted cho Vitest) ---
const { mockPrisma, mockUserRepo } = vi.hoisted(() => ({
  mockPrisma: {
    user: {
      findUnique: vi.fn(),
      findFirst: vi.fn(),
    },
    wallet: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
      upsert: vi.fn(),
    },
    transaction: {
      create: vi.fn(),
    },
    classRequest: {
      findFirst: vi.fn(),
      findUnique: vi.fn(),
    },
    studentProfile: {
      findUnique: vi.fn(),
    },
    offlineClassPayment: {
      findFirst: vi.fn(),
      create: vi.fn(),
      updateMany: vi.fn(),
      update: vi.fn(),
    },
    offlineClass: {
      findUnique: vi.fn(),
      findMany: vi.fn(),
      update: vi.fn(),
      updateMany: vi.fn(),
    },
    refundTicket: {
      findUnique: vi.fn(),
      updateMany: vi.fn(),
    },
    $transaction: vi.fn(),
  } as any,
  mockUserRepo: {
    findByEmail: vi.fn(),
    createUser: vi.fn(),
    updateUserEmailVerified: vi.fn(),
    updateSocialInfo: vi.fn(),
    saveRefreshToken: vi.fn(),
  },
}));

vi.mock('../config/prisma', () => ({
  prisma: mockPrisma,
}));

vi.mock('../repositories/user.repository', () => ({
  userRepository: mockUserRepo,
}));

vi.mock('../services/systemConfig.service', () => ({
  getPolicySettings: vi.fn().mockResolvedValue({
    commissionRatePercent: 35,
    studentFaultPenaltyPercent: 10,
    tutorFaultPenaltyPercent: 20,
    escrowDeadlineHours: 48,
    refundWindowDays: 7,
  }),
  computePercentAmount: (amount: number, pct: number) => Math.round((amount * pct) / 100),
}));

import { jwtUtil } from '../utils/jwt.util';
import { authService } from '../services/auth.service';
import { requireRole } from '../middlewares/auth.middleware';
import { classRequestController } from '../controllers/classRequest.controller';
import { refundTicketController } from '../controllers/refundTicket.controller';
import { bookingController } from '../controllers/booking.controller';
import { bookingService } from '../services/booking.service';
import { tutorController } from '../controllers/tutor.controller';
import { settleSingleOfflineClass } from '../jobs/offlineSettlement.job';
import { quizController } from '../controllers/quiz.controller';

function makeRes() {
  const res: any = {
    statusCode: 200,
    body: null,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: any) {
      this.body = payload;
      return this;
    },
  };
  return res;
}

describe('BUG-001: Chặn tự tạo tài khoản admin qua /auth/google/complete', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('từ chối khi thiếu signupToken từ bước Google callback', async () => {
    await expect(
      authService.completeGoogleSignup({
        email: 'hacker@test.com',
        fullName: 'Hacker',
        role: 'student',
      })
    ).rejects.toMatchObject({ statusCode: 401 });
  });

  it('từ chối role="admin" ngay cả khi có signupToken hợp lệ', async () => {
    const validTicket = jwtUtil.generateGoogleSignupToken({
      email: 'newuser@gmail.com',
      fullName: 'New User',
      googleId: 'gid-123',
    });

    await expect(
      authService.completeGoogleSignup({
        signupToken: validTicket,
        role: 'admin',
      })
    ).rejects.toMatchObject({ statusCode: 403 });
    expect(mockUserRepo.createUser).not.toHaveBeenCalled();
  });

  it('cho phép tạo student/tutor khi có signupToken hợp lệ và dùng email từ vé', async () => {
    const validTicket = jwtUtil.generateGoogleSignupToken({
      email: 'real@gmail.com',
      fullName: 'Real User',
      googleId: 'gid-999',
    });
    mockUserRepo.findByEmail.mockResolvedValue(null);
    mockUserRepo.createUser.mockResolvedValue({
      user_id: 'u-1',
      email: 'real@gmail.com',
      full_name: 'Real User',
      role: 'student',
    });

    const result = await authService.completeGoogleSignup({
      signupToken: validTicket,
      email: 'spoofed@gmail.com', // bị bỏ qua, lấy email từ vé
      role: 'student',
    });

    expect(mockUserRepo.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'real@gmail.com', role: 'student' })
    );
    expect(result.access_token).toBeTruthy();
  });
});

describe('BUG-002: Khóa JWT không mặc định & đối chiếu role admin với DB', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('từ chối token ký bằng khóa mặc định cũ default_access_secret_key_vct_learning_2026', () => {
    const forgedToken = jwt.sign(
      { userId: 'u-admin', email: 'a@b.com', role: 'admin' },
      'default_access_secret_key_vct_learning_2026',
      { expiresIn: '1h' }
    );
    expect(() => jwtUtil.verifyAccessToken(forgedToken)).toThrow();
  });

  it('requireRole("admin") chặn token có role=admin nếu DB trả về role=student', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ role: 'student', status: 'active' });
    const req: any = { user: { id: 'u-1', user_id: 'u-1', role: 'admin' } };
    const res = makeRes();
    const next = vi.fn();

    await requireRole('admin')(req, res, next);

    expect(res.statusCode).toBe(403);
    expect(next).not.toHaveBeenCalled();
  });

  it('requireRole("admin") cho phép qua khi DB xác nhận đúng role=admin và active', async () => {
    mockPrisma.user.findUnique.mockResolvedValue({ role: 'admin', status: 'active' });
    const req: any = { user: { id: 'u-admin', user_id: 'u-admin', role: 'admin' } };
    const res = makeRes();
    const next = vi.fn();

    await requireRole('admin')(req, res, next);

    expect(next).toHaveBeenCalledTimes(1);
  });
});

describe('BUG-003: Chống trừ ví hai lần (race condition) ở payStudentTuition', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('bắn 2 yêu cầu đồng thời: chỉ 1 yêu cầu claim được PENDING và trừ ví đúng 1 lần', async () => {
    let paymentStatus = 'PENDING';
    let walletBalance = 2_000_000;
    let txCount = 0;

    mockPrisma.classRequest.findFirst.mockResolvedValue({
      request_id: 'req-1',
      class_code: 'MS01',
      status: 'WAITING_PAYMENT',
      payment_deadline: new Date(Date.now() + 3600_000),
      class_salary: 1_000_000,
      email: 'hv@test.com',
      subject: { name: 'Toán' },
      payments: [
        {
          payment_id: 'pay-1',
          type: 'STUDENT_TUITION',
          status: 'PENDING',
          required_amount: 1_000_000,
        },
      ],
    });
    mockPrisma.offlineClassPayment.findFirst.mockImplementation(async ({ where }: any) => {
      if (where?.status === 'PAID') return null;
      return {
        payment_id: 'pay-1',
        type: 'STUDENT_TUITION',
        status: 'PENDING',
        required_amount: 1_000_000,
      };
    });
    mockPrisma.wallet.findUnique.mockImplementation(async () => ({ balance: walletBalance }));

    // Interactive transaction mô phỏng row-level atomic updateMany
    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      const tx = {
        offlineClassPayment: {
          updateMany: async ({ where }: any) => {
            if (where.status === 'PENDING' && paymentStatus === 'PENDING') {
              paymentStatus = 'PAID';
              return { count: 1 };
            }
            return { count: 0 };
          },
          update: async () => ({}),
          findMany: async () => [],
        },
        wallet: {
          updateMany: async ({ where, data }: any) => {
            if (walletBalance >= where.balance.gte) {
              walletBalance -= data.balance.decrement;
              return { count: 1 };
            }
            return { count: 0 };
          },
        },
        transaction: {
          create: async () => {
            txCount += 1;
            return { transaction_id: `tx-${txCount}` };
          },
        },
      };
      return cb(tx);
    });

    // Mock checkAndActivateOfflineClass lookup (trả về null để chỉ test phần thanh toán)
    mockPrisma.classRequest.findUnique = vi.fn().mockResolvedValue(null);

    const makeReq = () =>
      ({
        user: { user_id: 'u-hv', email: 'hv@test.com', role: 'student' },
        params: { id: 'MS01' },
      } as any);

    const res1 = makeRes();
    const res2 = makeRes();

    await Promise.all([
      classRequestController.payStudentTuition(makeReq(), res1),
      classRequestController.payStudentTuition(makeReq(), res2),
    ]);

    const codes = [res1.statusCode, res2.statusCode].sort();
    expect(codes).toEqual([200, 400]);
    expect(walletBalance).toBe(1_000_000); // chỉ trừ đúng 1 lần
    expect(txCount).toBe(1);
  });
});

describe('BUG-004: Chống duyệt hoàn tiền hai lần ở adminProcessTicket', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('gửi 2 yêu cầu duyệt cùng ticket đồng thời: chỉ cộng ví đúng 1 lần', async () => {
    let ticketStatus = 'PENDING';
    let studentWalletCredited = 0;
    let tutorWalletCredited = 0;

    mockPrisma.refundTicket.findUnique.mockResolvedValue({
      ticket_id: 'tk-1',
      class_id: 'cls-1',
      status: 'PENDING',
      student_tuition_amount: 1_000_000,
      tutor_fee_amount: 350_000,
      offline_class: {
        class_offline_code: 'OFF-01',
        student: { user_id: 'u-hv' },
        tutor: { user_id: 'u-gs' },
        payments: [],
      },
    });

    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      const tx = {
        refundTicket: {
          updateMany: async ({ where, data }: any) => {
            if (where.status.in.includes(ticketStatus)) {
              ticketStatus = data.status;
              return { count: 1 };
            }
            return { count: 0 };
          },
          findUnique: async () => ({ ticket_id: 'tk-1', status: ticketStatus }),
        },
        offlineClass: { update: async () => ({}) },
        offlineClassPayment: { update: async () => ({}) },
        wallet: {
          upsert: async ({ where, update }: any) => {
            if (where.user_id === 'u-hv') studentWalletCredited += update.balance.increment;
            if (where.user_id === 'u-gs') tutorWalletCredited += update.balance.increment;
            return {};
          },
        },
        transaction: { create: async () => ({}) },
      };
      return cb(tx);
    });

    const makeReq = () =>
      ({
        user: { user_id: 'u-admin', role: 'admin' },
        params: { ticketId: 'tk-1' },
        body: { status: 'COMPLETED', fault_type: 'STUDENT_FAULT' },
      } as any);

    const res1 = makeRes();
    const res2 = makeRes();

    await Promise.all([
      refundTicketController.adminProcessTicket(makeReq(), res1),
      refundTicketController.adminProcessTicket(makeReq(), res2),
    ]);

    const codes = [res1.statusCode, res2.statusCode].sort();
    expect(codes).toEqual([200, 400]);
    expect(studentWalletCredited).toBe(900_000); // 1tr - 10% phạt, chỉ cộng 1 lần
    expect(tutorWalletCredited).toBe(350_000); // hoàn 100%, chỉ cộng 1 lần
  });
});

describe('BUG-005: Giới hạn nạp ví an toàn dưới sức chứa cột DB', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('từ chối nạp > 50.000.000đ ở ví học viên và ví gia sư', async () => {
    const resHv = makeRes();
    await bookingController.depositStudentWallet(
      { user: { id: 'u-1' }, body: { amount: 60_000_000 } } as any,
      resHv
    );
    expect(resHv.statusCode).toBe(400);

    const resGs = makeRes();
    await tutorController.depositToWallet(
      { user: { id: 'u-2' }, body: { amount: 100_000_000 } } as any,
      resGs
    );
    expect(resGs.statusCode).toBe(400);
  });

  it('từ chối khi tổng số dư sau nạp vượt 99.000.000đ (tránh tràn Decimal)', async () => {
    mockPrisma.wallet.findUnique.mockResolvedValue({ balance: 80_000_000 });
    await expect(bookingService.depositStudentWallet('u-1', 30_000_000)).rejects.toThrow(/99/);
  });
});

describe('BUG-006: Tác vụ tất toán lớp Offline sau 7 ngày bảo hộ', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('giải ngân học phí tháng đầu cho gia sư và chuyển ACTIVE -> COMPLETED khi hết 7 ngày', async () => {
    let classStatus = 'ACTIVE';
    let credited = 0;

    mockPrisma.offlineClass.findUnique.mockResolvedValue({
      class_id: 'cls-100',
      class_offline_code: 'OFF-100',
      status: 'ACTIVE',
      class_salary: 2_000_000,
      refund_deadline: new Date(Date.now() - 3600_000), // đã quá 7 ngày
      tutor: { user_id: 'u-gs' },
      payments: [{ type: 'STUDENT_TUITION', status: 'PAID', paid_amount: 2_000_000 }],
      refund_tickets: [],
    });

    mockPrisma.$transaction.mockImplementation(async (cb: any) => {
      const tx = {
        offlineClass: {
          updateMany: async ({ where, data }: any) => {
            if (where.status === 'ACTIVE' && classStatus === 'ACTIVE') {
              classStatus = data.status;
              return { count: 1 };
            }
            return { count: 0 };
          },
        },
        wallet: {
          upsert: async ({ update }: any) => {
            credited += update.balance.increment;
            return {};
          },
        },
        transaction: { create: async () => ({}) },
      };
      return cb(tx);
    });

    const result = await settleSingleOfflineClass('cls-100');
    expect(result.settled).toBe(true);
    expect(result.disbursedAmount).toBe(2_000_000);
    expect(classStatus).toBe('COMPLETED');
    expect(credited).toBe(2_000_000);
  });

  it('không tất toán nếu vẫn còn RefundTicket đang PENDING', async () => {
    mockPrisma.offlineClass.findUnique.mockResolvedValue({
      class_id: 'cls-101',
      status: 'ACTIVE',
      refund_deadline: new Date(Date.now() - 3600_000),
      tutor: { user_id: 'u-gs' },
      payments: [{ type: 'STUDENT_TUITION', status: 'PAID', paid_amount: 2_000_000 }],
      refund_tickets: [{ ticket_id: 'tk-open', status: 'PENDING' }],
    });

    const result = await settleSingleOfflineClass('cls-101');
    expect(result.settled).toBe(false);
    expect(result.reason).toBe('open_refund_ticket');
  });
});

describe('BUG-007: Chặn API /quizzes/simulate mặc định & ở production', () => {
  const prevEnv = process.env.NODE_ENV;
  const prevFlag = process.env.ENABLE_QUIZ_SIMULATE;

  afterEach(() => {
    process.env.NODE_ENV = prevEnv;
    process.env.ENABLE_QUIZ_SIMULATE = prevFlag;
  });

  it('trả 403 khi không bật cờ ENABLE_QUIZ_SIMULATE hoặc khi NODE_ENV=production', async () => {
    delete process.env.ENABLE_QUIZ_SIMULATE;
    process.env.NODE_ENV = 'production';

    const res = makeRes();
    await quizController.simulateAttempt(
      { user: { id: 'u-1' }, body: { courseId: 'c-1', score: 10, isPassed: true } } as any,
      res
    );

    expect(res.statusCode).toBe(403);
    expect(res.body?.success).toBe(false);
  });
});
