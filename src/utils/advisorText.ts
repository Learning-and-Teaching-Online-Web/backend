import { createHash } from 'node:crypto';

/**
 * Tiện ích xử lý văn bản cho Chatbox AI tư vấn [BE-ADV-02].
 */

/** Gộp mọi khoảng trắng liên tiếp (kể cả xuống dòng) thành 1 dấu cách và cắt hai đầu. */
export function collapseWhitespace(text: string): string {
  return text.replace(/\s+/g, ' ').trim();
}

/**
 * Chuẩn hóa tiếng Việt để so khớp không phân biệt dấu/hoa thường:
 * "Toán Lớp 9, Đại số" ➜ "toan lop 9, dai so".
 */
export function normalizeVietnamese(text: string): string {
  return collapseWhitespace(
    text
      .normalize('NFD')
      .replace(/\p{M}/gu, '')
      .replace(/đ/g, 'd')
      .replace(/Đ/g, 'D')
      .toLowerCase()
  );
}

/** SHA-256 (hex, 64 ký tự) của nội dung, dùng làm content_hash để biết khi nào cần embed lại. */
export function hashContent(text: string): string {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

export interface EmbeddingCacheKeyParams {
  model: string;
  taskType: string;
  dimension: number;
  text: string;
}

/**
 * Khóa cache cho embedding của một câu truy vấn.
 * Chỉ gộp khoảng trắng và đổi chữ thường (KHÔNG bỏ dấu) vì "toán" và "toan" có thể cho vector khác nhau.
 * Khác model / taskType / số chiều ➜ khác khóa.
 */
export function buildEmbeddingCacheKey(params: EmbeddingCacheKeyParams): string {
  const textHash = hashContent(collapseWhitespace(params.text).toLowerCase());
  return `${params.model}:${params.taskType}:${params.dimension}:${textHash}`;
}

const REQUESTED_TUTOR_NAME_PATTERN =
  /(?:gia sư|giảng viên|thầy|cô|giáo viên)(?:\s+nào)?(?:\s+có)?\s+tên(?:\s+là)?\s+([\p{L}\d][\p{L}\d\s]{0,35}?)(?=\s+(?:dạy|môn|ở|tại|lớp|giá|học|không|ko|khong|k|chưa|à|ạ|nhỉ|nhé|hả|vậy|đâu)\b|[?!.,;:]|$)/iu;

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
export function extractRequestedTutorName(message: string): string | null {
  if (typeof message !== 'string') return null;
  const cleaned = collapseWhitespace(message);
  if (!cleaned) return null;

  const match = REQUESTED_TUTOR_NAME_PATTERN.exec(cleaned);
  if (!match?.[1]) return null;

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
export function matchesNormalizedTokens(haystack: string, needle: string): boolean {
  const normalizedNeedle = normalizeVietnamese(needle).replace(/[^\p{L}\p{N}\s]/gu, ' ').trim();
  if (!normalizedNeedle) return false;
  const needleTokens = normalizedNeedle.split(/\s+/).filter(Boolean);
  if (needleTokens.length === 0) return false;

  const haystackTokens = new Set(
    normalizeVietnamese(haystack)
      .replace(/[^\p{L}\p{N}\s]/gu, ' ')
      .split(/\s+/)
      .filter(Boolean)
  );

  return needleTokens.every((token) => haystackTokens.has(token));
}

const SUBJECT_ALIAS_GROUPS: readonly (readonly string[])[] = [
  ['tieng anh', 'anh van', 'english', 'ielts', 'toeic', 'ngoai ngu'],
  ['lap trinh', 'cntt', 'cong nghe thong tin', 'c++', 'c#', 'java', 'python', 'javascript', 'react', 'sql', 'web', 'tin hoc'],
  ['toan', 'toan hoc', 'dai so', 'hinh hoc', 'giai tich'],
  ['ly', 'vat ly', 'vat li'],
  ['hoa', 'hoa hoc'],
  ['van', 'ngu van', 'van hoc']
];

/**
 * Kiểm tra khóa học có liên quan đến môn học người dùng yêu cầu hay không.
 */
export function courseMatchesRequestedSubject(
  courseTitle: string,
  courseSubject: string | null | undefined,
  requestedSubject: string
): boolean {
  const reqNorm = normalizeVietnamese(requestedSubject);
  if (!reqNorm) return true;

  const hayNorm = normalizeVietnamese(`${courseSubject ?? ''} ${courseTitle}`);
  if (!hayNorm) return false;
  if (hayNorm.includes(reqNorm) || matchesNormalizedTokens(hayNorm, reqNorm)) {
    return true;
  }

  for (const group of SUBJECT_ALIAS_GROUPS) {
    const reqInGroup = group.some((alias) => reqNorm.includes(alias) || alias === reqNorm);
    if (!reqInGroup) continue;
    if (group.some((alias) => hayNorm.includes(alias))) {
      return true;
    }
  }

  return false;
}
