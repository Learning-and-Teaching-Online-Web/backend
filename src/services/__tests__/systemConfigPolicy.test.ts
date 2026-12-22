import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import { prisma } from '../../config/prisma';
import { bookingRepository } from '../../repositories/booking.repository';
import { bookingService } from '../booking.service';
import { refundTicketController } from '../../controllers/refundTicket.controller';
import { determineInitialStatus } from '../attendance.service';
import {
  ADVISOR_POLICY_IDS,
  buildPolicyDocs,
  getAdvisorPolicyEntries,
  getPolicyPercents,
} from '../advisorPolicy';
import {
  DEFAULT_POLICY_SETTINGS,
  POLICY_CACHE_TTL_MS,
  POLICY_CONFIG_KEYS,
  computePercentAmount,
  computeRefundDeadline,
  getCachedPolicySettings,
  getPolicySettings,
  invalidatePolicyCache,
  updatePolicySettings,
  type PolicySettings,
} from '../systemConfig.service';

function createMockResponse(): {
  res: Response;
  statusMock: ReturnType<typeof vi.fn>;
  jsonMock: ReturnType<typeof vi.fn>;
} {
  const jsonMock = vi.fn();
  const statusMock = vi.fn().mockReturnValue({ json: jsonMock });
  const res = {
    status: statusMock,
    json: jsonMock,
  } as unknown as Response;
  return { res, statusMock, jsonMock };
}

describe('systemConfig.service & Dynamic Policy [BE-POL-01]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    invalidatePolicyCache();
  });

  afterEach(() => {
    vi.useRealTimers();
    vi.restoreAllMocks();
  });

  it('1. Fallback về mặc định (10, 35, 15, 48, 7, 20, 20, 15, false) và giữ đúng bộ config_key chuẩn của Leader', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);

    expect(POLICY_CONFIG_KEYS).toEqual({
      platformFeePercent: 'PLATFORM_FEE_PERCENT',
      commissionRatePercent: 'PLACEMENT_FEE_PERCENT',
      studentCommissionPercent: 'STUDENT_COMMISSION_PERCENT',
      escrowPaymentDeadlineHours: 'ESCROW_DEADLINE_HOURS',
      refundWindowDays: 'REFUND_WINDOW_DAYS',
      studentFaultPenaltyPercent: 'STUDENT_FAULT_PENALTY_PERCENT',
      tutorFaultPenaltyPercent: 'TUTOR_FAULT_PENALTY_PERCENT',
      attendanceLateGraceMinutes: 'ONLINE_LATE_GRACE_MINUTES',
      allowOnlineVideoRefund: 'ALLOW_ONLINE_VIDEO_REFUND',
    });

    const settings = await getPolicySettings();
    expect(settings).toEqual(DEFAULT_POLICY_SETTINGS);
  });

  it('2. Đọc giá trị từ system_configs theo đúng config_key Leader và override đúng field tương ứng', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([
      { config_key: 'PLACEMENT_FEE_PERCENT', config_value: '30', description: null, updated_at: new Date() },
      { config_key: 'PLATFORM_FEE_PERCENT', config_value: '12', description: null, updated_at: new Date() },
      { config_key: 'ONLINE_LATE_GRACE_MINUTES', config_value: '10', description: null, updated_at: new Date() },
      { config_key: 'ESCROW_DEADLINE_HOURS', config_value: '72', description: null, updated_at: new Date() },
      { config_key: 'ALLOW_ONLINE_VIDEO_REFUND', config_value: 'true', description: null, updated_at: new Date() },
    ]);

    const settings = await getPolicySettings();
    expect(settings.commissionRatePercent).toBe(30);
    expect(settings.platformFeePercent).toBe(12);
    expect(settings.attendanceLateGraceMinutes).toBe(10);
    expect(settings.escrowPaymentDeadlineHours).toBe(72);
    expect(settings.allowOnlineVideoRefund).toBe(true);
    expect(settings.refundWindowDays).toBe(7);
  });

  it('3. Bỏ qua giá trị rác hoặc vượt ngưỡng validate chuẩn của Leader và fallback về mặc định', async () => {
    const warnSpy = vi.spyOn(console, 'warn').mockImplementation(() => {});
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([
      { config_key: 'PLACEMENT_FEE_PERCENT', config_value: '85', description: null, updated_at: new Date() }, // max 80
      { config_key: 'PLATFORM_FEE_PERCENT', config_value: '55', description: null, updated_at: new Date() }, // max 50
      { config_key: 'ONLINE_LATE_GRACE_MINUTES', config_value: '70', description: null, updated_at: new Date() }, // max 60
      { config_key: 'ESCROW_DEADLINE_HOURS', config_value: '200', description: null, updated_at: new Date() }, // max 168
      { config_key: 'REFUND_WINDOW_DAYS', config_value: '0', description: null, updated_at: new Date() }, // min 1
      { config_key: 'ALLOW_ONLINE_VIDEO_REFUND', config_value: 'invalid-bool', description: null, updated_at: new Date() },
      { config_key: 'STUDENT_FAULT_PENALTY_PERCENT', config_value: '15', description: null, updated_at: new Date() },
    ]);

    const settings = await getPolicySettings();
    expect(settings.commissionRatePercent).toBe(35);
    expect(settings.platformFeePercent).toBe(10);
    expect(settings.attendanceLateGraceMinutes).toBe(15);
    expect(settings.escrowPaymentDeadlineHours).toBe(48);
    expect(settings.refundWindowDays).toBe(7);
    expect(settings.allowOnlineVideoRefund).toBe(false);
    expect(settings.studentFaultPenaltyPercent).toBe(15);
    expect(warnSpy).toHaveBeenCalledTimes(6);
  });

  it('4. Cache có hiệu lực trong TTL 60s và tự động đọc lại DB khi hết hạn', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'));

    const findManySpy = vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([
      { config_key: POLICY_CONFIG_KEYS.commissionRatePercent, config_value: '25', description: null, updated_at: new Date() },
    ]);

    const first = await getPolicySettings();
    const second = await getPolicySettings();
    expect(first.commissionRatePercent).toBe(25);
    expect(second.commissionRatePercent).toBe(25);
    expect(findManySpy).toHaveBeenCalledTimes(1);

    vi.advanceTimersByTime(POLICY_CACHE_TTL_MS + 1000);
    findManySpy.mockResolvedValueOnce([
      { config_key: POLICY_CONFIG_KEYS.commissionRatePercent, config_value: '40', description: null, updated_at: new Date() },
    ]);

    const third = await getPolicySettings();
    expect(third.commissionRatePercent).toBe(40);
    expect(findManySpy).toHaveBeenCalledTimes(2);
  });

  it('5. Khi DB lỗi sẽ trả về cache cũ (hoặc mặc định) mà không throw', async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date('2026-12-10T10:00:00.000Z'));
    vi.spyOn(console, 'warn').mockImplementation(() => {});

    const findManySpy = vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValueOnce([
      { config_key: POLICY_CONFIG_KEYS.platformFeePercent, config_value: '18', description: null, updated_at: new Date() },
    ]);

    const initial = await getPolicySettings();
    expect(initial.platformFeePercent).toBe(18);

    vi.advanceTimersByTime(POLICY_CACHE_TTL_MS + 500);
    findManySpy.mockRejectedValueOnce(new Error('DB connection lost'));

    const fallback = await getPolicySettings();
    expect(fallback.platformFeePercent).toBe(18);
  });

  it('6. updatePolicySettings validate chặt, upsert đúng key và xóa cache', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([]);
    const upsertMock = vi.fn().mockResolvedValue({});
    const txSpy = vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: unknown) => {
      const txClient = { systemConfig: { upsert: upsertMock } };
      return (fn as (tx: typeof txClient) => Promise<unknown>)(txClient);
    }) as typeof prisma.$transaction);

    await expect(updatePolicySettings({ commissionRatePercent: 85 })).rejects.toThrow(/không hợp lệ/);
    await expect(updatePolicySettings({ platformFeePercent: 60 })).rejects.toThrow(/không hợp lệ/);
    expect(txSpy).not.toHaveBeenCalled();

    const updated = await updatePolicySettings({
      commissionRatePercent: 28,
      attendanceLateGraceMinutes: 20,
      allowOnlineVideoRefund: true,
    });

    expect(updated.commissionRatePercent).toBe(28);
    expect(updated.attendanceLateGraceMinutes).toBe(20);
    expect(updated.allowOnlineVideoRefund).toBe(true);
    expect(upsertMock).toHaveBeenCalledTimes(3);
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { config_key: 'PLACEMENT_FEE_PERCENT' },
        update: expect.objectContaining({ config_value: '28' }),
      }),
    );
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { config_key: 'ONLINE_LATE_GRACE_MINUTES' },
        update: expect.objectContaining({ config_value: '20' }),
      }),
    );
    expect(upsertMock).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { config_key: 'ALLOW_ONLINE_VIDEO_REFUND' },
        update: expect.objectContaining({ config_value: 'true' }),
      }),
    );
    // Cache đã bị xóa -> getCachedPolicySettings quay về default cho tới lần fetch tiếp theo
    expect(getCachedPolicySettings().commissionRatePercent).toBe(DEFAULT_POLICY_SETTINGS.commissionRatePercent);
  });

  it('7. Helper computeRefundDeadline & computePercentAmount tính chính xác', () => {
    const assignedAt = new Date('2026-12-01T00:00:00.000Z');
    const deadline = computeRefundDeadline(assignedAt, { refundWindowDays: 10 });
    expect(deadline.toISOString()).toBe('2026-12-11T00:00:00.000Z');

    expect(computePercentAmount(500_000, 15)).toBe(75_000);
    expect(computePercentAmount(1_000_000, 35)).toBe(350_000);
  });

  it('8. bookingService.payBooking dùng platformFeePercent động (vd 15% -> gia sư nhận 85%)', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([
      { config_key: POLICY_CONFIG_KEYS.platformFeePercent, config_value: '15', description: null, updated_at: new Date() },
    ]);

    vi.spyOn(prisma.booking, 'findUnique').mockResolvedValue({
      booking_id: 'book-1',
      student_id: 'stu-1',
      course_id: 'course-1',
      status: 'pending',
      payment_status: 'pending',
      total_amount: 1_000_000,
      course: {
        course_id: 'course-1',
        title: 'Toán 12',
        type: 'online',
        status: 'published',
        tutor: { user_id: 'user-tutor-1' },
      },
    } as unknown as Awaited<ReturnType<typeof prisma.booking.findUnique>>);

    vi.spyOn(bookingRepository, 'findStudentProfileByUserId').mockResolvedValue({
      student_id: 'stu-1',
      user_id: 'user-stu-1',
    } as unknown as Awaited<ReturnType<typeof bookingRepository.findStudentProfileByUserId>>);

    vi.spyOn(prisma.wallet, 'findUnique').mockResolvedValue({
      wallet_id: 'wal-1',
      user_id: 'user-stu-1',
      balance: 2_000_000,
    } as unknown as Awaited<ReturnType<typeof prisma.wallet.findUnique>>);

    const walletUpsert = vi.fn().mockResolvedValue({});
    const txCreate = vi.fn().mockResolvedValue({});
    const bookingUpdateMany = vi.fn().mockResolvedValue({ count: 1 });
    const bookingFindUnique = vi.fn().mockResolvedValue({ booking_id: 'book-1', status: 'confirmed' });

    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: unknown) => {
      const tx = {
        wallet: {
          update: vi.fn().mockResolvedValue({}),
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
          upsert: walletUpsert,
        },
        transaction: { create: txCreate },
        booking: {
          update: vi.fn().mockResolvedValue({ booking_id: 'book-1', status: 'confirmed' }),
          updateMany: bookingUpdateMany,
          findUnique: bookingFindUnique,
        },
      };
      return (fn as (client: typeof tx) => Promise<unknown>)(tx);
    }) as typeof prisma.$transaction);

    const result = await bookingService.payBooking('book-1', 'user-stu-1');
    expect(result.status).toBe('confirmed');
    expect(walletUpsert).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { user_id: 'user-tutor-1' },
        create: expect.objectContaining({ balance: 850_000 }),
        update: expect.objectContaining({ balance: { increment: 850_000 } }),
      }),
    );
  });

  it('9. refundTicketController: giữ snapshot refund_deadline của lớp cũ khi tạo ticket, và dùng % phạt động khi Admin duyệt', async () => {
    vi.spyOn(prisma.systemConfig, 'findMany').mockResolvedValue([
      { config_key: POLICY_CONFIG_KEYS.refundWindowDays, config_value: '30', description: null, updated_at: new Date() },
      { config_key: POLICY_CONFIG_KEYS.studentFaultPenaltyPercent, config_value: '25', description: null, updated_at: new Date() },
    ]);

    // Lớp cũ có refund_deadline đã quá hạn -> dù policy mới là 30 ngày vẫn phải bị chặn
    const pastDeadline = new Date(Date.now() - 24 * 60 * 60 * 1000);
    const offlineClassModel = (prisma as unknown as { offlineClass: { findFirst: ReturnType<typeof vi.fn> } }).offlineClass;
    vi.spyOn(offlineClassModel, 'findFirst').mockResolvedValue({
      class_id: 'cls-old-1',
      status: 'ACTIVE',
      refund_deadline: pastDeadline,
      student: { user_id: 'user-1' },
      tutor: { user_id: 'tutor-1' },
      refund_tickets: [],
      payments: [],
    });

    const { res: createRes, statusMock: createStatus } = createMockResponse();
    await refundTicketController.createTicket(
      {
        user: { user_id: 'user-1' },
        params: { classId: 'cls-old-1' },
        body: { reason: 'Muốn hủy lớp' },
      } as unknown as Request,
      createRes,
    );
    expect(createStatus).toHaveBeenCalledWith(400);

    // Admin duyệt với studentFaultPenaltyPercent = 25% -> phạt 250k, hoàn 750k
    const refundTicketModel = (prisma as unknown as {
      refundTicket: { findUnique: ReturnType<typeof vi.fn>; update: ReturnType<typeof vi.fn> };
      offlineClass: { update: ReturnType<typeof vi.fn> };
      offlineClassPayment: { update: ReturnType<typeof vi.fn> };
      wallet: { upsert: ReturnType<typeof vi.fn> };
      transaction: { create: ReturnType<typeof vi.fn> };
    }).refundTicket;

    vi.spyOn(refundTicketModel, 'findUnique').mockResolvedValue({
      ticket_id: 'tkt-1',
      class_id: 'cls-1',
      status: 'PENDING',
      student_tuition_amount: 1_000_000,
      tutor_fee_amount: 350_000,
      offline_class: {
        status: 'ACTIVE',
        class_offline_code: '89513',
        student: { user_id: 'stu-u1' },
        tutor: { user_id: 'tut-u1' },
        payments: [],
      },
    });
    const ticketUpdateManySpy = vi.fn().mockResolvedValue({ count: 1 });
    const walletUpsertSpy = vi.fn().mockResolvedValue({});
    const txCreateSpy = vi.fn().mockResolvedValue({});
    vi.spyOn(prisma, '$transaction').mockImplementation((async (fn: unknown) => {
      const tx = {
        refundTicket: {
          updateMany: ticketUpdateManySpy,
          findUnique: vi.fn().mockResolvedValue({ ticket_id: 'tkt-1', status: 'COMPLETED' }),
        },
        offlineClass: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        offlineClassPayment: {
          updateMany: vi.fn().mockResolvedValue({ count: 1 }),
        },
        wallet: { upsert: walletUpsertSpy },
        transaction: { create: txCreateSpy },
        platformCommissionLog: {
          updateMany: vi.fn().mockResolvedValue({ count: 0 }),
          upsert: vi.fn().mockResolvedValue({}),
        },
      };
      return (fn as (client: typeof tx) => Promise<unknown>)(tx);
    }) as typeof prisma.$transaction);

    const { res: processRes, jsonMock: processJson } = createMockResponse();
    await refundTicketController.adminProcessTicket(
      {
        user: { user_id: 'admin-1', role: 'admin' },
        params: { ticketId: 'tkt-1' },
        body: { status: 'APPROVED', fault_type: 'STUDENT_FAULT', admin_note: 'OK' },
      } as unknown as Request,
      processRes,
    );

    expect(ticketUpdateManySpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          student_penalty_amount: 250_000,
          student_refund_amount: 750_000,
          tutor_penalty_amount: 0,
          tutor_refund_amount: 350_000,
        }),
      }),
    );
    expect(txCreateSpy).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          admin_note: 'OK',
        }),
      }),
    );
    expect(walletUpsertSpy).toHaveBeenCalled();
    expect(processJson).toHaveBeenCalledWith(expect.objectContaining({ message: expect.stringContaining('thành công') }));
  });

  it('9b. refundTicketController: trả 409, không hoàn tiền lần hai khi học phí đã được chốt hoàn sau thời hạn bảo hộ', async () => {
    const refundTicketModel = (prisma as unknown as {
      refundTicket: { findUnique: ReturnType<typeof vi.fn> };
    }).refundTicket;
    vi.spyOn(refundTicketModel, 'findUnique').mockResolvedValue({
      ticket_id: 'tkt-2',
      class_id: 'cls-2',
      status: 'PENDING',
      student_tuition_amount: 1_000_000,
      tutor_fee_amount: 350_000,
      offline_class: {
        status: 'ACTIVE',
        student: { user_id: 'stu-u1' },
        tutor: { user_id: 'tut-u1' },
        payments: [
          { payment_id: 'p-stu', type: 'STUDENT_TUITION', status: 'PARTIALLY_REFUNDED' },
          { payment_id: 'p-tut', type: 'TUTOR_PLACEMENT_FEE', status: 'PAID' },
        ],
      },
    });
    const txSpy = vi.spyOn(prisma, '$transaction').mockResolvedValue([] as never);

    const { res, statusMock } = createMockResponse();
    await refundTicketController.adminProcessTicket(
      {
        user: { user_id: 'admin-1', role: 'admin' },
        params: { ticketId: 'tkt-2' },
        body: { status: 'APPROVED', fault_type: 'TUTOR_FAULT' },
      } as unknown as Request,
      res,
    );

    expect(statusMock).toHaveBeenCalledWith(409);
    expect(txSpy).not.toHaveBeenCalled();
  });

  it('10. attendance.service: determineInitialStatus dùng ngưỡng đi trễ động', () => {
    const start = new Date('2026-12-10T08:00:00.000Z');
    const joinedAt810 = new Date('2026-12-10T08:10:00.000Z');

    expect(determineInitialStatus(start, joinedAt810, 15)).toBe('present');
    expect(determineInitialStatus(start, joinedAt810, 5)).toBe('late');
  });

  it('11. advisorPolicy: dùng số động, đủ 4 chunk mới (video_moderation, attendance, ai_privacy, copyright_payout) & getPolicyPercents', () => {
    const customPolicy: PolicySettings = {
      platformFeePercent: 12,
      commissionRatePercent: 30,
      studentCommissionPercent: 18,
      escrowPaymentDeadlineHours: 72,
      refundWindowDays: 10,
      studentFaultPenaltyPercent: 15,
      tutorFaultPenaltyPercent: 25,
      attendanceLateGraceMinutes: 20,
      allowOnlineVideoRefund: false,
    };

    const entries = getAdvisorPolicyEntries(customPolicy);
    expect(entries.map((e) => e.id)).toEqual([...ADVISOR_POLICY_IDS]);
    expect(ADVISOR_POLICY_IDS).toContain('video_moderation');
    expect(ADVISOR_POLICY_IDS).toContain('attendance');
    expect(ADVISOR_POLICY_IDS).toContain('ai_privacy');
    expect(ADVISOR_POLICY_IDS).toContain('copyright_payout');

    const byId = Object.fromEntries(entries.map((e) => [e.id, e.content]));
    expect(byId.buy_online_video).toContain('88%');
    expect(byId.buy_online_video).toContain('12%');
    expect(byId.escrow_48h).toContain('72 giờ');
    expect(byId.escrow_48h).toContain('30%');
    expect(byId.refund_7_days).toContain('10 ngày');
    expect(byId.refund_7_days).toContain('phạt 15%');
    expect(byId.refund_7_days).toContain('phạt 25%');
    expect(byId.refund_7_days).toContain('hoàn 82% học phí tháng đầu');
    expect(byId.escrow_48h).toContain('18% học phí tháng đầu từ học viên');
    expect(byId.attendance).toContain('20 phút');
    expect(byId.video_moderation).toContain('video_url');
    expect(byId.ai_privacy).toContain('Gemini');
    expect(byId.copyright_payout).toContain('88%');

    const docs = buildPolicyDocs(customPolicy);
    docs.forEach((doc) => {
      expect(doc.content.length).toBeLessThanOrEqual(900);
    });

    const percents = getPolicyPercents(customPolicy);
    expect(percents).toEqual(expect.arrayContaining([12, 88, 30, 18, 82, 15, 85, 25, 75, 100]));
  });
});
