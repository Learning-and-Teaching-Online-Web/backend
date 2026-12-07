/**
 * Bộ câu hỏi chuẩn (golden set) để đánh giá truy hồi của Chatbox AI tư vấn [LEAD-ADV-02].
 *
 * Nhóm: a = rõ ràng · b = mơ hồ về mục tiêu · c = mơ hồ về hoàn cảnh · d = không dấu/viết tắt/lỗi chính tả
 *       x = lạc đề hoặc quá chung chung (kết quả đúng là mức LOW, không có thẻ).
 * Đáp án mô tả bằng mẫu regex trên TÊN khóa học đã bỏ dấu, viết thường (không dùng id vì id khác nhau giữa các DB).
 * Danh mục demo hiện tại thiên về lập trình; khi thêm khóa mới (Toán, Tiếng Anh...) hãy bổ sung câu hỏi tương ứng.
 */

export type GoldenGroup = 'a' | 'b' | 'c' | 'd' | 'x';

export interface GoldenCase {
  id: string;
  group: GoldenGroup;
  query: string;
  /** Mẫu regex (đã bỏ dấu, chữ thường) khớp tên khóa đúng. Bỏ trống khi expectLow. */
  expectTitle?: string;
  /** Kết quả đúng là mức LOW (không có thẻ). */
  expectLow?: boolean;
  /** Câu quá chung chung: bước hiểu câu hỏi chưa rút ra được nhu cầu cụ thể nào. */
  vague?: boolean;
}

export const GOLDEN_GROUP_LABELS: Record<GoldenGroup, string> = {
  a: 'Rõ ràng',
  b: 'Mơ hồ về mục tiêu',
  c: 'Mơ hồ về hoàn cảnh',
  d: 'Không dấu / viết tắt / sai chính tả',
  x: 'Lạc đề / quá chung chung'
};

export const GOLDEN_SET: readonly GoldenCase[] = [
  // a — rõ ràng
  { id: 'a01', group: 'a', query: 'Khóa học ReactJS cơ bản cho người mới bắt đầu', expectTitle: 'react' },
  { id: 'a02', group: 'a', query: 'Khóa Python miễn phí', expectTitle: 'python' },
  { id: 'a03', group: 'a', query: 'Học Java cơ bản', expectTitle: '\\bjava\\b' },
  { id: 'a04', group: 'a', query: 'Khóa Spring Boot phát triển backend nâng cao', expectTitle: 'spring boot' },
  { id: 'a05', group: 'a', query: 'Học thiết kế cơ sở dữ liệu, chuẩn hóa và vẽ ERD', expectTitle: 'database' },
  { id: 'a06', group: 'a', query: 'Khóa xây dựng REST API với Express và Prisma', expectTitle: 'nodejs|rest api' },
  { id: 'a07', group: 'a', query: 'Khóa học C++ cho người mất gốc', expectTitle: 'c\\+\\+' },
  { id: 'a08', group: 'a', query: 'React nâng cao: hooks, context, Redux Toolkit', expectTitle: 'react.*nang cao' },
  { id: 'a09', group: 'a', query: 'Khóa học triết học Mác Lênin', expectTitle: 'triet hoc' },
  { id: 'a11', group: 'a', query: 'Khóa luyện thi IELTS 6.5', expectTitle: 'ielts' },
  { id: 'a12', group: 'a', query: 'Học Vật lý 12 điện xoay chiều', expectTitle: 'vat ly 12' },
  { id: 'a13', group: 'a', query: 'Khóa Tin học văn phòng Word Excel', expectTitle: 'tin hoc van phong' },
  { id: 'a10', group: 'a', query: 'Khóa JavaScript siêu cấp', expectTitle: 'javascript nang cao' },

  // b — mơ hồ về mục tiêu
  { id: 'b01', group: 'b', query: 'Mình muốn làm web nhưng chưa biết bắt đầu từ đâu', expectTitle: 'react|nodejs|fullstack|database' },
  { id: 'b02', group: 'b', query: 'Muốn đi làm backend thì nên học gì', expectTitle: 'nodejs|spring|java|database' },
  { id: 'b03', group: 'b', query: 'Mình muốn học lập trình để xin việc', expectTitle: 'react|java|python|nodejs|c\\+\\+|js|javascript|fullstack' },
  { id: 'b04', group: 'b', query: 'Muốn tạo trang web bán hàng online', expectTitle: 'react|nodejs|fullstack|database' },
  { id: 'b05', group: 'b', query: 'Ngôn ngữ lập trình nào dễ nhất cho người mới', expectTitle: 'python|java|c\\+\\+|js|javascript' },
  { id: 'b06', group: 'b', query: 'Học cách lưu trữ và quản lý dữ liệu cho ứng dụng', expectTitle: 'database' },
  { id: 'b07', group: 'b', query: 'Mình cần ôn môn chính trị để qua môn đại học', expectTitle: 'triet hoc' },
  { id: 'b08', group: 'b', query: 'Muốn tự viết API cho ứng dụng của mình', expectTitle: 'nodejs|rest api|spring' },

  // c — mơ hồ về hoàn cảnh
  { id: 'c01', group: 'c', query: 'Con mình mất gốc lập trình C++, sắp thi', expectTitle: 'c\\+\\+' },
  { id: 'c02', group: 'c', query: 'Mình đi làm cả ngày, chỉ rảnh buổi tối, muốn học lập trình online', expectTitle: 'react|java|python|nodejs|js|javascript|database|fullstack' },
  { id: 'c03', group: 'c', query: 'Em là sinh viên năm nhất, ngân sách hạn chế, muốn học thử miễn phí', expectTitle: 'python|javascript nang cao|thi test' },
  { id: 'c04', group: 'c', query: 'Mình bị mất gốc Java từ hồi đại học, giờ muốn học lại', expectTitle: '\\bjava\\b' },
  { id: 'c05', group: 'c', query: 'Bé nhà mình ngại giao tiếp, nên học gì', expectTitle: 'tre em' },
  { id: 'c06', group: 'c', query: 'Con mình lớp 9 sắp thi vào 10, mất gốc Toán', expectTitle: 'toan 9' },

  // d — không dấu / viết tắt / sai chính tả
  { id: 'd01', group: 'd', query: 'khoa hoc reactjs co ban', expectTitle: 'react' },
  { id: 'd02', group: 'd', query: 'hoc python mien phi', expectTitle: 'python' },
  { id: 'd03', group: 'd', query: 'hoc java co ban cho nguoi moi', expectTitle: '\\bjava\\b' },
  { id: 'd04', group: 'd', query: 'csdl chuan hoa erd', expectTitle: 'database' },
  { id: 'd05', group: 'd', query: 'khoa spring boot backend', expectTitle: 'spring boot' },
  { id: 'd06', group: 'd', query: 'hok C++ cho ng mat goc', expectTitle: 'c\\+\\+' },
  { id: 'd07', group: 'd', query: 'nodejs api expres', expectTitle: 'nodejs|rest api' },
  { id: 'd08', group: 'd', query: 'triet hoc mac le nin', expectTitle: 'triet hoc' },

  // x — lạc đề / quá chung chung
  { id: 'x01', group: 'x', query: 'Hôm nay thời tiết thế nào', expectLow: true },
  { id: 'x02', group: 'x', query: 'Cho mình công thức nấu phở bò', expectLow: true },
  { id: 'x03', group: 'x', query: 'Mình muốn học gì đó hay hay', expectLow: true, vague: true },
  { id: 'x04', group: 'x', query: 'Học nhảy hiện đại cho người mới', expectLow: true }
];
