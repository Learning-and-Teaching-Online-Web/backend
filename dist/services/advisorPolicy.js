"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.TUTOR_FAULT_PENALTY_PERCENT = exports.STUDENT_FAULT_PENALTY_PERCENT = exports.STUDENT_COMMISSION_PERCENT = exports.REFUND_WINDOW_DAYS = exports.PLACEMENT_FEE_PERCENT = exports.TUTOR_SHARE_PERCENT = exports.PLATFORM_FEE_PERCENT = exports.ADVISOR_POLICY_IDS = void 0;
exports.getPolicyPercents = getPolicyPercents;
exports.getAdvisorPolicyEntries = getAdvisorPolicyEntries;
exports.buildPolicyDocs = buildPolicyDocs;
exports.getPolicyFaqs = getPolicyFaqs;
const advisorText_1 = require("../utils/advisorText");
const policyTemplates_1 = require("./policyTemplates");
const systemConfig_service_1 = require("./systemConfig.service");
/**
 * Kho chính sách & quy trình cho Chatbox AI tư vấn [BE-ADV-03] & [BE-POL-01].
 * Mỗi chính sách là 1 chunk riêng để RAG tìm được theo câu hỏi ("hủy lớp thì mất bao nhiêu?").
 * Con số lấy động từ systemConfig.service.ts (fallback về mặc định khi chưa có trong system_configs).
 */
exports.ADVISOR_POLICY_IDS = [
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
];
/** Gia sư nhận 90% học phí khóa Online/Video, nền tảng thu 10% (booking.service.ts). */
exports.PLATFORM_FEE_PERCENT = 10;
exports.TUTOR_SHARE_PERCENT = 90;
/** Phí nhận lớp của gia sư học Offline: 35% học phí tháng đầu (classRequest.controller.ts). */
exports.PLACEMENT_FEE_PERCENT = 35;
/** Số ngày được gửi yêu cầu hủy lớp/hoàn tiền kể từ ngày giao lớp (refundTicket.controller.ts). */
exports.REFUND_WINDOW_DAYS = 7;
/** Hoa hồng nền tảng thu từ học viên lớp Offline: 15% học phí tháng đầu (hoàn 85% khi hết hạn bảo hộ). */
exports.STUDENT_COMMISSION_PERCENT = 15;
/** Phạt khi lỗi thuộc Học viên: 20% học phí. */
exports.STUDENT_FAULT_PENALTY_PERCENT = 20;
/** Phạt khi lỗi thuộc Gia sư: 20% phí nhận lớp. */
exports.TUTOR_FAULT_PENALTY_PERCENT = 20;
/** Các tỉ lệ phần trăm hợp lệ theo chính sách hiện tại (dùng cho grounding guard). */
function getPolicyPercents(policy = (0, systemConfig_service_1.getCachedPolicySettings)()) {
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
function getAdvisorPolicyEntries(policy = (0, systemConfig_service_1.getCachedPolicySettings)(), templates = (0, systemConfig_service_1.getCachedPolicySections)()) {
    return templates.map((entry) => ({
        id: entry.id,
        title: (0, policyTemplates_1.resolvePolicyPlaceholders)(entry.title, policy),
        content: (0, policyTemplates_1.resolvePolicyPlaceholders)(entry.content, policy),
    }));
}
/** Chuyển kho chính sách thành các chunk để embed (mỗi chính sách 1 chunk, entity_key = id chính sách). */
function buildPolicyDocs(policy = (0, systemConfig_service_1.getCachedPolicySettings)(), templates = (0, systemConfig_service_1.getCachedPolicySections)()) {
    return getAdvisorPolicyEntries(policy, templates).map((entry) => {
        const content = `${entry.title}. ${entry.content}`;
        return {
            entity_type: 'policy',
            entity_key: entry.id,
            chunk_index: 0,
            content,
            content_hash: (0, advisorText_1.hashContent)(content)
        };
    });
}
/** Danh sách câu hỏi thường gặp dùng cho trang chính sách công khai (đồng bộ với system_configs). */
function getPolicyFaqs(policy = (0, systemConfig_service_1.getCachedPolicySettings)(), templates = (0, systemConfig_service_1.getCachedPolicyFaqs)()) {
    return templates.map((faq) => ({
        ...(faq.id ? { id: faq.id } : {}),
        question: (0, policyTemplates_1.resolvePolicyPlaceholders)(faq.question, policy),
        answer: (0, policyTemplates_1.resolvePolicyPlaceholders)(faq.answer, policy),
    }));
}
