"use strict";
/**
 * Tiện ích bảng giá tham khảo học Offline (bảng reference_prices) cho Chatbox AI tư vấn [BE-ADV-02].
 * Giá trong DB là chuỗi theo nghìn đồng/tháng, VD: "600 - 700".
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.REFERENCE_PRICE_GROUPS = void 0;
exports.gradeLevelToReferenceGroup = gradeLevelToReferenceGroup;
exports.parsePriceRangeK = parsePriceRangeK;
/** Các nhóm lớp đúng như dữ liệu trong bảng reference_prices (xem scripts/seed-offline-classes.ts). */
exports.REFERENCE_PRICE_GROUPS = [
    'LỚP 1, 2, 3, 4',
    'LỚP 5, 6, 7, 8',
    'LỚP 9, 10, 11, 12',
    'LTDH - NGOẠI NGỮ'
];
/**
 * Đổi khối lớp ("grade_10", "lớp 10", "10") sang nhóm lớp trong bảng giá.
 * Trả null nếu không nhận diện được hoặc ngoài lớp 1–12.
 * Nhóm "LTDH - NGOẠI NGỮ" không gắn với khối lớp nên không bao giờ được trả ở đây.
 */
function gradeLevelToReferenceGroup(grade) {
    const digits = typeof grade === 'number' ? String(grade) : grade?.match(/\d{1,2}/)?.[0];
    if (!digits) {
        return null;
    }
    const value = Number(digits);
    if (!Number.isInteger(value) || value < 1 || value > 12) {
        return null;
    }
    if (value <= 4)
        return 'LỚP 1, 2, 3, 4';
    if (value <= 8)
        return 'LỚP 5, 6, 7, 8';
    return 'LỚP 9, 10, 11, 12';
}
const PRICE_RANGE_PATTERN = /^(\d+(?:[.,]\d+)?)\s*(?:[-–—]\s*(\d+(?:[.,]\d+)?))?$/;
function parseThousand(value) {
    return Math.round(Number(value.replace(',', '.')) * 1000);
}
/**
 * Đọc chuỗi giá theo nghìn đồng ➜ VND: "600 - 700" ➜ { min: 600000, max: 700000 }.
 * Nhận cả "600-700", "600 – 700" và một số đơn lẻ "600" (min = max).
 * Chuỗi sai định dạng ➜ null (không bao giờ trả NaN). Nếu min > max thì tự đảo lại.
 */
function parsePriceRangeK(value) {
    if (typeof value !== 'string') {
        return null;
    }
    const match = PRICE_RANGE_PATTERN.exec(value.trim());
    if (!match) {
        return null;
    }
    const first = parseThousand(match[1]);
    const second = match[2] === undefined ? first : parseThousand(match[2]);
    if (!Number.isFinite(first) || !Number.isFinite(second)) {
        return null;
    }
    return { min: Math.min(first, second), max: Math.max(first, second) };
}
