"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.collapseWhitespace = collapseWhitespace;
exports.normalizeVietnamese = normalizeVietnamese;
exports.hashContent = hashContent;
exports.buildEmbeddingCacheKey = buildEmbeddingCacheKey;
exports.extractRequestedTutorName = extractRequestedTutorName;
exports.matchesNormalizedTokens = matchesNormalizedTokens;
exports.containsNormalizedPhrase = containsNormalizedPhrase;
exports.courseMatchesRequestedSubject = courseMatchesRequestedSubject;
exports.extractLexicalKeywords = extractLexicalKeywords;
exports.detectUnrealisticScheduleQuery = detectUnrealisticScheduleQuery;
const node_crypto_1 = require("node:crypto");
/**
 * Tiện ích xử lý văn bản cho Chatbox AI tư vấn [BE-ADV-02].
 */
/** Gộp mọi khoảng trắng liên tiếp (kể cả xuống dòng) thành 1 dấu cách và cắt hai đầu. */
function collapseWhitespace(text) {
    return text.replace(/\s+/g, ' ').trim();
}
/**
 * Chuẩn hóa tiếng Việt để so khớp không phân biệt dấu/hoa thường:
 * "Toán Lớp 9, Đại số" ➜ "toan lop 9, dai so".
 */
function normalizeVietnamese(text) {
    return collapseWhitespace(text
        .normalize('NFD')
        .replace(/\p{M}/gu, '')
        .replace(/đ/g, 'd')
        .replace(/Đ/g, 'D')
        .toLowerCase());
}
/** SHA-256 (hex, 64 ký tự) của nội dung, dùng làm content_hash để biết khi nào cần embed lại. */
function hashContent(text) {
    return (0, node_crypto_1.createHash)('sha256').update(text, 'utf8').digest('hex');
}
/**
 * Khóa cache cho embedding của một câu truy vấn.
 * Chỉ gộp khoảng trắng và đổi chữ thường (KHÔNG bỏ dấu) vì "toán" và "toan" có thể cho vector khác nhau.
 * Khác model / taskType / số chiều ➜ khác khóa.
 */
function buildEmbeddingCacheKey(params) {
    const textHash = hashContent(collapseWhitespace(params.text).toLowerCase());
    return `${params.model}:${params.taskType}:${params.dimension}:${textHash}`;
}
const REQUESTED_TUTOR_NAME_PATTERN = /(?:gia sư|giảng viên|thầy|cô|giáo viên)(?:\s+nào)?(?:\s+có)?\s+tên(?:\s+là)?\s+([\p{L}\d][\p{L}\d\s]{0,35}?)(?=\s+(?:dạy|môn|ở|tại|lớp|giá|học|không|ko|khong|k|chưa|à|ạ|nhỉ|nhé|hả|vậy|đâu)\b|[?!.,;:]|$)/iu;
const TRAILING_FILLER_TOKENS = new Set([
    'khong',
    'ko',
    'k',
    'chua',
    'a',
    'nhi',
    'nhe',
    'ha',
    'vay',
    'dau',
    'nao',
    'gi',
    'khac'
]);
const GENERIC_NON_NAMES = new Set(['ai', 'nao', 'gi', 'do', 'nay', 'khac', 'moi', 'het']);
/**
 * Trích tên gia sư khi người dùng hỏi đích danh theo tên (VD: "Có gia sư nào tên Minh không?").
 * Trả về null nếu câu hỏi không phải tìm theo tên riêng.
 */
function extractRequestedTutorName(message) {
    if (typeof message !== 'string')
        return null;
    const cleaned = collapseWhitespace(message);
    if (!cleaned)
        return null;
    const match = REQUESTED_TUTOR_NAME_PATTERN.exec(cleaned);
    if (!match?.[1])
        return null;
    const words = collapseWhitespace(match[1]).split(' ').filter(Boolean);
    while (words.length > 0 && TRAILING_FILLER_TOKENS.has(normalizeVietnamese(words[words.length - 1]))) {
        words.pop();
    }
    const candidate = words.join(' ').trim();
    const normalized = normalizeVietnamese(candidate);
    if (normalized.length < 2 || GENERIC_NON_NAMES.has(normalized)) {
        return null;
    }
    return candidate;
}
/**
 * Kiểm tra chuỗi họ tên / văn bản có chứa đầy đủ các từ của chuỗi tìm kiếm (không dấu, theo từng từ).
 */
function matchesNormalizedTokens(haystack, needle) {
    const normalizedNeedle = normalizeVietnamese(needle).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
    if (!normalizedNeedle)
        return false;
    const needleTokens = normalizedNeedle.split(/\s+/).filter(Boolean);
    if (needleTokens.length === 0)
        return false;
    const haystackTokens = new Set(normalizeVietnamese(haystack)
        .replace(/[^\p{L}\p{N}\s]/gu, ' ')
        .split(/\s+/)
        .filter(Boolean));
    return needleTokens.every((token) => haystackTokens.has(token));
}
const SUBJECT_ALIAS_GROUPS = [
    ['tieng anh', 'anh van', 'english', 'ielts', 'toeic', 'ngoai ngu'],
    ['lap trinh', 'cntt', 'cong nghe thong tin', 'c++', 'c#', 'java', 'python', 'javascript', 'react', 'sql', 'web', 'tin hoc'],
    ['toan', 'toan hoc', 'dai so', 'hinh hoc', 'giai tich'],
    ['vat ly', 'vat li', 'ly'],
    ['hoa hoc', 'hoa'],
    ['ngu van', 'van hoc', 'van']
];
function escapeRegExp(text) {
    return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}
/**
 * Kiểm tra cụm từ đã chuẩn hóa có xuất hiện ở ranh giới từ hoàn chỉnh hay không
 * (tránh lỗi chuỗi con như "hoa" khớp nhầm bên trong "khoa", "ly" trong "quan ly").
 */
function containsNormalizedPhrase(normalizedHaystack, normalizedPhrase) {
    const phrase = normalizedPhrase.trim();
    if (!normalizedHaystack || !phrase)
        return false;
    const pattern = new RegExp(`(?:^|[^\\p{L}\\p{N}])${escapeRegExp(phrase)}(?=$|[^\\p{L}\\p{N}+#])`, 'iu');
    return pattern.test(normalizedHaystack);
}
const AMBIGUOUS_COMPOUND_EXCLUSIONS = {
    ly: ['quan ly', 'xu ly', 'tam ly', 'nguyen ly', 'dia ly'],
    van: ['van phong', 'van hoa', 'van de', 'tu van'],
    hoa: ['van hoa', 'so hoa', 'tu dong hoa']
};
function stripExcludedCompounds(normalizedHaystack, alias) {
    const exclusions = AMBIGUOUS_COMPOUND_EXCLUSIONS[alias];
    if (!exclusions)
        return normalizedHaystack;
    let cleaned = normalizedHaystack;
    for (const compound of exclusions) {
        cleaned = cleaned.replace(new RegExp(`(?:^|\\s)${escapeRegExp(compound)}(?=$|\\s|[^\\p{L}\\p{N}])`, 'giu'), ' ');
    }
    return collapseWhitespace(cleaned);
}
/**
 * Kiểm tra khóa học có liên quan đến môn học người dùng yêu cầu hay không (khớp theo ranh giới từ).
 */
function courseMatchesRequestedSubject(courseTitle, courseSubject, requestedSubject) {
    const reqNorm = normalizeVietnamese(requestedSubject);
    if (!reqNorm)
        return true;
    const hayNorm = normalizeVietnamese(`${courseSubject ?? ''} ${courseTitle}`);
    if (!hayNorm)
        return false;
    const hayForReq = stripExcludedCompounds(hayNorm, reqNorm);
    if (containsNormalizedPhrase(hayForReq, reqNorm) || matchesNormalizedTokens(hayForReq, reqNorm)) {
        return true;
    }
    for (const group of SUBJECT_ALIAS_GROUPS) {
        const reqInGroup = group.some((alias) => containsNormalizedPhrase(reqNorm, alias));
        if (!reqInGroup)
            continue;
        if (group.some((alias) => containsNormalizedPhrase(stripExcludedCompounds(hayNorm, alias), alias))) {
            return true;
        }
    }
    return false;
}
const LEXICAL_STOP_PHRASES = [
    'khóa học',
    'khoa hoc',
    'gia sư',
    'gia su',
    'lớp học',
    'lop hoc',
    'học phí',
    'hoc phi',
    'bao nhiêu',
    'bao nhieu',
    'tìm kiếm',
    'tim kiem',
    'tư vấn',
    'tu van',
    'trực tuyến',
    'truc tuyen',
    'tại nhà',
    'tai nha'
];
const LEXICAL_STOP_WORDS = new Set([
    'khoa',
    'hoc',
    'tim',
    'muon',
    'can',
    'cho',
    'voi',
    'nao',
    'khong',
    'ko',
    'co',
    'giup',
    'minh',
    'toi',
    'ban',
    'duoi',
    'tren',
    'khoang',
    'tam',
    'nhung',
    'cac',
    'mot',
    've',
    'la',
    'o',
    'tai',
    'cua',
    'duoc',
    'hay',
    'nhe',
    'a',
    'mon',
    'nay',
    'kia',
    'do',
    'day',
    'gi'
]);
/**
 * Lọc bỏ các từ khung câu / stop-word tiếng Việt (như "khóa học", "tìm", "môn", "nào"...)
 * trước khi đưa vào lexical search để tránh nhiễu điểm (VD: "khóa" đụng "hóa").
 */
function extractLexicalKeywords(query) {
    if (typeof query !== 'string')
        return '';
    let text = collapseWhitespace(query);
    if (!text)
        return '';
    for (const phrase of LEXICAL_STOP_PHRASES) {
        const regex = new RegExp(`(?:^|\\s)${escapeRegExp(phrase)}(?=$|\\s|[?!.,;:])`, 'giu');
        text = text.replace(regex, ' ');
    }
    const tokens = collapseWhitespace(text)
        .replace(/[?!.,;:()[\]{}"']/g, ' ')
        .split(/\s+/)
        .filter((token) => {
        if (!token)
            return false;
        const norm = normalizeVietnamese(token);
        if (!norm)
            return false;
        return !LEXICAL_STOP_WORDS.has(norm);
    });
    return tokens.join(' ');
}
const SESSIONS_PER_WEEK_BEFORE = /(?:^|[^\p{L}\p{N}])(\d+)\s*(?:buoi|ngay|lan|tiet)\s*(?:(?:\/|\s*(?:moi|mot|tren))\s*(?:1\s*)?)?tuan(?=$|[^\p{L}\p{N}])/iu;
const SESSIONS_PER_WEEK_AFTER = /(?:^|[^\p{L}\p{N}])tuan\s*(?:hoc\s*)?(\d+)\s*(?:buoi|ngay|lan|tiet)(?=$|[^\p{L}\p{N}])/iu;
const CLOCK_HOUR_PATTERN = /(?:^|[^\p{L}\p{N}])(\d{1,2})\s*[:h]\s*(\d{2})?(?=$|[^\p{L}\p{N}])/giu;
const STUDY_DURATION_PATTERN = /(?:^|[^\p{L}\p{N}])(\d+)\s*(?:h|gio|tieng)\s*(?:\/|moi|mot|tren|\s+1)?\s*(ngay|buoi)(?=$|[^\p{L}\p{N}])/iu;
/**
 * Phát hiện số buổi/tuần hoặc khung giờ/thời lượng học phi thực tế trong câu hỏi
 * (VD: "8 ngày / 1 tuần", "25:00", "25 tiếng/ngày", "1 buổi/tuần", "7 buổi/tuần")
 * để chặn Chatbox tự suy diễn hoặc tính nhầm học phí.
 */
function detectUnrealisticScheduleQuery(message) {
    if (typeof message !== 'string' || !message.trim())
        return null;
    const normalized = normalizeVietnamese(message);
    const sessionMatch = SESSIONS_PER_WEEK_BEFORE.exec(normalized) ?? SESSIONS_PER_WEEK_AFTER.exec(normalized);
    if (sessionMatch?.[1]) {
        const count = Number(sessionMatch[1]);
        if (Number.isFinite(count)) {
            if (count > 7) {
                return {
                    reason: 'sessions_over_week',
                    message: `Một tuần chỉ có tối đa 7 ngày nên không thể xếp lịch ${count} buổi/tuần. ` +
                        'Hiện bảng giá tham khảo và lịch học gia sư tại nhà chuẩn trên hệ thống hỗ trợ từ 2 đến 5 buổi/tuần (mỗi buổi 90 phút với Giáo viên hoặc 120 phút với Sinh viên).'
                };
            }
            if (count === 0 || count === 1 || count > 5) {
                return {
                    reason: 'sessions_out_of_price_range',
                    message: `Bảng học phí tham khảo chuẩn của hệ thống hiện chỉ áp dụng cho lịch từ 2 đến 5 buổi/tuần (chưa có mức giá tự động cho ${count} buổi/tuần). ` +
                        'Nếu bạn muốn mở lớp với số buổi khác trong phạm vi ≤ 7 ngày/tuần, bạn có thể ghi chú thêm trong form Tìm gia sư.'
                };
            }
        }
    }
    const durationMatch = STUDY_DURATION_PATTERN.exec(normalized);
    if (durationMatch?.[1] && durationMatch?.[2]) {
        const hours = Number(durationMatch[1]);
        const unit = durationMatch[2];
        if (Number.isFinite(hours) && ((unit === 'ngay' && hours >= 24) || (unit === 'buoi' && hours > 6) || hours === 0)) {
            return {
                reason: 'hours_unrealistic',
                message: `Thời lượng ${hours} giờ/${unit} không phù hợp thực tế (một ngày chỉ có 24 giờ; mỗi buổi gia sư chuẩn kéo dài 90 phút với Giáo viên hoặc 120 phút với Sinh viên, trong khung giờ 07:00 – 20:30).`
            };
        }
    }
    for (const clockMatch of normalized.matchAll(CLOCK_HOUR_PATTERN)) {
        const hour = Number(clockMatch[1]);
        const minute = clockMatch[2] ? Number(clockMatch[2]) : 0;
        if (Number.isFinite(hour) && (hour >= 24 || minute >= 60)) {
            return {
                reason: 'hours_unrealistic',
                message: `Khung giờ "${clockMatch[0].trim()}" không hợp lệ (giờ chuẩn phải trong 00:00 – 23:59). ` +
                    'Trên form Tìm gia sư, các khung giờ bắt đầu học được hỗ trợ từ 07:00 đến 20:30.'
            };
        }
    }
    return null;
}
