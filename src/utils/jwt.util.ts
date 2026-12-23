import jwt from 'jsonwebtoken';
import '../config/env';

// Khóa bí mật bắt buộc lấy từ biến môi trường; không có khóa mặc định trong code
// (khóa mặc định công khai cho phép bất kỳ ai giả mạo token, kể cả token admin).
function requireSecret(name: 'JWT_ACCESS_SECRET' | 'JWT_REFRESH_SECRET'): string {
  const value = (process.env[name] || '').trim();
  if (!value) {
    // Chỉ khi chạy unit test (vitest) mới dùng khóa tạm, để test không phụ thuộc file .env.
    if (process.env.VITEST) return `vitest-only-${name}`;
    throw new Error(`Thiếu biến môi trường ${name}. Hãy đặt một chuỗi ngẫu nhiên dài trong file .env`);
  }
  return value;
}

export interface JwtUserPayload {
  userId: string;
  email: string;
  role: string;
  full_name?: string;
}

/** Thông tin Google đã được server xác minh ở bước callback, dùng để hoàn tất đăng ký. */
export interface GoogleSignupPayload {
  purpose: 'google_signup';
  email: string;
  fullName: string;
  googleId: string;
}

export const jwtUtil = {
  generateAccessToken(payload: JwtUserPayload): string {
    return jwt.sign(payload, requireSecret('JWT_ACCESS_SECRET'), { expiresIn: '2h' });
  },

  generateRefreshToken(payload: JwtUserPayload): string {
    return jwt.sign(payload, requireSecret('JWT_REFRESH_SECRET'), { expiresIn: '7d' });
  },

  verifyAccessToken(token: string): JwtUserPayload {
    return jwt.verify(token, requireSecret('JWT_ACCESS_SECRET')) as JwtUserPayload;
  },

  verifyRefreshToken(token: string): JwtUserPayload {
    return jwt.verify(token, requireSecret('JWT_REFRESH_SECRET')) as JwtUserPayload;
  },

  generateGoogleSignupToken(data: Omit<GoogleSignupPayload, 'purpose'>): string {
    const payload: GoogleSignupPayload = { purpose: 'google_signup', ...data };
    return jwt.sign(payload, requireSecret('JWT_ACCESS_SECRET'), { expiresIn: '15m' });
  },

  verifyGoogleSignupToken(token: string): GoogleSignupPayload {
    const decoded = jwt.verify(token, requireSecret('JWT_ACCESS_SECRET')) as GoogleSignupPayload;
    if (decoded?.purpose !== 'google_signup' || !decoded.email) {
      throw new Error('invalid google signup token');
    }
    return decoded;
  }
};

/** Gọi khi khởi động server để dừng sớm nếu thiếu khóa JWT. */
export function assertJwtSecretsConfigured(): void {
  requireSecret('JWT_ACCESS_SECRET');
  requireSecret('JWT_REFRESH_SECRET');
}
