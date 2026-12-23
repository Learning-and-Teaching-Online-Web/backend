"use strict";
/**
 * Type dùng chung cho Chatbox AI tư vấn khóa học (Hybrid RAG) [BE-ADV-01].
 * Quy ước: không dùng `any`; mọi dữ liệu từ Gemini phải đi qua normalizeIntent() trước khi dùng.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADVISOR_FOLLOWUP_KINDS = exports.ADVISOR_SLOT_KEYS = exports.ADVISOR_GRADE_LEVELS = exports.LEARNING_MODES = exports.ADVISOR_INTENT_NAMES = void 0;
// ---------------------------------------------------------------------------
// Ý định & thông tin (slots) rút ra từ câu hỏi của người dùng
// ---------------------------------------------------------------------------
exports.ADVISOR_INTENT_NAMES = [
    'search_course',
    'find_tutor',
    'offline_guide',
    'policy_faq',
    'my_status',
    'compare',
    'refine',
    'smalltalk',
    'out_of_scope'
];
exports.LEARNING_MODES = ['online', 'video', 'offline', 'any'];
exports.ADVISOR_GRADE_LEVELS = [
    'grade_1',
    'grade_2',
    'grade_3',
    'grade_4',
    'grade_5',
    'grade_6',
    'grade_7',
    'grade_8',
    'grade_9',
    'grade_10',
    'grade_11',
    'grade_12'
];
exports.ADVISOR_SLOT_KEYS = [
    'learning_mode',
    'subject',
    'grade_level',
    'level',
    'min_price',
    'max_price',
    'goal',
    'sessions_per_week',
    'district',
    'province'
];
exports.ADVISOR_FOLLOWUP_KINDS = ['compare', 'refine_price', 'pick_card', 'change_mode'];
