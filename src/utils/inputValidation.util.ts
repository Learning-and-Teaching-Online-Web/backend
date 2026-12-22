/**
 * Bộ hàm kiểm tra và chuẩn hóa dữ liệu đầu vào dùng chung cho Backend (BUG-012).
 * Chặn chuỗi toàn khoảng trắng, sai định dạng email/SĐT, số âm/NaN/vượt biên và ngày sinh vô lý.
 */

const EMAIL_REGEX = /^[^\s@]+@[^\s@]+\.[^\s@]{2,}$/;
const VN_PHONE_REGEX = /^0[235789]\d{8,9}$/;

export function normalizeTrimmedString(value: unknown): string {
  if (typeof value !== 'string') return '';
  return value.trim();
}

export function isValidEmail(email: unknown): boolean {
  if (typeof email !== 'string') return false;
  const trimmed = email.trim();
  if (!trimmed || trimmed.length > 254) return false;
  return EMAIL_REGEX.test(trimmed);
}

export function normalizePhoneDigits(phone: unknown): string {
  if (typeof phone !== 'string') return '';
  let digits = phone.replace(/[\s.\-()]/g, '');
  if (digits.startsWith('+84')) {
    digits = '0' + digits.slice(3);
  } else if (digits.startsWith('84') && digits.length >= 10) {
    digits = '0' + digits.slice(2);
  }
  return digits;
}

export function isValidVietnamesePhone(phone: unknown): boolean {
  const normalized = normalizePhoneDigits(phone);
  return VN_PHONE_REGEX.test(normalized);
}

export function requireNonEmptyText(
  value: unknown,
  label: string,
  options: { minLength?: number; maxLength?: number } = {}
): string {
  const trimmed = normalizeTrimmedString(value);
  const minLength = options.minLength ?? 1;
  const maxLength = options.maxLength ?? 500;

  if (!trimmed) {
    throw new Error(`${label} không được để trống`);
  }
  if (trimmed.length < minLength) {
    throw new Error(`${label} phải có ít nhất ${minLength} ký tự`);
  }
  if (trimmed.length > maxLength) {
    throw new Error(`${label} không được vượt quá ${maxLength} ký tự`);
  }
  return trimmed;
}

export function validateFiniteNumber(
  value: unknown,
  label: string,
  options: { min?: number; max?: number; integer?: boolean } = {}
): number {
  if (value === '' || value === null || value === undefined || typeof value === 'boolean') {
    throw new Error(`${label} không hợp lệ`);
  }
  const num = Number(value);
  if (!Number.isFinite(num)) {
    throw new Error(`${label} phải là một số hợp lệ`);
  }
  if (options.integer && !Number.isInteger(num)) {
    throw new Error(`${label} phải là số nguyên`);
  }
  if (options.min !== undefined && num < options.min) {
    throw new Error(`${label} không được nhỏ hơn ${options.min.toLocaleString('vi-VN')}`);
  }
  if (options.max !== undefined && num > options.max) {
    throw new Error(`${label} không được vượt quá ${options.max.toLocaleString('vi-VN')}`);
  }
  return num;
}

export function validateOptionalDateOfBirth(value: unknown): Date | undefined {
  if (value === undefined || value === null || value === '') return undefined;
  const parsed = new Date(String(value));
  if (isNaN(parsed.getTime())) {
    throw new Error('Ngày sinh không hợp lệ');
  }
  const now = new Date();
  if (parsed.getTime() > now.getTime()) {
    throw new Error('Ngày sinh không được nằm ở tương lai');
  }
  if (parsed.getFullYear() < 1920) {
    throw new Error('Năm sinh không hợp lệ');
  }
  return parsed;
}
