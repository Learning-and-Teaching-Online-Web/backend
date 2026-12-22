import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { prisma } from '../../config/prisma';
import { userRepository } from '../../repositories/user.repository';
import { requireRole, verifyAuth } from '../../middlewares/auth.middleware';
import { ADVISOR_POLICY_IDS, buildPolicyDocs } from '../../services/advisorPolicy';
import * as advisorIndexer from '../../services/advisorIndexer.service';
import { authService } from '../../services/auth.service';
import {
  DEFAULT_POLICY_SETTINGS,
  POLICY_CONFIG_KEYS,
  POLICY_CONTENT_KEYS,
  invalidatePolicyCache,
} from '../../services/systemConfig.service';
import { adminController } from '../admin.controller';
import { authController } from '../auth.controller';
import { policyController } from '../policy.controller';

interface MockResponseHandle {
  res: Response;
  statusMock: ReturnType<typeof vi.fn>;
  jsonMock: ReturnType<typeof vi.fn>;
  setHeaderMock: ReturnType<typeof vi.fn>;
}

function createMockResponse(): MockResponseHandle {
  const jsonMock = vi.fn();
  const statusMock = vi.fn().mockReturnValue({ json: jsonMock });
  const setHeaderMock = vi.fn();
  const res = {
    status: statusMock,
    json: jsonMock,
    setHeader: setHeaderMock,
  } as unknown as Response;
  return { res, statusMock, jsonMock, setHeaderMock };
}

describe('Policy Public/Admin API & agreed_terms validation [BE-POL-02]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidatePolicyCache();
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('1. GET /api/policies trả đủ version, updated_at, constants, sections (11 mục) và faqs theo DB mock', async () => {
    const updatedAt = new Date('2026-12-10T08:00:00.000Z');
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([
      {
        config_key: POLICY_CONFIG_KEYS.platformFeePercent,
        config_value: '12',
        description: null,
        updated_at: updatedAt,
      },
      {
        config_key: POLICY_CONFIG_KEYS.refundWindowDays,
        config_value: '10',
        description: null,
        updated_at: updatedAt,
      },
    ]);

    const { res, statusMock, jsonMock } = createMockResponse();
    await policyController.getPublicPolicies({} as Request, res);

    expect(statusMock).toHaveBeenCalledWith(200);
    const payload = jsonMock.mock.calls[0][0];
    expect(payload.success).toBe(true);
    expect(payload.data.version).toMatch(/^[a-f0-9]{8}$/);
    expect(payload.data.updated_at).toBe('2026-12-10T08:00:00.000Z');
    expect(payload.data.constants).toMatchObject({
      platform_fee_percent: 12,
      tutor_share_percent: 88,
      commission_rate_percent: 35,
      refund_window_days: 10,
    });
    expect(payload.data.sections.map((s: { id: string }) => s.id)).toEqual([...ADVISOR_POLICY_IDS]);
    expect(payload.data.faqs.length).toBeGreaterThanOrEqual(5);
  });

  it('2. GET /api/policies trả mặc định khi DB trống và không lộ trường nội bộ', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);

    const { res, statusMock, jsonMock } = createMockResponse();
    await policyController.getPublicPolicies({} as Request, res);

    expect(statusMock).toHaveBeenCalledWith(200);
    const data = jsonMock.mock.calls[0][0].data;
    expect(data.updated_at).toBeNull();
    expect(data.constants).toEqual({
      platform_fee_percent: DEFAULT_POLICY_SETTINGS.platformFeePercent,
      tutor_share_percent: 100 - DEFAULT_POLICY_SETTINGS.platformFeePercent,
      commission_rate_percent: DEFAULT_POLICY_SETTINGS.commissionRatePercent,
      student_commission_percent: DEFAULT_POLICY_SETTINGS.studentCommissionPercent,
      escrow_payment_deadline_hours: DEFAULT_POLICY_SETTINGS.escrowPaymentDeadlineHours,
      refund_window_days: DEFAULT_POLICY_SETTINGS.refundWindowDays,
      student_fault_penalty_percent: DEFAULT_POLICY_SETTINGS.studentFaultPenaltyPercent,
      tutor_fault_penalty_percent: DEFAULT_POLICY_SETTINGS.tutorFaultPenaltyPercent,
      attendance_late_grace_minutes: DEFAULT_POLICY_SETTINGS.attendanceLateGraceMinutes,
      allow_online_video_refund: DEFAULT_POLICY_SETTINGS.allowOnlineVideoRefund,
    });
    expect(data).not.toHaveProperty('config_key');
    expect(data).not.toHaveProperty('description');
  });

  it('3. GET /api/policies có header Cache-Control và đổi version khi đổi settings', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValueOnce([]);
    const first = createMockResponse();
    await policyController.getPublicPolicies({} as Request, first.res);
    expect(first.setHeaderMock).toHaveBeenCalledWith('Cache-Control', 'public, max-age=60');
    const firstVersion = first.jsonMock.mock.calls[0][0].data.version;

    invalidatePolicyCache();
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValueOnce([
      {
        config_key: POLICY_CONFIG_KEYS.commissionRatePercent,
        config_value: '25',
        description: null,
        updated_at: new Date(),
      },
    ]);
    const second = createMockResponse();
    await policyController.getPublicPolicies({} as Request, second.res);
    const secondVersion = second.jsonMock.mock.calls[0][0].data.version;
    expect(secondVersion).not.toBe(firstVersion);
  });

  it('4. GET /api/admin/policies trả settings, defaults, constraints, version và updated_at', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);

    const { res, statusMock, jsonMock } = createMockResponse();
    await adminController.getPolicies({} as never, res);

    expect(statusMock).toHaveBeenCalledWith(200);
    const data = jsonMock.mock.calls[0][0].data;
    expect(data.settings.commission_rate_percent).toBe(35);
    expect(data.settings.allow_online_video_refund).toBe(false);
    expect(data.defaults.platform_fee_percent).toBe(10);
    expect(data.constraints.escrow_payment_deadline_hours).toMatchObject({ min: 1, max: 168 });
    expect(data.constraints.refund_window_days).toMatchObject({ min: 1, max: 30 });
    expect(data.constraints.allow_online_video_refund).toMatchObject({ kind: 'boolean' });
  });

  it('5. PUT /api/admin/policies hợp lệ -> upsert đúng key, xóa cache và gọi scheduleStaticDocsReindex 1 lần', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);
    const upsertMock = vi.fn().mockResolvedValue({});
    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: unknown) => {
      const tx = { systemConfig: { upsert: upsertMock } };
      return (fn as (client: typeof tx) => Promise<unknown>)(tx);
    }) as typeof prisma.$transaction);
    const reindexSpy = vi.spyOn(advisorIndexer, 'scheduleStaticDocsReindex').mockImplementation(() => {});

    const { res, statusMock, jsonMock } = createMockResponse();
    await adminController.updatePolicies(
      { body: { platform_fee_percent: 12, refund_window_days: 10 } } as never,
      res,
    );

    expect(statusMock).toHaveBeenCalledWith(200);
    expect(upsertMock).toHaveBeenCalledTimes(2);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { config_key: POLICY_CONFIG_KEYS.platformFeePercent },
        update: expect.objectContaining({ config_value: '12' }),
      }),
    );
    expect(reindexSpy).toHaveBeenCalledTimes(1);
    expect(jsonMock.mock.calls[0][0].data).toMatchObject({
      settings: expect.objectContaining({ platform_fee_percent: 12, refund_window_days: 10 }),
      reindex: 'scheduled',
    });
  });

  it('6. PUT /api/admin/policies ngoài khoảng min/max -> 400, không upsert, không re-index', async () => {
    const txSpy = vi.spyOn(prisma, '$transaction');
    const reindexSpy = vi.spyOn(advisorIndexer, 'scheduleStaticDocsReindex').mockImplementation(() => {});

    for (const invalidBody of [
      { commission_rate_percent: 120 },
      { refund_window_days: -1 },
      { escrow_payment_deadline_hours: 0 },
    ]) {
      const { res, statusMock, jsonMock } = createMockResponse();
      await adminController.updatePolicies({ body: invalidBody } as never, res);
      expect(statusMock).toHaveBeenCalledWith(400);
      expect(jsonMock.mock.calls[0][0].success).toBe(false);
    }

    expect(txSpy).not.toHaveBeenCalled();
    expect(reindexSpy).not.toHaveBeenCalled();
  });

  it('7. PUT /api/admin/policies body rỗng / key lạ / giá trị sai kiểu -> 400', async () => {
    const txSpy = vi.spyOn(prisma, '$transaction');

    for (const invalidBody of [
      {},
      { unknown_key: 10 },
      { platform_fee_percent: '10' },
      { platform_fee_percent: null },
    ]) {
      const { res, statusMock } = createMockResponse();
      await adminController.updatePolicies({ body: invalidBody } as never, res);
      expect(statusMock).toHaveBeenCalledWith(400);
    }

    expect(txSpy).not.toHaveBeenCalled();
  });

  it('8. PUT /api/admin/policies vẫn trả 200 nếu scheduleStaticDocsReindex ném lỗi', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);
    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: unknown) => {
      const tx = { systemConfig: { upsert: vi.fn().mockResolvedValue({}) } };
      return (fn as (client: typeof tx) => Promise<unknown>)(tx);
    }) as typeof prisma.$transaction);
    vi.spyOn(advisorIndexer, 'scheduleStaticDocsReindex').mockImplementation(() => {
      throw new Error('embedding service down');
    });

    const { res, statusMock } = createMockResponse();
    await adminController.updatePolicies({ body: { attendance_late_grace_minutes: 20 } } as never, res);
    expect(statusMock).toHaveBeenCalledWith(200);
  });

  it('9. Phân quyền Admin: thiếu token -> 401; role student/tutor -> 403', async () => {
    const unauth = createMockResponse();
    await verifyAuth({ headers: {} } as Request, unauth.res, vi.fn() as NextFunction);
    expect(unauth.statusMock).toHaveBeenCalledWith(401);

    const adminOnly = requireRole('admin');
    for (const role of ['student', 'tutor']) {
      const { res, statusMock } = createMockResponse();
      const next = vi.fn();
      adminOnly({ user: { id: 'u1', role } } as never, res, next);
      expect(statusMock).toHaveBeenCalledWith(403);
      expect(next).not.toHaveBeenCalled();
    }
  });

  it('10. POST /api/auth/signup với agreed_terms === false -> 400, không gọi service hay tạo user', async () => {
    const signUpSpy = vi.spyOn(authService, 'signUp');
    const createUserSpy = vi.spyOn(userRepository, 'createUser');

    const { res, statusMock, jsonMock } = createMockResponse();
    await authController.signUp(
      {
        body: {
          email: 'hocvien@example.com',
          password: 'Password123!',
          fullName: 'Nguyen Van A',
          agreed_terms: false,
        },
      } as Request,
      res,
    );

    expect(statusMock).toHaveBeenCalledWith(400);
    expect(jsonMock.mock.calls[0][0].success).toBe(false);
    expect(signUpSpy).not.toHaveBeenCalled();
    expect(createUserSpy).not.toHaveBeenCalled();

    // Phòng thủ ở tầng service cũng chặn
    await expect(
      authService.signUp({
        email: 'hocvien@example.com',
        password: 'Password123!',
        fullName: 'Nguyen Van A',
        agreed_terms: false,
      }),
    ).rejects.toThrow(/Điều khoản/);
    expect(createUserSpy).not.toHaveBeenCalled();
  });

  it('11. POST /api/auth/signup với agreed_terms === true hoặc không gửi field vẫn đi tiếp (201)', async () => {
    const signUpSpy = vi.spyOn(authService, 'signUp').mockResolvedValue({
      message: 'OK',
      email: 'hocvien@example.com',
      user: { user_id: 'u1' },
    });

    for (const body of [
      { email: 'a@b.com', password: '123', fullName: 'A', agreed_terms: true },
      { email: 'a@b.com', password: '123', fullName: 'A' },
    ]) {
      const { res, statusMock } = createMockResponse();
      await authController.signUp({ body } as Request, res);
      expect(statusMock).toHaveBeenCalledWith(201);
    }

    expect(signUpSpy).toHaveBeenCalledTimes(2);
  });

  it('12. POST /api/auth/signup với agreed_terms="false" (sai kiểu) -> 400', async () => {
    const signUpSpy = vi.spyOn(authService, 'signUp');
    const { res, statusMock } = createMockResponse();

    await authController.signUp(
      {
        body: {
          email: 'a@b.com',
          password: '123',
          fullName: 'A',
          agreed_terms: 'false',
        },
      } as Request,
      res,
    );

    expect(statusMock).toHaveBeenCalledWith(400);
    expect(signUpSpy).not.toHaveBeenCalled();
  });

  it('13. GET/PUT /api/admin/policies hỗ trợ lưu & đồng bộ sections (POLICY_SECTIONS_JSON) và faqs (POLICY_FAQS_JSON)', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);

    const getRes = createMockResponse();
    await adminController.getPolicies({} as never, getRes.res);
    expect(getRes.statusMock).toHaveBeenCalledWith(200);
    const adminData = getRes.jsonMock.mock.calls[0][0].data;
    expect(adminData.sections.length).toBe(11);
    expect(adminData.default_sections.length).toBe(11);
    expect(adminData.faqs.length).toBe(7);
    expect(adminData.sections[0].content).toContain('[PLATFORM_FEE_PERCENT]');

    const savedRows: Array<{
      config_key: string;
      config_value: string;
      description: string | null;
      updated_at: Date;
    }> = [
      {
        config_key: POLICY_CONFIG_KEYS.platformFeePercent,
        config_value: '15',
        description: null,
        updated_at: new Date(),
      },
    ];

    const upsertMock = vi.fn(async (args: { where: { config_key: string }; update: { config_value: string; updated_at: Date } }) => {
      savedRows.push({
        config_key: args.where.config_key,
        config_value: args.update.config_value,
        description: null,
        updated_at: args.update.updated_at,
      });
      return {};
    });

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: unknown) => {
      const tx = { systemConfig: { upsert: upsertMock } };
      return (fn as (client: typeof tx) => Promise<unknown>)(tx);
    }) as typeof prisma.$transaction);
    const reindexSpy = vi.spyOn(advisorIndexer, 'scheduleStaticDocsReindex').mockImplementation(() => {});

    const customSections = [
      {
        id: 'buy_online_video',
        title: 'Chính sách mua khóa học mới',
        content: 'Gia sư nhận [TUTOR_SHARE_PERCENT]%, nền tảng thu [PLATFORM_FEE_PERCENT]%.',
      },
    ];
    const customFaqs = [
      {
        id: 'faq-custom-1',
        question: 'Hạn hoàn tiền Offline mới?',
        answer: 'Trong vòng [REFUND_WINDOW_DAYS] ngày kể từ khi giao lớp.',
      },
    ];

    const putRes = createMockResponse();
    await adminController.updatePolicies(
      { body: { sections: customSections, faqs: customFaqs } } as never,
      putRes.res,
    );

    expect(putRes.statusMock).toHaveBeenCalledWith(200);
    expect(upsertMock).toHaveBeenCalledTimes(2);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { config_key: POLICY_CONTENT_KEYS.sections } }),
    );
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({ where: { config_key: POLICY_CONTENT_KEYS.faqs } }),
    );
    expect(reindexSpy).toHaveBeenCalledTimes(1);

    // Sau khi lưu, đọc lại từ DB sẽ thay placeholder đúng theo tham số hiện hành (15% / 85% / 7 ngày)
    invalidatePolicyCache();
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue(savedRows);
    const pubRes = createMockResponse();
    await policyController.getPublicPolicies({} as Request, pubRes.res);

    expect(pubRes.statusMock).toHaveBeenCalledWith(200);
    const pubData = pubRes.jsonMock.mock.calls[0][0].data;
    expect(pubData.sections).toEqual([
      {
        id: 'buy_online_video',
        title: 'Chính sách mua khóa học mới',
        content: 'Gia sư nhận 85%, nền tảng thu 15%.',
      },
    ]);
    expect(pubData.faqs).toEqual([
      {
        id: 'faq-custom-1',
        question: 'Hạn hoàn tiền Offline mới?',
        answer: 'Trong vòng 7 ngày kể từ khi giao lớp.',
      },
    ]);

    const policyChunks = buildPolicyDocs(pubData.constants ? { ...DEFAULT_POLICY_SETTINGS, platformFeePercent: 15 } : undefined);
    expect(policyChunks[0].content).toContain('85%');
  });

  it('14. PUT /api/admin/policies từ chối sections/faqs rỗng hoặc sai cấu trúc (400)', async () => {
    const txSpy = vi.spyOn(prisma, '$transaction');

    for (const invalidBody of [
      { sections: [] },
      { sections: [{ id: 's1', title: '   ', content: 'Nội dung' }] },
      { sections: [{ id: 'dup', title: 'A', content: '1' }, { id: 'dup', title: 'B', content: '2' }] },
      { faqs: [{ question: 'Hỏi?', answer: '   ' }] },
    ]) {
      const { res, statusMock } = createMockResponse();
      await adminController.updatePolicies({ body: invalidBody } as never, res);
      expect(statusMock).toHaveBeenCalledWith(400);
    }

    expect(txSpy).not.toHaveBeenCalled();
  });
});
