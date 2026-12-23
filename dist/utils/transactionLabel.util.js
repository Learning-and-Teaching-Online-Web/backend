"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.getDirectionForCategory = getDirectionForCategory;
exports.resolveTransactionLabel = resolveTransactionLabel;
exports.inferLegacyTransactionCategory = inferLegacyTransactionCategory;
const DIRECTION_BY_CATEGORY = {
    wallet_deposit: 'credit',
    withdrawal: 'debit',
    course_payment: 'debit',
    course_earning: 'credit',
    offline_tuition: 'debit',
    offline_fee: 'debit',
    refund: 'credit',
    clawback: 'debit',
};
function getDirectionForCategory(category) {
    return DIRECTION_BY_CATEGORY[category];
}
function extractZaloPayPurpose(raw) {
    if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
        const purpose = raw.purpose;
        if (typeof purpose === 'string')
            return purpose;
    }
    return null;
}
/**
 * Suy luận nhãn nghiệp vụ chuẩn (`category`, `direction`) từ dữ liệu quan hệ DB + tiền tố mô tả.
 * - Nếu bản ghi đã có sẵn `category` & `direction` trong DB ➜ trả về trực tiếp O(1).
 * - Nếu bản ghi cũ chưa backfill (`null`) ➜ suy luận an toàn theo khóa ngoại & tiền tố đầu câu (`startsWith`),
 *   tuyệt đối không dùng `includes` giữa câu để tránh bị nhiễu bởi tên khóa học hoặc ghi chú trong ngoặc.
 */
function resolveTransactionLabel(input) {
    if (input.category) {
        return {
            category: input.category,
            direction: input.direction ?? getDirectionForCategory(input.category),
        };
    }
    const category = inferLegacyTransactionCategory(input);
    return {
        category,
        direction: input.direction ?? getDirectionForCategory(category),
    };
}
function inferLegacyTransactionCategory(input) {
    const desc = (input.description || '').trim().toLowerCase();
    const status = (input.status || '').toLowerCase();
    const method = (input.payment_method || '').toLowerCase();
    const role = (input.userRole || '').toLowerCase();
    const offlineType = (input.offlinePaymentType || '').toUpperCase();
    const zpPurpose = extractZaloPayPurpose(input.zalopayCallbackData);
    // 1. Khóa ngoại 1-1 với bảng offline_class_payments (chính xác tuyệt đối cho khoản đóng escrow)
    if (offlineType === 'TUTOR_PLACEMENT_FEE')
        return 'offline_fee';
    if (offlineType === 'STUDENT_TUITION')
        return 'offline_tuition';
    // 2. Thu hồi tiền khóa học từ ví gia sư (phải đứng TRƯỚC hoàn tiền vì cuối câu có "(hoàn cho học viên)")
    if (desc.startsWith('thu hồi'))
        return 'clawback';
    // 3. Hoàn tiền / Hoàn phí vào ví (status = refunded hoặc tiền tố "hoàn tiền" / "hoàn phí" / "hoàn lại")
    if (status === 'refunded' ||
        desc.startsWith('hoàn tiền') ||
        desc.startsWith('hoàn phí') ||
        desc.startsWith('hoàn lại')) {
        return 'refund';
    }
    // 4. Rút tiền về ngân hàng
    if (desc.startsWith('rút tiền'))
        return 'withdrawal';
    // 5. Nạp tiền vào ví nội bộ
    if (desc.startsWith('nạp tiền'))
        return 'wallet_deposit';
    // 6. Đóng tiền giữ chỗ lớp Offline (khi bảng offline_class_payments chưa join hoặc dữ liệu cũ)
    if (desc.startsWith('phí nhận lớp'))
        return 'offline_fee';
    if (desc.startsWith('học phí tháng đầu'))
        return 'offline_tuition';
    // 7. Gia sư nhận học phí khóa học (phải đứng TRƯỚC thanh toán & không bị nhiễu bởi "(đã khấu trừ ...%)")
    if (desc.startsWith('nhận học phí') ||
        desc.startsWith('học phí nhận') ||
        desc.startsWith('thu nhập')) {
        return 'course_earning';
    }
    // 8. Học viên thanh toán khóa học
    if (desc.startsWith('thanh toán'))
        return 'course_payment';
    // 9. Dựa vào metadata ZaloPay hoặc khóa ngoại booking_id + role khi description rỗng / tự do
    if (zpPurpose === 'course_booking')
        return 'course_payment';
    if (zpPurpose === 'wallet_deposit')
        return 'wallet_deposit';
    if (input.booking_id) {
        return role === 'tutor' ? 'course_earning' : 'course_payment';
    }
    if (method === 'zalopay' || method === 'mock') {
        return 'wallet_deposit';
    }
    return role === 'tutor' ? 'course_earning' : 'wallet_deposit';
}
