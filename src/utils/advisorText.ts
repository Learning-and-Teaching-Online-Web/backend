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
