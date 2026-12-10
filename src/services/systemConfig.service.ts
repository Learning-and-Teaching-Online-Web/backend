import { env } from '../config/env';
import { prisma } from '../config/prisma';

export const POLICY_CONFIG_KEYS = {
  platformFeePercent: 'PLATFORM_FEE_PERCENT',
  commissionRatePercent: 'COMMISSION_RATE',
  escrowPaymentDeadlineHours: 'ESCROW_PAYMENT_DEADLINE_HOURS',
  refundWindowDays: 'REFUND_WINDOW_DAYS',
  studentFaultPenaltyPercent: 'STUDENT_FAULT_PENALTY_PERCENT',
  tutorFaultPenaltyPercent: 'TUTOR_FAULT_PENALTY_PERCENT',
  attendanceLateGraceMinutes: 'ATTENDANCE_LATE_GRACE_MINUTES',
} as const;

export interface PolicySettings {
  platformFeePercent: number;
  commissionRatePercent: number;
  escrowPaymentDeadlineHours: number;
  refundWindowDays: number;
  studentFaultPenaltyPercent: number;
  tutorFaultPenaltyPercent: number;
  attendanceLateGraceMinutes: number;
}

export type PolicyField = keyof PolicySettings;

interface PolicyFieldMeta {
  key: (typeof POLICY_CONFIG_KEYS)[PolicyField];
  min: number;
  max: number;
  label: string;
  description: string;
}

const POLICY_FIELD_META: Record<PolicyField, PolicyFieldMeta> = {
  platformFeePercent: {
    key: POLICY_CONFIG_KEYS.platformFeePercent,
    min: 0,
    max: 100,
    label: 'Phí nền tảng khóa Online/Video (%)',
    description: 'Tỷ lệ phần trăm phí nền tảng thu trên mỗi giao dịch mua khóa học Online/Video.',
  },
  commissionRatePercent: {
    key: POLICY_CONFIG_KEYS.commissionRatePercent,
    min: 0,
    max: 100,
    label: 'Phí nhận lớp Offline của gia sư (%)',
    description: 'Tỷ lệ phần trăm phí nhận lớp Offline gia sư phải nộp tính trên học phí tháng đầu.',
  },
  escrowPaymentDeadlineHours: {
    key: POLICY_CONFIG_KEYS.escrowPaymentDeadlineHours,
    min: 1,
    max: 720,
    label: 'Thời hạn nộp tiền giữ chỗ ký quỹ (giờ)',
    description: 'Số giờ tối đa để học viên và gia sư hoàn tất nộp tiền giữ chỗ (escrow) sau khi giao lớp.',
  },
  refundWindowDays: {
    key: POLICY_CONFIG_KEYS.refundWindowDays,
    min: 0,
    max: 90,
    label: 'Thời hạn gửi yêu cầu hoàn tiền (ngày)',
    description: 'Số ngày kể từ khi giao lớp Offline cho phép gửi yêu cầu hủy lớp/hoàn tiền.',
  },
  studentFaultPenaltyPercent: {
    key: POLICY_CONFIG_KEYS.studentFaultPenaltyPercent,
    min: 0,
    max: 100,
    label: 'Mức phạt khi lỗi thuộc học viên (%)',
    description: 'Tỷ lệ phần trăm khấu trừ trên học phí khi Admin kết luận hủy lớp do lỗi học viên.',
  },
  tutorFaultPenaltyPercent: {
    key: POLICY_CONFIG_KEYS.tutorFaultPenaltyPercent,
    min: 0,
    max: 100,
    label: 'Mức phạt khi lỗi thuộc gia sư (%)',
    description: 'Tỷ lệ phần trăm khấu trừ trên phí nhận lớp khi Admin kết luận hủy lớp do lỗi gia sư.',
  },
  attendanceLateGraceMinutes: {
    key: POLICY_CONFIG_KEYS.attendanceLateGraceMinutes,
    min: 0,
    max: 180,
    label: 'Ngưỡng vào trễ điểm danh (phút)',
    description: 'Số phút tối đa kể từ giờ bắt đầu buổi học để tính đúng giờ (quá ngưỡng sẽ tính trễ).',
  },
};

const POLICY_FIELDS = Object.keys(POLICY_FIELD_META) as PolicyField[];
const ALL_POLICY_KEYS = POLICY_FIELDS.map((field) => POLICY_FIELD_META[field].key);
const KEY_TO_FIELD = new Map<string, PolicyField>(
  POLICY_FIELDS.map((field) => [POLICY_FIELD_META[field].key, field]),
);

export const DEFAULT_POLICY_SETTINGS: Readonly<PolicySettings> = {
  platformFeePercent: 10,
  commissionRatePercent: 35,
  escrowPaymentDeadlineHours: 48,
  refundWindowDays: 7,
  studentFaultPenaltyPercent: 10,
  tutorFaultPenaltyPercent: 20,
  attendanceLateGraceMinutes: 15,
};

export const POLICY_CACHE_TTL_MS = 60_000;

export interface SystemConfigRow {
  config_key: string;
  config_value: string | null;
}

let cachedPolicy: PolicySettings | null = null;
let cachedAtMs = 0;
let inflightFetch: Promise<PolicySettings> | null = null;

export function isValidPolicyValue(field: PolicyField, value: number): boolean {
  const { min, max } = POLICY_FIELD_META[field];
  return Number.isFinite(value) && value >= min && value <= max;
}

export function getDefaultPolicySettings(): PolicySettings {
  const envHours = Number(env.escrowPaymentDeadlineHours);
  return {
    ...DEFAULT_POLICY_SETTINGS,
    escrowPaymentDeadlineHours: isValidPolicyValue('escrowPaymentDeadlineHours', envHours)
      ? envHours
      : DEFAULT_POLICY_SETTINGS.escrowPaymentDeadlineHours,
  };
}

export function parsePolicyRows(
  rows: ReadonlyArray<SystemConfigRow>,
  fallback: PolicySettings = getDefaultPolicySettings(),
): PolicySettings {
  const result: PolicySettings = { ...fallback };

  for (const row of rows) {
    const field = KEY_TO_FIELD.get(row.config_key);
    if (!field) continue;

    const raw = row.config_value?.trim() ?? '';
    if (!raw) continue;

    const parsed = Number(raw);
    if (!isValidPolicyValue(field, parsed)) {
      const { min, max } = POLICY_FIELD_META[field];
      console.warn(
        `[systemConfig] Bỏ qua cấu hình ${row.config_key}="${row.config_value}" (yêu cầu số trong khoảng ${min}..${max}), dùng mặc định ${fallback[field]}.`,
      );
      continue;
    }

    result[field] = parsed;
  }

  return result;
}

export function invalidatePolicyCache(): void {
  cachedPolicy = null;
  cachedAtMs = 0;
}

export function getCachedPolicySettings(): PolicySettings {
  if (cachedPolicy) {
    return { ...cachedPolicy };
  }
  return getDefaultPolicySettings();
}

export async function getPolicySettings(): Promise<PolicySettings> {
  const now = Date.now();
  if (cachedPolicy && now - cachedAtMs < POLICY_CACHE_TTL_MS) {
    return { ...cachedPolicy };
  }

  if (inflightFetch) {
    return inflightFetch;
  }

  inflightFetch = (async () => {
    try {
      const rows = await prisma.systemConfig.findMany({
        where: { config_key: { in: ALL_POLICY_KEYS } },
        select: { config_key: true, config_value: true },
      });
      const parsed = parsePolicyRows(rows, getDefaultPolicySettings());
      cachedPolicy = parsed;
      cachedAtMs = Date.now();
      return { ...parsed };
    } catch (error) {
      console.warn('[systemConfig] Lỗi đọc system_configs, dùng cache/mặc định:', error);
      return getCachedPolicySettings();
    } finally {
      inflightFetch = null;
    }
  })();

  return inflightFetch;
}

export async function updatePolicySettings(
  patch: Partial<PolicySettings>,
): Promise<PolicySettings> {
  const entries = (Object.entries(patch) as Array<[PolicyField, number | undefined]>).filter(
    ([field, value]) => field in POLICY_FIELD_META && value !== undefined,
  );

  for (const [field, value] of entries) {
    const meta = POLICY_FIELD_META[field];
    if (typeof value !== 'number' || !isValidPolicyValue(field, value)) {
      throw new Error(
        `Giá trị cấu hình "${meta.label}" (${meta.key}) không hợp lệ. Yêu cầu số trong khoảng ${meta.min} đến ${meta.max}.`,
      );
    }
  }

  const current = await getPolicySettings();
  if (entries.length === 0) {
    return current;
  }

  const now = new Date();
  await prisma.$transaction(async (tx) => {
    for (const [field, value] of entries) {
      const meta = POLICY_FIELD_META[field];
      await tx.systemConfig.upsert({
        where: { config_key: meta.key },
        update: {
          config_value: String(value),
          description: meta.description,
          updated_at: now,
        },
        create: {
          config_key: meta.key,
          config_value: String(value),
          description: meta.description,
          updated_at: now,
        },
      });
    }
  });

  const nextSettings: PolicySettings = { ...current };
  for (const [field, value] of entries) {
    if (typeof value === 'number') {
      nextSettings[field] = value;
    }
  }

  invalidatePolicyCache();
  return nextSettings;
}

export function computePercentAmount(amount: number, percent: number): number {
  return Math.round(amount * percent) / 100;
}

export function computeRefundDeadline(
  assignedAt: Date,
  policy: Pick<PolicySettings, 'refundWindowDays'>,
): Date {
  return new Date(assignedAt.getTime() + policy.refundWindowDays * 24 * 60 * 60 * 1000);
}

export function getEffectiveEscrowDeadlineMinutes(
  policy: Pick<PolicySettings, 'escrowPaymentDeadlineHours'>,
): number {
  const rawMinutes = process.env.ESCROW_PAYMENT_DEADLINE_MINUTES;
  if (rawMinutes !== undefined && rawMinutes.trim() !== '') {
    const parsed = Number(rawMinutes);
    if (Number.isFinite(parsed) && parsed > 0) {
      return parsed;
    }
  }
  return policy.escrowPaymentDeadlineHours * 60;
}

export function computeEscrowPaymentDeadline(
  from: Date,
  policy: Pick<PolicySettings, 'escrowPaymentDeadlineHours'>,
): Date {
  const minutes = getEffectiveEscrowDeadlineMinutes(policy);
  return new Date(from.getTime() + minutes * 60 * 1000);
}
