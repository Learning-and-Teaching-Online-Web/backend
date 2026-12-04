import { describe, expect, it } from 'vitest';
import { cosineSimilarity, normalizeL2, toVectorLiteral } from '../vector.util';

const norm = (vector: readonly number[]): number => Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));

describe('vector.util (BE-ADV-02)', () => {
  describe('normalizeL2', () => {
    it('Test Case 1: chuẩn hóa -> độ dài vector = 1 và giữ nguyên hướng', () => {
      const result = normalizeL2([3, 4]);
      expect(result).toEqual([0.6, 0.8]);
      expect(norm(result)).toBeCloseTo(1, 12);
    });

    it('vector có độ dài ≈ 0.69 (như Gemini 1536 chiều) -> về đúng 1', () => {
      const raw = [0.4, 0.3, 0.5, 0.1, 0.2, 0.15, 0.25, 0.3];
      expect(norm(raw)).toBeLessThan(1);
      expect(norm(normalizeL2(raw))).toBeCloseTo(1, 12);
    });

    it('không sửa mảng đầu vào', () => {
      const input = [3, 4];
      normalizeL2(input);
      expect(input).toEqual([3, 4]);
    });

    it('vector rỗng, toàn số 0 hoặc có NaN/Infinity -> ném lỗi', () => {
      expect(() => normalizeL2([])).toThrow('không rỗng');
      expect(() => normalizeL2([0, 0, 0])).toThrow('toàn số 0');
      expect(() => normalizeL2([1, Number.NaN])).toThrow('vị trí 1');
      expect(() => normalizeL2([1, Number.POSITIVE_INFINITY])).toThrow('không hợp lệ');
    });
  });

  describe('toVectorLiteral', () => {
    it("trả chuỗi pgvector '[0.1,0.2,0.3]'", () => {
      expect(toVectorLiteral([0.1, 0.2, 0.3])).toBe('[0.1,0.2,0.3]');
      expect(toVectorLiteral([-1, 0, 2.5])).toBe('[-1,0,2.5]');
    });

    it('chỉ chứa số hữu hạn -> từ chối phần tử lạ (không thể chèn SQL)', () => {
      expect(() => toVectorLiteral([])).toThrow();
      expect(() => toVectorLiteral([1, Number.NaN])).toThrow();
      expect(() => toVectorLiteral([1, '1]; DROP TABLE users;--' as unknown as number])).toThrow();
    });
  });

  describe('cosineSimilarity', () => {
    it('giống hệt = 1, vuông góc = 0, ngược chiều = -1', () => {
      expect(cosineSimilarity([1, 2, 3], [1, 2, 3])).toBeCloseTo(1, 12);
      expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0, 12);
      expect(cosineSimilarity([1, 0], [-1, 0])).toBeCloseTo(-1, 12);
    });

    it('không phụ thuộc độ dài vector', () => {
      expect(cosineSimilarity([1, 2], [10, 20])).toBeCloseTo(1, 12);
    });

    it('khác số chiều -> ném lỗi; vector toàn 0 -> trả 0', () => {
      expect(() => cosineSimilarity([1, 2], [1, 2, 3])).toThrow('khác số chiều');
      expect(cosineSimilarity([0, 0], [1, 1])).toBe(0);
    });
  });
});
