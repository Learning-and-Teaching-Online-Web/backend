import { beforeEach, describe, expect, it, vi } from 'vitest';
import jwt from 'jsonwebtoken';

// Mock repository + các phụ thuộc ngoài: không đụng DB / email / Supabase thật
vi.mock('../../repositories/user.repository', () => ({
  userRepository: {
    findByEmail: vi.fn(),
    createUser: vi.fn(),
    updateUserEmailVerified: vi.fn(),
    updateSocialInfo: vi.fn(),
    saveRefreshToken: vi.fn(),
    findRefreshToken: vi.fn(),
    deleteRefreshToken: vi.fn(),
  },
}));
vi.mock('../email.service', () => ({ emailService: {} }));
vi.mock('../../config/supabase', () => ({ supabaseAdmin: {} }));
vi.mock('../../config/prisma', () => ({ prisma: {} }));

import { userRepository } from '../../repositories/user.repository';
import { authService } from '../auth.service';
import { jwtUtil } from '../../utils/jwt.util';
import { optionalAuth } from '../../middlewares/auth.middleware';

const repo = userRepository as unknown as Record<string, ReturnType<typeof vi.fn>>;

beforeEach(() => {
  vi.clearAllMocks();
  repo.createUser.mockImplementation(async (data: Record<string, unknown>) => ({ user_id: 'u-new', ...data }));
});

describe('S1: hoàn tất đăng ký Google', () => {
  const validToken = () =>
    jwtUtil.generateGoogleSignupToken({ email: 'real@gmail.com', fullName: 'Real User', googleId: 'g-1' });

  it('từ chối vai trò admin', async () => {
    await expect(
      authService.completeGoogleSignup({ signupToken: validToken(), role: 'admin' }),
    ).rejects.toThrow('Vai trò đăng ký không hợp lệ');
    expect(repo.createUser).not.toHaveBeenCalled();
  });

  it('từ chối khi không có token do server ký (chỉ gửi email tùy ý)', async () => {
    await expect(
      authService.completeGoogleSignup({ email: 'victim@gmail.com', fullName: 'X', role: 'student' } as never),
    ).rejects.toThrow();
    expect(repo.createUser).not.toHaveBeenCalled();
  });

  it('từ chối token giả mạo / sai mục đích', async () => {
    const accessToken = jwtUtil.generateAccessToken({ userId: 'u1', email: 'a@b.c', role: 'student' });
    await expect(
      authService.completeGoogleSignup({ signupToken: accessToken, role: 'student' }),
    ).rejects.toThrow();
    const forged = jwt.sign({ purpose: 'google_signup', email: 'a@b.c' }, 'wrong-secret');
    await expect(
      authService.completeGoogleSignup({ signupToken: forged, role: 'student' }),
    ).rejects.toThrow();
    expect(repo.createUser).not.toHaveBeenCalled();
  });

  it('tạo tài khoản với email lấy từ token, bỏ qua email client gửi lên', async () => {
    repo.findByEmail.mockResolvedValue(null);
    const result = await authService.completeGoogleSignup({
      signupToken: validToken(),
      role: 'tutor',
      email: 'attacker@evil.com',
    } as never);
    expect(repo.createUser).toHaveBeenCalledWith(
      expect.objectContaining({ email: 'real@gmail.com', role: 'tutor', social_provider: 'google' }),
    );
    expect(result.access_token).toBeTruthy();
  });
});

describe('S2: đăng nhập bằng mật khẩu', () => {
  it('từ chối tài khoản Google chưa đặt mật khẩu dù nhập mật khẩu bất kỳ', async () => {
    repo.findByEmail.mockResolvedValue({
      user_id: 'u-g',
      email: 'g@gmail.com',
      password: null,
      social_provider: 'google',
      email_verified: true,
      status: 'active',
      role: 'student',
    });
    await expect(authService.signIn({ email: 'g@gmail.com', password: 'anything' })).rejects.toThrow(
      /đăng ký bằng Google/,
    );
    expect(repo.saveRefreshToken).not.toHaveBeenCalled();
  });
});

describe('N1: gia hạn token giữ nguyên họ tên', () => {
  it('access token mới có full_name', async () => {
    const refresh = jwtUtil.generateRefreshToken({ userId: 'u1', email: 'a@b.c', role: 'tutor', full_name: 'Nguyễn Văn A' });
    repo.findRefreshToken.mockResolvedValue({ expires_at: new Date(Date.now() + 60_000), user: { status: 'active' } });
    const { access_token } = await authService.refreshAccessToken(refresh);
    expect(jwtUtil.verifyAccessToken(access_token).full_name).toBe('Nguyễn Văn A');
  });
});

describe('C7: optionalAuth với token hết hạn', () => {
  const run = async (token: string) => {
    const json = vi.fn();
    const status = vi.fn(() => ({ json }));
    const next = vi.fn();
    await optionalAuth({ headers: { authorization: `Bearer ${token}` } } as never, { status } as never, next);
    return { status, next };
  };

  it('trả 401 để frontend gia hạn token', async () => {
    const expired = jwt.sign(
      { userId: 'u1', email: 'a@b.c', role: 'student', exp: Math.floor(Date.now() / 1000) - 60 },
      process.env.JWT_ACCESS_SECRET || 'vitest-only-JWT_ACCESS_SECRET',
    );
    const { status, next } = await run(expired);
    expect(status).toHaveBeenCalledWith(401);
    expect(next).not.toHaveBeenCalled();
  });

  it('token sai chữ ký vẫn được coi là khách', async () => {
    const { status, next } = await run(jwt.sign({ userId: 'u1' }, 'wrong'));
    expect(status).not.toHaveBeenCalled();
    expect(next).toHaveBeenCalled();
  });
});
