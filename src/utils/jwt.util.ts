import jwt from 'jsonwebtoken';
import '../config/env';

function getRequiredSecret(envKey: 'JWT_ACCESS_SECRET' | 'JWT_REFRESH_SECRET'): string {
  const value = (process.env[envKey] || '').trim();
  if (!value) {
    throw new Error(`Thiếu biến môi trường bắt buộc: ${envKey}`);
  }
  return value;
}

// Fail fast khi khởi động nếu thiếu khóa bí mật JWT (BUG-002)
const ACCESS_SECRET = getRequiredSecret('JWT_ACCESS_SECRET');
const REFRESH_SECRET = getRequiredSecret('JWT_REFRESH_SECRET');

export interface JwtUserPayload {
  userId: string;
  email: string;
  role: string;
  full_name?: string;
}

export interface GoogleSignupTokenPayload {
  purpose: 'google_signup';
  email: string;
  fullName: string;
  googleId?: string;
}

export const jwtUtil = {
  generateAccessToken(payload: JwtUserPayload): string {
    return jwt.sign(payload, ACCESS_SECRET, { expiresIn: '2h' });
  },

  generateRefreshToken(payload: JwtUserPayload): string {
    return jwt.sign(payload, REFRESH_SECRET, { expiresIn: '7d' });
  },

  verifyAccessToken(token: string): JwtUserPayload {
    return jwt.verify(token, ACCESS_SECRET) as JwtUserPayload;
  },

  verifyRefreshToken(token: string): JwtUserPayload {
    return jwt.verify(token, REFRESH_SECRET) as JwtUserPayload;
  },

  /** Vé tạm có chữ ký (15 phút) cấp sau bước Google OAuth callback để chống gọi tự do /auth/google/complete (BUG-001). */
  generateGoogleSignupToken(payload: Omit<GoogleSignupTokenPayload, 'purpose'>): string {
    return jwt.sign(
      { ...payload, purpose: 'google_signup' },
      ACCESS_SECRET,
      { expiresIn: '15m' }
    );
  },

  verifyGoogleSignupToken(token: string): GoogleSignupTokenPayload {
    const decoded = jwt.verify(token, ACCESS_SECRET) as Partial<GoogleSignupTokenPayload>;
    if (!decoded || decoded.purpose !== 'google_signup' || !decoded.email) {
      throw new Error('Vé xác thực Google không hợp lệ');
    }
    return {
      purpose: 'google_signup',
      email: decoded.email,
      fullName: decoded.fullName || decoded.email.split('@')[0],
      googleId: decoded.googleId
    };
  }
};
