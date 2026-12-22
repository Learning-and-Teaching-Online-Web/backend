import crypto from 'crypto';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import {
  cloneDefaultFaqTemplates,
  cloneDefaultSectionTemplates,
  type PolicyFaqTemplate,
  type PolicySectionTemplate,
} from './policyTemplates';

export const POLICY_CONFIG_KEYS = {
  platformFeePercent: 'PLATFORM_FEE_PERCENT',
  commissionRatePercent: 'PLACEMENT_FEE_PERCENT',
  studentCommissionPercent: 'STUDENT_COMMISSION_PERCENT',
  escrowPaymentDeadlineHours: 'ESCROW_DEADLINE_HOURS',
  refundWindowDays: 'REFUND_WINDOW_DAYS',
  studentFaultPenaltyPercent: 'STUDENT_FAULT_PENALTY_PERCENT',
  tutorFaultPenaltyPercent: 'TUTOR_FAULT_PENALTY_PERCENT',
  attendanceLateGraceMinutes: 'ONLINE_LATE_GRACE_MINUTES',
  allowOnlineVideoRefund: 'ALLOW_ONLINE_VIDEO_REFUND',
} as const;

export const POLICY_CONTENT_KEYS = {
  sections: 'POLICY_SECTIONS_JSON',
  faqs: 'POLICY_FAQS_JSON',
} as const;

const ALL_POLICY_CONTENT_KEYS = [
  POLICY_CONTENT_KEYS.sections,
  POLICY_CONTENT_KEYS.faqs,
] as const;

export interface PolicySettings {
  platformFeePercent: number;
  commissionRatePercent: number;
  /** Hoa hồng nền tảng thu từ học viên lớp Offline (% học phí tháng đầu), giữ lại khi hết thời hạn bảo hộ. */
  studentCommissionPercent: number;
  escrowPaymentDeadlineHours: number;
  refundWindowDays: number;
  studentFaultPenaltyPercent: number;
  tutorFaultPenaltyPercent: number;
  attendanceLateGraceMinutes: number;
  allowOnlineVideoRefund: boolean;
}

export type PolicyField = keyof PolicySettings;
export type NumericPolicyField = Exclude<PolicyField, 'allowOnlineVideoRefund'>;

interface NumericPolicyFieldMeta {
  kind: 'number';
  key: (typeof POLICY_CONFIG_KEYS)[NumericPolicyField];
  min: number;
  max: number;
  label: string;
  description: string;
}

interface BooleanPolicyFieldMeta {
  kind: 'boolean';
  key: (typeof POLICY_CONFIG_KEYS)['allowOnlineVideoRefund'];
  label: string;
  description: string;
}

type PolicyFieldMeta = NumericPolicyFieldMeta | BooleanPolicyFieldMeta;

const POLICY_FIELD_META: Record<PolicyField, PolicyFieldMeta> = {
  platformFeePercent: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.platformFeePercent,
    min: 0,
    max: 50,
    label: 'Phí nền tảng khóa Online/Video (%)',
    description: 'Tỷ lệ phần trăm phí nền tảng thu trên mỗi giao dịch mua khóa học Online/Video (0-50%).',
  },
  commissionRatePercent: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.commissionRatePercent,
    min: 0,
    max: 80,
    label: 'Phí nhận lớp Offline của gia sư (%)',
    description: 'Tỷ lệ phần trăm phí nhận lớp Offline gia sư phải nộp tính trên học phí tháng đầu (0-80%).',
  },
  studentCommissionPercent: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.studentCommissionPercent,
    min: 0,
    max: 50,
    label: 'Hoa hồng lớp Offline từ học viên (%)',
    description:
      'Tỷ lệ phần trăm học phí tháng đầu nền tảng giữ lại làm hoa hồng khi hết thời hạn bảo hộ mà không có khiếu nại; phần còn lại hoàn về ví học viên (0-50%).',
  },
  escrowPaymentDeadlineHours: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.escrowPaymentDeadlineHours,
    min: 1,
    max: 168,
    label: 'Thời hạn nộp tiền giữ chỗ ký quỹ (giờ)',
    description: 'Số giờ tối đa để học viên và gia sư hoàn tất nộp tiền giữ chỗ (escrow) sau khi giao lớp (1-168 giờ).',
  },
  refundWindowDays: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.refundWindowDays,
    min: 1,
    max: 30,
    label: 'Thời hạn gửi yêu cầu hoàn tiền (ngày)',
    description: 'Số ngày kể từ khi giao lớp Offline cho phép gửi yêu cầu hủy lớp/hoàn tiền (1-30 ngày).',
  },
  studentFaultPenaltyPercent: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.studentFaultPenaltyPercent,
    min: 0,
    max: 100,
    label: 'Mức phạt khi lỗi thuộc học viên (%)',
    description: 'Tỷ lệ phần trăm khấu trừ trên học phí khi Admin kết luận hủy lớp do lỗi học viên (0-100%).',
  },
  tutorFaultPenaltyPercent: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.tutorFaultPenaltyPercent,
    min: 0,
    max: 100,
    label: 'Mức phạt khi lỗi thuộc gia sư (%)',
    description: 'Tỷ lệ phần trăm khấu trừ trên phí nhận lớp khi Admin kết luận hủy lớp do lỗi gia sư (0-100%).',
  },
  attendanceLateGraceMinutes: {
    kind: 'number',
    key: POLICY_CONFIG_KEYS.attendanceLateGraceMinutes,
    min: 1,
    max: 60,
    label: 'Ngưỡng vào trễ điểm danh (phút)',
    description: 'Số phút tối đa kể từ giờ bắt đầu buổi học để tính đúng giờ (1-60 phút).',
  },
  allowOnlineVideoRefund: {
    kind: 'boolean',
    key: POLICY_CONFIG_KEYS.allowOnlineVideoRefund,
    label: 'Cho phép hoàn tiền khóa Online/Video',
    description: 'Bật/tắt chính sách cho phép hoàn tiền sau khi thanh toán khóa học Online/Video (mặc định tắt).',
  },
};

export interface PolicyConstraintMeta {
  kind: 'number' | 'boolean';
  min?: number;
  max?: number;
  label: string;
}

export const POLICY_FIELDS = Object.keys(POLICY_FIELD_META) as PolicyField[];
export const POLICY_FIELD_LIMITS: Readonly<Record<PolicyField, PolicyConstraintMeta>> =
  Object.fromEntries(
    POLICY_FIELDS.map((field) => {
      const meta = POLICY_FIELD_META[field];
      return [
        field,
        meta.kind === 'number'
          ? { kind: 'number', min: meta.min, max: meta.max, label: meta.label }
          : { kind: 'boolean', label: meta.label },
      ];
    }),
  ) as Record<PolicyField, PolicyConstraintMeta>;

const ALL_POLICY_KEYS = POLICY_FIELDS.map((field) => POLICY_FIELD_META[field].key);
const KEY_TO_FIELD = new Map<string, PolicyField>(
  POLICY_FIELDS.map((field) => [POLICY_FIELD_META[field].key, field]),
);

export const DEFAULT_POLICY_SETTINGS: Readonly<PolicySettings> = {
  platformFeePercent: 10,
  commissionRatePercent: 35,
  studentCommissionPercent: 15,
  escrowPaymentDeadlineHours: 48,
  refundWindowDays: 7,
  studentFaultPenaltyPercent: 20,
  tutorFaultPenaltyPercent: 20,
  attendanceLateGraceMinutes: 15,
  allowOnlineVideoRefund: false,
};

export const POLICY_CACHE_TTL_MS = 60_000;

export interface SystemConfigRow {
  config_key: string;
  config_value: string | null;
  updated_at?: Date | string | null;
}

export interface PolicyMeta {
  settings: PolicySettings;
  sections: PolicySectionTemplate[];
  faqs: PolicyFaqTemplate[];
  updated_at: Date | null;
  version: string;
}

let cachedPolicy: PolicySettings | null = null;
let cachedSections: PolicySectionTemplate[] | null = null;
let cachedFaqs: PolicyFaqTemplate[] | null = null;
let cachedUpdatedAt: Date | null = null;
let cachedAtMs = 0;
let inflightFetch: Promise<PolicyMeta> | null = null;

export function getPolicyFieldMeta(): Readonly<Record<PolicyField, PolicyFieldMeta>> {
  return POLICY_FIELD_META;
}

export function isValidPolicyValue(field: NumericPolicyField, value: number): boolean {
  const meta = POLICY_FIELD_META[field];
  if (meta.kind !== 'number') return false;
  return Number.isFinite(value) && value >= meta.min && value <= meta.max;
}

function parseBooleanConfig(raw: string): boolean | null {
  const normalized = raw.trim().toLowerCase();
  if (normalized === 'true') return true;
  if (normalized === 'false') return false;
  return null;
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

    const meta = POLICY_FIELD_META[field];
    if (meta.kind === 'boolean') {
      const parsedBool = parseBooleanConfig(raw);
      if (parsedBool === null) {
        console.warn(
          `[systemConfig] Bỏ qua cấu hình ${row.config_key}="${row.config_value}" (yêu cầu true hoặc false), dùng mặc định ${fallback[field]}.`,
        );
        continue;
      }
      result.allowOnlineVideoRefund = parsedBool;
      continue;
    }

    const numericField = field as NumericPolicyField;
    const parsed = Number(raw);
    if (!isValidPolicyValue(numericField, parsed)) {
      console.warn(
        `[systemConfig] Bỏ qua cấu hình ${row.config_key}="${row.config_value}" (yêu cầu số trong khoảng ${meta.min}..${meta.max}), dùng mặc định ${fallback[numericField]}.`,
      );
      continue;
    }

    result[numericField] = parsed;
  }

  return result;
}

export function invalidatePolicyCache(): void {
  cachedPolicy = null;
  cachedSections = null;
  cachedFaqs = null;
  cachedUpdatedAt = null;
  cachedAtMs = 0;
}

export function computePolicyVersion(
  settings: PolicySettings,
  sections?: ReadonlyArray<PolicySectionTemplate> | null,
  faqs?: ReadonlyArray<PolicyFaqTemplate> | null,
): string {
  const ordered: Record<string, number | boolean> = {};
  for (const field of [...POLICY_FIELDS].sort()) {
    ordered[field] = settings[field];
  }
  const payload =
    sections || faqs
      ? {
          settings: ordered,
          ...(sections ? { sections } : {}),
          ...(faqs ? { faqs } : {}),
        }
      : ordered;
  return crypto.createHash('sha1').update(JSON.stringify(payload)).digest('hex').slice(0, 8);
}

const ALL_CONTENT_KEY_SET = new Set<string>(ALL_POLICY_CONTENT_KEYS);

function parsePolicySectionsJson(raw: string | null | undefined): PolicySectionTemplate[] | null {
  if (!raw || raw.trim() === '') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed) || parsed.length === 0) return null;
    const valid = parsed.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.id === 'string' &&
        item.id.trim().length > 0 &&
        typeof item.title === 'string' &&
        item.title.trim().length > 0 &&
        typeof item.content === 'string' &&
        item.content.trim().length > 0,
    );
    if (!valid) return null;
    return parsed.map((item) => ({
      id: item.id.trim(),
      title: item.title.trim(),
      content: item.content.trim(),
    }));
  } catch (error) {
    console.warn('[systemConfig] Lỗi parse POLICY_SECTIONS_JSON, dùng mặc định:', error);
    return null;
  }
}

function parsePolicyFaqsJson(raw: string | null | undefined): PolicyFaqTemplate[] | null {
  if (!raw || raw.trim() === '') return null;
  try {
    const parsed = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    const valid = parsed.every(
      (item) =>
        item &&
        typeof item === 'object' &&
        typeof item.question === 'string' &&
        item.question.trim().length > 0 &&
        typeof item.answer === 'string' &&
        item.answer.trim().length > 0,
    );
    if (!valid) return null;
    return parsed.map((item, idx) => ({
      id:
        typeof item.id === 'string' && item.id.trim().length > 0
          ? item.id.trim()
          : `faq-${idx + 1}`,
      question: item.question.trim(),
      answer: item.answer.trim(),
    }));
  } catch (error) {
    console.warn('[systemConfig] Lỗi parse POLICY_FAQS_JSON, dùng mặc định:', error);
    return null;
  }
}

function resolveMaxUpdatedAt(rows: ReadonlyArray<SystemConfigRow>): Date | null {
  let maxMs = 0;
  for (const row of rows) {
    const isKnownKey = KEY_TO_FIELD.has(row.config_key) || ALL_CONTENT_KEY_SET.has(row.config_key);
    if (!isKnownKey || !row.updated_at) continue;
    const ms = row.updated_at instanceof Date ? row.updated_at.getTime() : new Date(row.updated_at).getTime();
    if (Number.isFinite(ms) && ms > maxMs) {
      maxMs = ms;
    }
  }
  return maxMs > 0 ? new Date(maxMs) : null;
}

export function getCachedPolicySettings(): PolicySettings {
  if (cachedPolicy) {
    return { ...cachedPolicy };
  }
  return getDefaultPolicySettings();
}

export function getCachedPolicySections(): PolicySectionTemplate[] {
  return (cachedSections ?? cloneDefaultSectionTemplates()).map((item) => ({ ...item }));
}

export function getCachedPolicyFaqs(): PolicyFaqTemplate[] {
  return (cachedFaqs ?? cloneDefaultFaqTemplates()).map((item) => ({ ...item }));
}

export async function getPolicyMeta(): Promise<PolicyMeta> {
  const now = Date.now();
  if (cachedPolicy && now - cachedAtMs < POLICY_CACHE_TTL_MS) {
    const sections = getCachedPolicySections();
    const faqs = getCachedPolicyFaqs();
    return {
      settings: { ...cachedPolicy },
      sections,
      faqs,
      updated_at: cachedUpdatedAt,
      version: computePolicyVersion(cachedPolicy, cachedSections, cachedFaqs),
    };
  }

  if (inflightFetch) {
    return inflightFetch;
  }

  inflightFetch = (async (): Promise<PolicyMeta> => {
    try {
      const rows = await prisma.systemConfig.findMany({
        where: { config_key: { in: [...ALL_POLICY_KEYS, ...ALL_POLICY_CONTENT_KEYS] } },
        select: { config_key: true, config_value: true, updated_at: true },
      });
      const parsed = parsePolicyRows(rows, getDefaultPolicySettings());
      const sectionsRow = rows.find((r) => r.config_key === POLICY_CONTENT_KEYS.sections);
      const faqsRow = rows.find((r) => r.config_key === POLICY_CONTENT_KEYS.faqs);
      const customSections = parsePolicySectionsJson(sectionsRow?.config_value);
      const customFaqs = parsePolicyFaqsJson(faqsRow?.config_value);
      const updatedAt = resolveMaxUpdatedAt(rows);

      cachedPolicy = parsed;
      cachedSections = customSections;
      cachedFaqs = customFaqs;
      cachedUpdatedAt = updatedAt;
      cachedAtMs = Date.now();

      return {
        settings: { ...parsed },
        sections: getCachedPolicySections(),
        faqs: getCachedPolicyFaqs(),
        updated_at: updatedAt,
        version: computePolicyVersion(parsed, customSections, customFaqs),
      };
    } catch (error) {
      console.warn('[systemConfig] Lỗi đọc system_configs, dùng cache/mặc định:', error);
      const fallback = getCachedPolicySettings();
      return {
        settings: fallback,
        sections: getCachedPolicySections(),
        faqs: getCachedPolicyFaqs(),
        updated_at: cachedUpdatedAt,
        version: computePolicyVersion(fallback, cachedSections, cachedFaqs),
      };
    } finally {
      inflightFetch = null;
    }
  })();

  return inflightFetch;
}

export async function getPolicySettings(): Promise<PolicySettings> {
  const meta = await getPolicyMeta();
  return meta.settings;
}

export interface UpdatePolicyBundleInput {
  settingsPatch?: Partial<PolicySettings>;
  sections?: PolicySectionTemplate[];
  faqs?: PolicyFaqTemplate[];
}

export interface UpdatePolicyBundleResult {
  settings: PolicySettings;
  sections: PolicySectionTemplate[];
  faqs: PolicyFaqTemplate[];
  version: string;
}

export async function updatePolicyConfig(
  input: UpdatePolicyBundleInput,
): Promise<UpdatePolicyBundleResult> {
  const settingsPatch = input.settingsPatch ?? {};
  const entries = (
    Object.entries(settingsPatch) as Array<[PolicyField, PolicySettings[PolicyField] | undefined]>
  ).filter(([field, value]) => field in POLICY_FIELD_META && value !== undefined);

  for (const [field, value] of entries) {
    const meta = POLICY_FIELD_META[field];
    if (meta.kind === 'boolean') {
      if (typeof value !== 'boolean') {
        throw new Error(
          `Giá trị cấu hình "${meta.label}" (${meta.key}) không hợp lệ. Yêu cầu kiểu boolean (true/false).`,
        );
      }
      continue;
    }

    const numericField = field as NumericPolicyField;
    if (typeof value !== 'number' || !isValidPolicyValue(numericField, value)) {
      throw new Error(
        `Giá trị cấu hình "${meta.label}" (${meta.key}) không hợp lệ. Yêu cầu số trong khoảng ${meta.min} đến ${meta.max}.`,
      );
    }
  }

  const currentMeta = await getPolicyMeta();
  const hasSettings = entries.length > 0;
  const hasSections = input.sections !== undefined;
  const hasFaqs = input.faqs !== undefined;

  if (!hasSettings && !hasSections && !hasFaqs) {
    return {
      settings: currentMeta.settings,
      sections: currentMeta.sections,
      faqs: currentMeta.faqs,
      version: currentMeta.version,
    };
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

    if (hasSections && input.sections) {
      await tx.systemConfig.upsert({
        where: { config_key: POLICY_CONTENT_KEYS.sections },
        update: {
          config_value: JSON.stringify(input.sections),
          description: 'Danh sách nội dung Điều khoản sử dụng, Bảo mật & Chính sách hoàn tiền (JSON).',
          updated_at: now,
        },
        create: {
          config_key: POLICY_CONTENT_KEYS.sections,
          config_value: JSON.stringify(input.sections),
          description: 'Danh sách nội dung Điều khoản sử dụng, Bảo mật & Chính sách hoàn tiền (JSON).',
          updated_at: now,
        },
      });
    }

    if (hasFaqs && input.faqs) {
      await tx.systemConfig.upsert({
        where: { config_key: POLICY_CONTENT_KEYS.faqs },
        update: {
          config_value: JSON.stringify(input.faqs),
          description: 'Danh sách câu hỏi thường gặp /faq (JSON).',
          updated_at: now,
        },
        create: {
          config_key: POLICY_CONTENT_KEYS.faqs,
          config_value: JSON.stringify(input.faqs),
          description: 'Danh sách câu hỏi thường gặp /faq (JSON).',
          updated_at: now,
        },
      });
    }
  });

  const nextSettings: PolicySettings = { ...currentMeta.settings };
  for (const [field, value] of entries) {
    if (field === 'allowOnlineVideoRefund' && typeof value === 'boolean') {
      nextSettings.allowOnlineVideoRefund = value;
    } else if (field !== 'allowOnlineVideoRefund' && typeof value === 'number') {
      nextSettings[field] = value;
    }
  }

  const nextSections = hasSections && input.sections ? input.sections : currentMeta.sections;
  const nextFaqs = hasFaqs && input.faqs ? input.faqs : currentMeta.faqs;
  const customSectionsForHash = hasSections ? input.sections : cachedSections;
  const customFaqsForHash = hasFaqs ? input.faqs : cachedFaqs;

  invalidatePolicyCache();
  return {
    settings: nextSettings,
    sections: nextSections.map((item) => ({ ...item })),
    faqs: nextFaqs.map((item) => ({ ...item })),
    version: computePolicyVersion(nextSettings, customSectionsForHash, customFaqsForHash),
  };
}

export async function updatePolicySettings(
  patch: Partial<PolicySettings>,
): Promise<PolicySettings> {
  const result = await updatePolicyConfig({ settingsPatch: patch });
  return result.settings;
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

export interface SnakePolicySettings {
  platform_fee_percent: number;
  commission_rate_percent: number;
  student_commission_percent: number;
  escrow_payment_deadline_hours: number;
  refund_window_days: number;
  student_fault_penalty_percent: number;
  tutor_fault_penalty_percent: number;
  attendance_late_grace_minutes: number;
  allow_online_video_refund: boolean;
}

export const SNAKE_TO_POLICY_FIELD: Readonly<Record<keyof SnakePolicySettings, PolicyField>> = {
  platform_fee_percent: 'platformFeePercent',
  commission_rate_percent: 'commissionRatePercent',
  student_commission_percent: 'studentCommissionPercent',
  escrow_payment_deadline_hours: 'escrowPaymentDeadlineHours',
  refund_window_days: 'refundWindowDays',
  student_fault_penalty_percent: 'studentFaultPenaltyPercent',
  tutor_fault_penalty_percent: 'tutorFaultPenaltyPercent',
  attendance_late_grace_minutes: 'attendanceLateGraceMinutes',
  allow_online_video_refund: 'allowOnlineVideoRefund',
};

export function toSnakePolicySettings(settings: PolicySettings): SnakePolicySettings {
  return {
    platform_fee_percent: settings.platformFeePercent,
    commission_rate_percent: settings.commissionRatePercent,
    student_commission_percent: settings.studentCommissionPercent,
    escrow_payment_deadline_hours: settings.escrowPaymentDeadlineHours,
    refund_window_days: settings.refundWindowDays,
    student_fault_penalty_percent: settings.studentFaultPenaltyPercent,
    tutor_fault_penalty_percent: settings.tutorFaultPenaltyPercent,
    attendance_late_grace_minutes: settings.attendanceLateGraceMinutes,
    allow_online_video_refund: settings.allowOnlineVideoRefund,
  };
}
