import type { AdvisorIndexChunk } from '../types/advisor.types';
import { hashContent } from '../utils/advisorText';

/**
 * Từ điển ngữ cảnh học tập Việt Nam [BE-ADV-03].
 * Giúp câu hỏi mơ hồ ("con mất gốc", "thi vào 10", "học kèm tại nhà") ánh xạ về đúng khóa học/hình thức học.
 * Mỗi mục được embed thành 1 chunk loại `glossary`.
 */

export interface AdvisorGlossaryEntry {
  /** Slug duy nhất, dùng làm entity_key. */
  key: string;
  /** Các cách người dùng hay diễn đạt. */
  terms: string[];
  /** Cách hiểu và hướng tìm kiếm tương ứng (không chứa giá hay thông tin thay đổi theo thời gian). */
  meaning: string;
}

export const ADVISOR_GLOSSARY: readonly AdvisorGlossaryEntry[] = [
  {
    key: 'mat-goc',
    terms: ['mất gốc', 'hổng kiến thức', 'học lại từ đầu', 'học yếu', 'không theo kịp lớp'],
    meaning:
      'Học viên cần học lại kiến thức nền tảng từ căn bản. Nên tìm khóa trình độ cơ bản hoặc nền tảng, ưu tiên lớp học có giáo viên kèm sát (học 1 kèm 1 hoặc nhóm nhỏ).'
  },
  {
    key: 'thi-vao-10',
    terms: ['thi vào 10', 'thi vào lớp 10', 'thi chuyển cấp', 'ôn thi lên cấp 3', 'tuyển sinh 10'],
    meaning:
      'Học sinh đang học lớp 9 và cần ôn thi vào lớp 10. Nên tìm khóa dành cho lớp 9, luyện thi chuyển cấp, các môn Toán, Ngữ văn, Tiếng Anh.'
  },
  {
    key: 'thi-vao-6',
    terms: ['thi vào 6', 'thi vào lớp 6', 'chuyển cấp 2', 'lên cấp 2'],
    meaning:
      'Học sinh đang học lớp 5 và cần ôn thi vào lớp 6 (chuyển cấp tiểu học lên trung học cơ sở). Nên tìm khóa dành cho lớp 5, môn Toán, Tiếng Việt, Tiếng Anh.'
  },
  {
    key: 'thi-thpt-dai-hoc',
    terms: ['thi đại học', 'thi THPT quốc gia', 'luyện thi đại học', 'tốt nghiệp THPT', 'xét tuyển đại học'],
    meaning:
      'Học sinh lớp 12 (hoặc lớp 11 ôn sớm) cần luyện thi tốt nghiệp THPT và xét tuyển đại học. Nên tìm khóa dành cho lớp 12, luyện thi, các môn thi như Toán, Lý, Hóa, Sinh, Anh, Văn.'
  },
  {
    key: 'on-thi-hoc-ky',
    terms: ['ôn thi học kỳ', 'thi cuối kỳ', 'kiểm tra giữa kỳ', 'cải thiện điểm', 'nâng điểm'],
    meaning:
      'Học sinh cần ôn tập ngắn hạn để cải thiện điểm trên lớp. Nên tìm khóa ôn tập củng cố kiến thức theo chương trình, thời lượng ngắn, đúng khối lớp.'
  },
  {
    key: 'hoc-sinh-gioi',
    terms: ['học sinh giỏi', 'bồi dưỡng HSG', 'nâng cao', 'thi chuyên', 'luyện thi chuyên'],
    meaning:
      'Học sinh đã vững kiến thức cơ bản và muốn học nâng cao, bồi dưỡng học sinh giỏi hoặc luyện thi vào trường chuyên. Nên tìm khóa trình độ nâng cao.'
  },
  {
    key: 'tieng-anh-giao-tiep',
    terms: ['giao tiếp tiếng Anh', 'nói tiếng Anh', 'tiếng Anh đi làm', 'tiếng Anh công sở', 'luyện nói'],
    meaning:
      'Nhu cầu học Tiếng Anh giao tiếp (nghe nói). Nên tìm khóa môn Tiếng Anh; học có giáo viên tương tác trực tiếp (Online hoặc Offline) giúp luyện nói tốt hơn học video một chiều.'
  },
  {
    key: 'ielts-toeic',
    terms: ['IELTS', 'TOEIC', 'TOEFL', 'chứng chỉ tiếng Anh', 'thi chứng chỉ ngoại ngữ'],
    meaning:
      'Nhu cầu luyện thi chứng chỉ tiếng Anh. Nên tìm khóa môn Tiếng Anh thuộc nhóm luyện thi chứng chỉ; không gắn với một khối lớp phổ thông cụ thể.'
  },
  {
    key: 'hoc-tai-nha',
    terms: ['học kèm tại nhà', 'gia sư tại nhà', 'gia sư đến nhà', 'dạy kèm tại nhà', 'học tại nhà'],
    meaning:
      'Muốn gia sư đến tận nhà dạy, tức hình thức học Offline. Học Offline không mua trực tiếp trên trang khóa học mà gửi yêu cầu mở lớp ở trang Tìm gia sư.'
  },
  {
    key: 'tu-hoc-gio-ranh',
    terms: ['tự học', 'học theo giờ rảnh', 'học lúc nào cũng được', 'xem video học', 'học lại nhiều lần'],
    meaning:
      'Muốn chủ động thời gian, học theo tốc độ riêng và xem lại bài nhiều lần. Phù hợp khóa Video (tự học qua video bài giảng đã quay sẵn).'
  },
  {
    key: 'hoc-co-giao-vien',
    terms: ['học trực tuyến', 'học online có giáo viên', 'lớp live', 'học qua video call', 'học trực tiếp qua mạng'],
    meaning:
      'Muốn học trực tuyến theo lịch cố định, có giáo viên giảng và tương tác trực tiếp, hỏi đáp ngay trong buổi học. Phù hợp khóa Online (live).'
  },
  {
    key: 'mot-kem-mot',
    terms: ['học 1 kèm 1', 'kèm riêng', 'dạy riêng', 'học một thầy một trò'],
    meaning:
      'Muốn được giáo viên kèm riêng từng học viên. Nên ưu tiên khóa có sĩ số 1 học viên (1 kèm 1) hoặc nhóm rất nhỏ, hoặc học Offline với gia sư tại nhà.'
  },
  {
    key: 'ngai-giao-tiep',
    terms: ['con nhút nhát', 'hay ngại giao tiếp', 'hướng nội', 'sợ nói trước đám đông'],
    meaning:
      'Học viên nhút nhát hoặc ngại giao tiếp. Nên ưu tiên lớp 1 kèm 1 hoặc nhóm nhỏ để bé thoải mái. Cần hỏi thêm mục tiêu cụ thể (ví dụ tiếng Anh giao tiếp hay kỹ năng khác) trước khi gợi ý, không tự suy đoán.'
  },
  {
    key: 'tuoi-sang-lop',
    terms: ['bé 6 tuổi', 'bé 8 tuổi', 'bé 10 tuổi', 'con 12 tuổi', 'con 15 tuổi', 'bé mấy tuổi học lớp mấy'],
    meaning:
      'Quy đổi tuổi sang khối lớp ước chừng: 6 tuổi học lớp 1, 7 tuổi lớp 2, 8 tuổi lớp 3, 9 tuổi lớp 4, 10 tuổi lớp 5, 11 tuổi lớp 6, 12 tuổi lớp 7, 13 tuổi lớp 8, 14 tuổi lớp 9, 15 tuổi lớp 10, 16 tuổi lớp 11, 17 tuổi lớp 12. Nên hỏi lại khối lớp thực tế nếu chưa rõ.'
  },
  {
    key: 'nguoi-di-lam-ban',
    terms: ['bận đi làm', 'chỉ rảnh buổi tối', 'học cuối tuần', 'không có thời gian đi học'],
    meaning:
      'Người học có ít thời gian cố định. Nên cân nhắc khóa Video (học lúc rảnh) hoặc khóa Online có lịch buổi tối và cuối tuần; học Offline cần thống nhất lịch với gia sư.'
  },
  {
    key: 'ngan-sach-thap',
    terms: ['học phí rẻ', 'tiết kiệm chi phí', 'ngân sách thấp', 'khóa miễn phí', 'học thử'],
    meaning:
      'Quan tâm chi phí thấp. Nên xem các khóa miễn phí hoặc khóa có học phí thấp trong danh sách, và luôn kiểm tra giá thực tế của từng khóa trước khi kết luận.'
  }
];

/** Chuyển từ điển thành các chunk để embed (mỗi mục 1 chunk, entity_key = slug). */
export function buildGlossaryDocs(): AdvisorIndexChunk[] {
  return ADVISOR_GLOSSARY.map((entry) => {
    const quotedTerms = entry.terms.map((term) => `"${term}"`).join(', ');
    const content = `Người dùng có thể nói: ${quotedTerms}. Cách hiểu: ${entry.meaning}`;
    return {
      entity_type: 'glossary',
      entity_key: entry.key,
      chunk_index: 0,
      content,
      content_hash: hashContent(content)
    };
  });
}
