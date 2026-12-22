import type { AdvisorIndexChunk } from '../types/advisor.types';
import { hashContent } from '../utils/advisorText';
import {
  resolvePolicyPlaceholders,
  type PolicyFaqTemplate,
  type PolicySectionTemplate,
} from './policyTemplates';
import {
  getCachedPolicyFaqs,
  getCachedPolicySections,
  getCachedPolicySettings,
  type PolicySettings,
} from './systemConfig.service';

/**
 * Kho chính sách & quy trình cho Chatbox AI tư vấn [BE-ADV-03] & [BE-POL-01].
 * Mỗi chính sách là 1 chunk riêng để RAG tìm được theo câu hỏi ("hủy lớp thì mất bao nhiêu?").
 * Con số lấy động từ systemConfig.service.ts (fallback về mặc định khi chưa có trong system_configs).
 */

export const ADVISOR_POLICY_IDS = [
  'buy_online_video',
  'wallet',
  'offline_flow',
  'escrow_48h',
  'refund_7_days',
  'role_restrictions',
  'free_course',
  'video_moderation',
  'attendance',
  'ai_privacy',
  'copyright_payout'
] as const;
export type AdvisorPolicyId = (typeof ADVISOR_POLICY_IDS)[number];

/** Gia sư nhận 90% học phí khóa Online/Video, nền tảng thu 10% (booking.service.ts). */
export const PLATFORM_FEE_PERCENT = 10;
export const TUTOR_SHARE_PERCENT = 90;
/** Phí nhận lớp của gia sư học Offline: 35% học phí tháng đầu (classRequest.controller.ts). */
export const PLACEMENT_FEE_PERCENT = 35;
/** Số ngày được gửi yêu cầu hủy lớp/hoàn tiền kể từ ngày giao lớp (refundTicket.controller.ts). */
export const REFUND_WINDOW_DAYS = 7;
/** Hoa hồng nền tảng thu từ học viên lớp Offline: 15% học phí tháng đầu (hoàn 85% khi hết hạn bảo hộ). */
export const STUDENT_COMMISSION_PERCENT = 15;
/** Phạt khi lỗi thuộc Học viên: 20% học phí. */
export const STUDENT_FAULT_PENALTY_PERCENT = 20;
/** Phạt khi lỗi thuộc Gia sư: 20% phí nhận lớp. */
export const TUTOR_FAULT_PENALTY_PERCENT = 20;

export interface AdvisorPolicyEntry {
  id: AdvisorPolicyId;
  title: string;
  content: string;
}

export interface PolicyFaq {
  id?: string;
  question: string;
  answer: string;
}

/** Các tỉ lệ phần trăm hợp lệ theo chính sách hiện tại (dùng cho grounding guard). */
export function getPolicyPercents(policy: PolicySettings = getCachedPolicySettings()): number[] {
  return [
    policy.platformFeePercent,
    100 - policy.platformFeePercent,
    policy.commissionRatePercent,
    policy.studentCommissionPercent,
    100 - policy.studentCommissionPercent,
    policy.studentFaultPenaltyPercent,
    policy.tutorFaultPenaltyPercent,
    100 - policy.studentFaultPenaltyPercent,
    100 - policy.tutorFaultPenaltyPercent,
    100
  ];
}

/** Dựng lại mỗi lần gọi để mọi con số & nội dung chính sách luôn theo cấu hình hiện tại (system_configs). */
export function getAdvisorPolicyEntries(
  policy: PolicySettings = getCachedPolicySettings(),
  templates: ReadonlyArray<PolicySectionTemplate> = getCachedPolicySections()
): AdvisorPolicyEntry[] {
  return templates.map((entry) => ({
    id: entry.id as AdvisorPolicyId,
    title: resolvePolicyPlaceholders(entry.title, policy),
    content: resolvePolicyPlaceholders(entry.content, policy),
  }));
}

/** Chuyển kho chính sách thành các chunk để embed (mỗi chính sách 1 chunk, entity_key = id chính sách). */
export function buildPolicyDocs(
  policy: PolicySettings = getCachedPolicySettings(),
  templates: ReadonlyArray<PolicySectionTemplate> = getCachedPolicySections()
): AdvisorIndexChunk[] {
  return getAdvisorPolicyEntries(policy, templates).map((entry) => {
    const content = `${entry.title}. ${entry.content}`;
    return {
      entity_type: 'policy',
      entity_key: entry.id,
      chunk_index: 0,
      content,
      content_hash: hashContent(content)
    };
  });
}

/** Danh sách câu hỏi thường gặp dùng cho trang chính sách công khai (đồng bộ với system_configs). */
export function getPolicyFaqs(
  policy: PolicySettings = getCachedPolicySettings(),
  templates: ReadonlyArray<PolicyFaqTemplate> = getCachedPolicyFaqs()
): PolicyFaq[] {
  return templates.map((faq) => ({
    ...(faq.id ? { id: faq.id } : {}),
    question: resolvePolicyPlaceholders(faq.question, policy),
    answer: resolvePolicyPlaceholders(faq.answer, policy),
  }));
}
