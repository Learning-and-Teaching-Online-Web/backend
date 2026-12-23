"use strict";
/**
 * Tiện ích vector cho chỉ mục ngữ nghĩa của Chatbox AI tư vấn [BE-ADV-02].
 * Thuần hàm, không phụ thuộc DB/API nên test được độc lập.
 */
Object.defineProperty(exports, "__esModule", { value: true });
exports.normalizeL2 = normalizeL2;
exports.toVectorLiteral = toVectorLiteral;
exports.cosineSimilarity = cosineSimilarity;
function assertValidVector(vector, name) {
    if (!Array.isArray(vector) || vector.length === 0) {
        throw new Error(`[vector.util] ${name} phải là mảng số không rỗng.`);
    }
    for (let index = 0; index < vector.length; index += 1) {
        if (typeof vector[index] !== 'number' || !Number.isFinite(vector[index])) {
            throw new Error(`[vector.util] ${name} có phần tử không hợp lệ (không phải số hữu hạn) tại vị trí ${index}.`);
        }
    }
}
function l2Norm(vector) {
    let sum = 0;
    for (const value of vector) {
        sum += value * value;
    }
    return Math.sqrt(sum);
}
/**
 * Chuẩn hóa vector về độ dài 1 (chuẩn L2). Trả về mảng mới, không sửa mảng đầu vào.
 * gemini-embedding-001 với outputDimensionality nhỏ hơn mặc định trả vector có độ dài ≈ 0.69 nên cần bước này.
 * @throws nếu vector rỗng, có phần tử không hợp lệ hoặc toàn số 0 (không thể chuẩn hóa)
 */
function normalizeL2(vector) {
    assertValidVector(vector, 'vector');
    const norm = l2Norm(vector);
    if (norm === 0) {
        throw new Error('[vector.util] Không thể chuẩn hóa L2 vector toàn số 0.');
    }
    return vector.map((value) => value / norm);
}
/**
 * Chuyển vector thành literal của pgvector: '[0.1,0.2,0.3]'.
 * Chỉ chứa số hữu hạn nên an toàn khi truyền như tham số: `${toVectorLiteral(v)}::vector` trong $queryRaw / $executeRaw.
 */
function toVectorLiteral(vector) {
    assertValidVector(vector, 'vector');
    return `[${vector.join(',')}]`;
}
/**
 * Độ tương đồng cosine giữa 2 vector (từ -1 đến 1). Trả 0 nếu một trong hai vector có độ dài 0.
 * @throws nếu 2 vector khác số chiều hoặc chứa phần tử không hợp lệ
 */
function cosineSimilarity(a, b) {
    assertValidVector(a, 'vector a');
    assertValidVector(b, 'vector b');
    if (a.length !== b.length) {
        throw new Error(`[vector.util] Hai vector khác số chiều (${a.length} ≠ ${b.length}).`);
    }
    let dot = 0;
    for (let index = 0; index < a.length; index += 1) {
        dot += a[index] * b[index];
    }
    const denominator = l2Norm(a) * l2Norm(b);
    return denominator === 0 ? 0 : dot / denominator;
}
