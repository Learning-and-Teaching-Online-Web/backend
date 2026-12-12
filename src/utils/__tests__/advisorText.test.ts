import { describe, expect, it } from 'vitest';
import {
  buildEmbeddingCacheKey,
  collapseWhitespace,
  courseMatchesRequestedSubject,
  extractRequestedTutorName,
  hashContent,
  matchesNormalizedTokens,
  normalizeVietnamese
} from '../advisorText';

describe('advisorText (BE-ADV-02)', () => {
  describe('normalizeVietnamese', () => {
    it('bỏ dấu, đổi chữ thường, xử lý đ/Đ', () => {
      expect(normalizeVietnamese('Toán Lớp 9, Đại số')).toBe('toan lop 9, dai so');
      expect(normalizeVietnamese('ĐỖ ĐẠI HỌC')).toBe('do dai hoc');
      expect(normalizeVietnamese('mất gốc – thi vào 10')).toBe('mat goc – thi vao 10');
    });

    it('gộp khoảng trắng/xuống dòng và cắt hai đầu', () => {
      expect(normalizeVietnamese('  Tiếng   Anh \n giao tiếp  ')).toBe('tieng anh giao tiep');
    });

    it('cho cùng kết quả với chữ có dấu dạng tổ hợp (NFD) và dựng sẵn (NFC)', () => {
      const composed = 'Toán'.normalize('NFC');
      const decomposed = 'Toán'.normalize('NFD');
      expect(normalizeVietnamese(composed)).toBe(normalizeVietnamese(decomposed));
      expect(normalizeVietnamese(composed)).toBe('toan');
    });

    it('chuỗi rỗng -> chuỗi rỗng', () => {
      expect(normalizeVietnamese('')).toBe('');
    });
  });

  describe('collapseWhitespace', () => {
    it('gộp mọi khoảng trắng liên tiếp', () => {
      expect(collapseWhitespace(' a \t b\n\nc ')).toBe('a b c');
    });
  });

  describe('hashContent', () => {
    it('SHA-256 hex 64 ký tự, ổn định với cùng nội dung', () => {
      const hash = hashContent('Toán lớp 9');
      expect(hash).toMatch(/^[0-9a-f]{64}$/);
      expect(hashContent('Toán lớp 9')).toBe(hash);
    });

    it('khác nội dung -> khác hash; giá trị chuẩn của chuỗi rỗng', () => {
      expect(hashContent('Toán lớp 9')).not.toBe(hashContent('Toán lớp 10'));
      expect(hashContent('')).toBe('e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855');
    });
  });

  describe('buildEmbeddingCacheKey', () => {
    const base = { model: 'gemini-embedding-001', taskType: 'RETRIEVAL_QUERY', dimension: 1536, text: 'Học Toán lớp 9' };

    it('bỏ qua khác biệt khoảng trắng và hoa/thường', () => {
      const key = buildEmbeddingCacheKey(base);
      expect(buildEmbeddingCacheKey({ ...base, text: '  học   toán lớp 9 ' })).toBe(key);
    });

    it('không bỏ dấu: "toán" và "toan" là hai khóa khác nhau', () => {
      expect(buildEmbeddingCacheKey({ ...base, text: 'học toan lớp 9' })).not.toBe(buildEmbeddingCacheKey(base));
    });

    it('khác model / taskType / số chiều -> khác khóa', () => {
      const key = buildEmbeddingCacheKey(base);
      expect(buildEmbeddingCacheKey({ ...base, model: 'gemini-embedding-2' })).not.toBe(key);
      expect(buildEmbeddingCacheKey({ ...base, taskType: 'RETRIEVAL_DOCUMENT' })).not.toBe(key);
      expect(buildEmbeddingCacheKey({ ...base, dimension: 768 })).not.toBe(key);
    });
  });

  describe('extractRequestedTutorName & matching helpers', () => {
    it('trích đúng tên gia sư từ câu hỏi tiếng Việt và bỏ qua câu hỏi chung chung', () => {
      expect(extractRequestedTutorName('Có gia sư nào tên Minh không ?')).toBe('Minh');
      expect(extractRequestedTutorName('Tìm thầy tên là Nguyễn Văn An dạy Toán')).toBe('Nguyễn Văn An');
      expect(extractRequestedTutorName('Có gia sư nào dạy Toán lớp 9 không?')).toBeNull();
      expect(extractRequestedTutorName('Mình muốn tìm gia sư tại nhà')).toBeNull();
    });

    it('matchesNormalizedTokens khớp theo từ có/không dấu và không khớp nhầm người khác', () => {
      expect(matchesNormalizedTokens('Nguyễn Văn Minh', 'Minh')).toBe(true);
      expect(matchesNormalizedTokens('Giảng viên PTIT N22DCCN080', 'Minh')).toBe(false);
      expect(matchesNormalizedTokens('Le Bắp', 'Minh')).toBe(false);
    });

    it('courseMatchesRequestedSubject lọc đúng khóa liên quan tới môn học', () => {
      expect(courseMatchesRequestedSubject('Khóa học video C++', 'Lập trình & Web', 'C++')).toBe(true);
      expect(courseMatchesRequestedSubject('Toán lớp 9 cơ bản', 'Toán', 'Tiếng Nhật')).toBe(false);
    });
  });
});
