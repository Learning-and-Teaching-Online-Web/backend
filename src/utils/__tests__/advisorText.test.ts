import { describe, expect, it } from 'vitest';
import {
  buildEmbeddingCacheKey,
  collapseWhitespace,
  containsNormalizedPhrase,
  courseMatchesRequestedSubject,
  detectUnrealisticScheduleQuery,
  extractLexicalKeywords,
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

    it('courseMatchesRequestedSubject lọc đúng khóa liên quan tới môn học và không khớp nhầm chuỗi con', () => {
      expect(courseMatchesRequestedSubject('Khóa học video C++', 'Lập trình & Web', 'C++')).toBe(true);
      expect(courseMatchesRequestedSubject('Toán lớp 9 cơ bản', 'Toán', 'Tiếng Nhật')).toBe(false);
      // "hóa" nằm trong "khóa" và "lý" nằm trong "quản lý" không được khớp nhầm
      expect(courseMatchesRequestedSubject('Khóa học lập trình C++', 'Lập trình & Web', 'Hóa')).toBe(false);
      expect(courseMatchesRequestedSubject('Khóa học quản lý dự án', 'Kinh doanh', 'Lý')).toBe(false);
      expect(courseMatchesRequestedSubject('Hóa học hữu cơ lớp 11', 'Hóa học', 'Hóa')).toBe(true);
      expect(containsNormalizedPhrase('khoa hoc lap trinh', 'hoa')).toBe(false);
      expect(containsNormalizedPhrase('hoa hoc lop 10', 'hoa')).toBe(true);
    });

    it('extractLexicalKeywords lọc bỏ stop-word ("khóa học", "tìm", "môn"...) và giữ nguyên từ khóa chuyên môn', () => {
      expect(extractLexicalKeywords('Khóa học')).toBe('');
      expect(extractLexicalKeywords('Có khóa học nào cho môn Hóa không?')).toBe('Hóa');
      expect(extractLexicalKeywords('Có khóa online nào cho môn tiếng Anh không ?')).toBe('online tiếng Anh');
      expect(extractLexicalKeywords('Tìm khóa học lập trình C++ dưới 500k')).toBe('lập trình C++ 500k');
    });

    it('detectUnrealisticScheduleQuery bắt đúng lịch học hoặc giờ học phi thực tế', () => {
      expect(detectUnrealisticScheduleQuery('Học phí offline 8 ngày/ 1 tuần bao nhiêu?')?.reason).toBe('sessions_over_week');
      expect(detectUnrealisticScheduleQuery('Học 1 buổi/tuần giá sao?')?.reason).toBe('sessions_out_of_price_range');
      expect(detectUnrealisticScheduleQuery('Học 25 tiếng/ngày được không?')?.reason).toBe('hours_unrealistic');
      expect(detectUnrealisticScheduleQuery('Bắt đầu học lúc 25:00 nhé')?.reason).toBe('hours_unrealistic');
      expect(detectUnrealisticScheduleQuery('Học phí offline 3 buổi/tuần bao nhiêu?')).toBeNull();
    });
  });
});
