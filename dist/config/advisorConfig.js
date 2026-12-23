"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.advisorConfig = void 0;
/**
 * Các ngưỡng và trọng số của bộ truy hồi lai (Hybrid Retriever) [BE-ADV-05].
 * Gom về một chỗ để chỉnh khi đánh giá bộ câu hỏi mẫu (LEAD-ADV-02) mà không phải sửa logic.
 */
exports.advisorConfig = {
    /** Hằng số k của Reciprocal Rank Fusion: điểm = 1 / (k + hạng). */
    rrfK: 60,
    /** Số chunk lấy về từ mỗi lượt tìm vector / tìm theo ký tự. */
    vectorTopK: 20,
    lexicalTopK: 20,
    /** Điểm khớp từ khóa tối thiểu để một chunk được đưa vào kết quả lexicalSearch. */
    lexicalMinScore: 0.35,
    /** Số ứng viên tối đa trả về. */
    maxCandidates: 5,
    /** Số thẻ tối đa hiển thị khi độ tự tin ở mức MEDIUM (giảm thẻ nhiễu đi kèm). */
    hedgeMaxCards: 2,
    /** Số chính sách tối đa trả về cho câu hỏi về quy trình. */
    maxPolicies: 3,
    /** Số môn hiển thị trong danh mục gợi ý khi không tìm thấy gì. */
    maxFacets: 10,
    /** Bộ nhớ tạm cho embedding của câu truy vấn. */
    embedCacheMaxEntries: 200,
    embedCacheTtlMs: 10 * 60 * 1000,
    /**
     * Ngưỡng độ tương đồng cosine (0–1) của chunk tốt nhất để xếp mức tự tin.
     * Đã hiệu chỉnh bằng scripts/eval-advisor-retrieval.ts trên bộ 36 câu chuẩn (gemini-embedding-001, 1536 chiều,
     * DB demo 14 khóa): câu có đáp án đúng 0.636–0.797 (TB 0.727), câu lạc đề 0.564–0.689 (TB 0.607).
     * Ngưỡng tách tốt nhất là 0.63: cho qua 100% câu có đáp án và chặn 80% câu lạc đề.
     * Hai nhóm vẫn chồng lấn nhẹ (0.636–0.689) nên cần chạy lại script khi danh mục khóa học thay đổi nhiều.
     */
    confidence: {
        highSimilarity: 0.72,
        mediumSimilarity: 0.63,
        /** Khi chỉ có tìm theo ký tự (embedding lỗi): điểm word_similarity tương ứng. */
        lexicalHigh: 0.7,
        lexicalMedium: 0.45,
        /** Thiếu từ bằng này ô thông tin quan trọng trở lên thì không quá MEDIUM. */
        missingSlotsCap: 2
    },
    /** Chỉ giữ ứng viên có độ tương đồng không thấp hơn ứng viên tốt nhất quá mức này (loại thẻ lạc đề đi kèm). */
    relativeSimilarityMargin: 0.05,
    /** Điểm cuối = relevance * relevanceWeight + business * businessWeight. */
    relevanceWeight: 0.75,
    businessWeight: 0.25,
    business: {
        gradeMatch: 0.4,
        withinBudget: 0.3,
        highRating: 0.2,
        goodRating: 0.1,
        hasSeats: 0.1,
        highRatingThreshold: 4.5,
        goodRatingThreshold: 4
    }
};
