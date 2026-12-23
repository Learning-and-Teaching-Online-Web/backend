"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.POLICY_PERCENTS = exports.ALWAYS_ALLOWED_PATHS = exports.GUARD_MIN_REPLY_CHARS = exports.GUARD_FALLBACK_THRESHOLD = void 0;
exports.extractMoneyMentions = extractMoneyMentions;
exports.collectAmounts = collectAmounts;
exports.groundingGuard = groundingGuard;
const advisorText_1 = require("../utils/advisorText");
const advisorPolicy_1 = require("./advisorPolicy");
/**
 * Chặn bịa (grounding guard) cho câu trả lời do Gemini soạn [BE-ADV-07].
 *
 * Câu trả lời chỉ được nhắc tới ID, đường dẫn và số tiền có trong dữ liệu thật mà bot đã truy xuất.
 * Thứ gì không có trong dữ liệu sẽ bị xóa; vi phạm nhiều thì bỏ cả câu trả lời để dùng bản mẫu.
 */
/** Từ ≥ ngưỡng này vi phạm thì bỏ cả câu trả lời của Gemini, dùng bản mẫu dựng từ dữ liệu. */
exports.GUARD_FALLBACK_THRESHOLD = 3;
/** Câu trả lời sau khi lọc ngắn hơn mức này coi như hỏng ➜ dùng bản mẫu. */
exports.GUARD_MIN_REPLY_CHARS = 10;
/** Các trang cố định của hệ thống, luôn được phép nhắc tới. */
exports.ALWAYS_ALLOWED_PATHS = ['/auth', '/tim-gia-su', '/courses', '/student/dashboard'];
/** Các tỉ lệ phần trăm có thật trong chính sách (phí nền tảng, phí nhận lớp, mức phạt, hoàn tiền). */
exports.POLICY_PERCENTS = [
    advisorPolicy_1.PLATFORM_FEE_PERCENT,
    advisorPolicy_1.TUTOR_SHARE_PERCENT,
    advisorPolicy_1.PLACEMENT_FEE_PERCENT,
    advisorPolicy_1.STUDENT_COMMISSION_PERCENT,
    100 - advisorPolicy_1.STUDENT_COMMISSION_PERCENT,
    advisorPolicy_1.STUDENT_FAULT_PENALTY_PERCENT,
    advisorPolicy_1.TUTOR_FAULT_PENALTY_PERCENT,
    100 - advisorPolicy_1.STUDENT_FAULT_PENALTY_PERCENT,
    100 - advisorPolicy_1.TUTOR_FAULT_PENALTY_PERCENT,
    100
];
// ---------------------------------------------------------------------------
// Nhận diện số tiền
// ---------------------------------------------------------------------------
const MONEY_PATTERN = /(\d+(?:[.,]\d+)*)\s*(triệu|nghìn|ngàn|đồng|vnđ|vnd|tr|k|đ|₫)(?![\p{L}\d])/giu;
const THOUSAND_GROUPED = /^\d{1,3}(?:[.,]\d{3})+$/;
function parseAmount(rawNumber, unit) {
    const lowerUnit = unit.toLowerCase();
    const multiplier = lowerUnit === 'triệu' || lowerUnit === 'tr' ? 1_000_000 : ['nghìn', 'ngàn', 'k'].includes(lowerUnit) ? 1000 : 1;
    let base;
    if (THOUSAND_GROUPED.test(rawNumber)) {
        base = Number(rawNumber.replace(/[.,]/g, ''));
    }
    else {
        base = Number(rawNumber.replace(',', '.'));
    }
    const value = Math.round(base * multiplier);
    return Number.isFinite(value) ? value : null;
}
/** Tìm mọi số tiền trong văn bản: "500.000đ", "500k", "1,5 triệu", "2 triệu đồng"... */
function extractMoneyMentions(text) {
    const mentions = [];
    for (const match of text.matchAll(MONEY_PATTERN)) {
        const value = parseAmount(match[1], match[2]);
        if (value !== null && match.index !== undefined) {
            mentions.push({ text: match[0], value, index: match.index });
        }
    }
    return mentions;
}
/** Giá trị VND của mọi số tiền trong các văn bản (dùng để đưa số trong dữ liệu công cụ vào danh sách cho phép). */
function collectAmounts(texts) {
    return texts.flatMap((text) => extractMoneyMentions(text).map((mention) => mention.value));
}
// ---------------------------------------------------------------------------
// Chặn bịa
// ---------------------------------------------------------------------------
const UUID_PATTERN = /\b[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}\b/gi;
const ABSOLUTE_URL_PATTERN = /(?:https?:\/\/|www\.)[^\s)\]>"']+/gi;
// Không khớp khi ngay trước là chữ/số ("1.300.000đ/tháng", "buổi/tuần") và phải khớp trọn một đoạn đường dẫn ASCII.
const RELATIVE_PATH_PATTERN = /(?<![\p{L}\p{N}_./:-])\/[a-z][\w-]*(?:\/[\w\-.%]+)*(?:\?[\w=&%-]+)?(?![\p{L}\p{N}_-])/giu;
const PERCENT_PATTERN = /(\d+(?:[.,]\d+)?)\s*%/g;
/** Hệ thống không có mã giảm giá / khuyến mãi / quà tặng: mọi câu hứa kiểu này đều là bịa. */
const PROMO_PATTERN = /\b(ma giam|giam gia|voucher|khuyen mai|coupon|uu dai|chiet khau|qua tang|tang kem)\b/;
const PRICE_PLACEHOLDER = '(xem giá trên thẻ khóa học)';
/**
 * Bỏ các câu không đạt `keep` nhưng giữ nguyên dấu ngăn cách gốc (dấu cách / xuống dòng) giữa các câu còn lại,
 * để câu trả lời dạng danh sách không bị dồn thành một đoạn.
 */
function filterSentences(text, keep) {
    const parts = text.split(/((?<=[.!?])\s+|\n+)/);
    let output = '';
    for (let i = 0; i < parts.length; i += 2) {
        const sentence = parts[i];
        const separator = parts[i + 1] ?? '';
        if (sentence.trim().length === 0 || keep(sentence)) {
            output += sentence + separator;
        }
        else if (separator.includes('\n') && output.length > 0 && !output.endsWith('\n')) {
            // Câu bị bỏ nằm cuối dòng ➜ vẫn giữ xuống dòng cho phần đầu dòng đã giữ lại.
            output = output.replace(/[ \t]+$/, '') + separator;
        }
    }
    return output;
}
function normalizePath(value) {
    return value.replace(/[.,;:!?)]+$/, '');
}
/**
 * Lọc câu trả lời: xóa ID, URL, số tiền, tỉ lệ % không có trong `allowed`, và câu hứa khuyến mãi/mã giảm giá.
 * Vi phạm từ GUARD_FALLBACK_THRESHOLD lần trở lên (hoặc câu trả lời còn quá ngắn) ➜ shouldFallback = true.
 */
function groundingGuard(reply, allowed) {
    const removed = [];
    let violations = 0;
    const note = (fragment) => {
        violations += 1;
        removed.push(fragment);
    };
    const allowedIds = new Set(allowed.ids.map((id) => id.toLowerCase()));
    const allowedUrls = new Set([...allowed.urls, ...exports.ALWAYS_ALLOWED_PATHS].map((url) => normalizePath(url)));
    const allowedAmounts = new Set(allowed.amounts.map((amount) => Math.round(amount)));
    const allowedPercents = new Set([...(0, advisorPolicy_1.getPolicyPercents)(), ...(allowed.percents ?? [])]);
    let text = reply;
    // 1. Câu hứa khuyến mãi / mã giảm giá / quà tặng ➜ bỏ nguyên câu.
    text = filterSentences(text, (sentence) => {
        if (PROMO_PATTERN.test((0, advisorText_1.normalizeVietnamese)(sentence))) {
            note(sentence.trim());
            return false;
        }
        return true;
    });
    // 2. Câu chứa tỉ lệ % không có trong chính sách ➜ bỏ nguyên câu (số liệu bịa như "tỉ lệ đậu 95%").
    text = filterSentences(text, (sentence) => {
        const invalid = [...sentence.matchAll(PERCENT_PATTERN)].some((match) => {
            const value = Number(match[1].replace(',', '.'));
            return !allowedPercents.has(value);
        });
        if (invalid)
            note(sentence.trim());
        return !invalid;
    });
    // 3. URL tuyệt đối: xóa trừ khi đúng URL của thẻ đang hiển thị.
    text = text.replace(ABSOLUTE_URL_PATTERN, (url) => {
        if (allowedUrls.has(normalizePath(url)))
            return url;
        note(url);
        return '';
    });
    // 4. Đường dẫn tương đối: chỉ giữ đường dẫn của thẻ hoặc trang cố định của hệ thống.
    text = text.replace(RELATIVE_PATH_PATTERN, (path) => {
        const clean = normalizePath(path);
        const base = clean.split('?')[0];
        if (allowedUrls.has(clean) || allowedUrls.has(base))
            return path;
        note(path);
        return '';
    });
    // 5. UUID không thuộc dữ liệu hiển thị.
    text = text.replace(UUID_PATTERN, (id) => {
        if (allowedIds.has(id.toLowerCase()))
            return id;
        note(id);
        return '';
    });
    // 6. Số tiền không có trong dữ liệu ➜ thay bằng lời nhắc xem giá trên thẻ (duyệt từ cuối để không lệch vị trí).
    const mentions = extractMoneyMentions(text).filter((mention) => !allowedAmounts.has(mention.value));
    for (const mention of mentions.reverse()) {
        note(mention.text);
        text = `${text.slice(0, mention.index)}${PRICE_PLACEHOLDER}${text.slice(mention.index + mention.text.length)}`;
    }
    const cleaned = text.replace(/[ \t]{2,}/g, ' ').replace(/[ \t]+([,.;!?])/g, '$1').replace(/[ \t]+\n/g, '\n').trim();
    const tooShort = cleaned.length < exports.GUARD_MIN_REPLY_CHARS;
    // 7. Nếu người dùng hỏi đích danh tên gia sư nhưng trong <facts> không có ai trùng tên mà AI lại khẳng định có -> buộc fallback.
    let hasHallucinatedNameClaim = false;
    const reqName = allowed.requestedTutorName?.trim();
    if (reqName) {
        const hasRealMatch = (allowed.tutorNames ?? []).some((name) => (0, advisorText_1.matchesNormalizedTokens)(name, reqName));
        if (!hasRealMatch) {
            const normalizedReply = (0, advisorText_1.normalizeVietnamese)(cleaned);
            const normalizedReq = (0, advisorText_1.normalizeVietnamese)(reqName);
            const hasNegativeQualifier = /\b(khong co|chua co|khong tim thay|chua tim thay|khong thay)\b/.test(normalizedReply);
            if (normalizedReply.includes(normalizedReq) && !hasNegativeQualifier) {
                hasHallucinatedNameClaim = true;
                note(`hallucinated tutor name: ${reqName}`);
            }
        }
    }
    return {
        reply: cleaned,
        violations,
        shouldFallback: violations >= exports.GUARD_FALLBACK_THRESHOLD || tooShort || hasHallucinatedNameClaim,
        removed
    };
}
