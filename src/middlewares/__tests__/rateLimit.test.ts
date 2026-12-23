import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { NextFunction, Request, Response } from 'express';
import { createRateLimiter, getRateLimitKey, loginEmailRateLimit, loginIpRateLimit, resetRateLimits } from '../rateLimit.middleware';

function mockRes() {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  const setHeader = vi.fn();
  return { res: { status, setHeader } as unknown as Response, status, json, setHeader };
}

function mockReq(user?: { user_id: string }, ip = '1.1.1.1'): Request {
  return { ip, user } as unknown as Request;
}

function hit(limiter: ReturnType<typeof createRateLimiter>, req: Request) {
  const next = vi.fn() as unknown as NextFunction;
  const out = mockRes();
  limiter(req, out.res, next);
  return { next: next as unknown as ReturnType<typeof vi.fn>, ...out };
}

const options = { scope: 'test', windowMs: 60_000, max: 3, message: 'Quá nhanh' };

beforeEach(() => {
  resetRateLimits();
  vi.useFakeTimers();
  vi.setSystemTime(new Date('2026-01-01T00:00:00Z'));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('createRateLimiter', () => {
  it('cho qua đến hết hạn mức, yêu cầu tiếp theo ➜ 429 kèm retry_after_seconds', () => {
    const limiter = createRateLimiter(options);
    const req = mockReq({ user_id: 'u1' });

    for (let i = 0; i < 3; i++) expect(hit(limiter, req).next).toHaveBeenCalled();

    vi.advanceTimersByTime(20_000);
    const blocked = hit(limiter, req);
    expect(blocked.next).not.toHaveBeenCalled();
    expect(blocked.status).toHaveBeenCalledWith(429);
    expect(blocked.json).toHaveBeenCalledWith({ success: false, error: 'Quá nhanh', retry_after_seconds: 40 });
    expect(blocked.setHeader).toHaveBeenCalledWith('Retry-After', '40');
  });

  it('Test Case 3: người dùng khác (hoặc IP khác) không bị ảnh hưởng', () => {
    const limiter = createRateLimiter(options);
    const heavy = mockReq({ user_id: 'u1' });
    for (let i = 0; i < 4; i++) hit(limiter, heavy);

    expect(hit(limiter, heavy).status).toHaveBeenCalledWith(429);
    expect(hit(limiter, mockReq({ user_id: 'u2' })).next).toHaveBeenCalled();
    expect(hit(limiter, mockReq(undefined, '2.2.2.2')).next).toHaveBeenCalled();
  });

  it('khách tính theo IP: cùng IP dùng chung hạn mức', () => {
    const limiter = createRateLimiter(options);
    for (let i = 0; i < 3; i++) hit(limiter, mockReq(undefined, '9.9.9.9'));

    expect(hit(limiter, mockReq(undefined, '9.9.9.9')).status).toHaveBeenCalledWith(429);
  });

  it('hết cửa sổ thời gian ➜ được dùng lại', () => {
    const limiter = createRateLimiter(options);
    const req = mockReq({ user_id: 'u1' });
    for (let i = 0; i < 4; i++) hit(limiter, req);

    vi.advanceTimersByTime(60_001);
    expect(hit(limiter, req).next).toHaveBeenCalled();
  });

  it('các nhóm giới hạn (scope) không dùng chung bộ đếm', () => {
    const a = createRateLimiter({ ...options, scope: 'a', max: 1 });
    const b = createRateLimiter({ ...options, scope: 'b', max: 1 });
    const req = mockReq({ user_id: 'u1' });

    expect(hit(a, req).next).toHaveBeenCalled();
    expect(hit(b, req).next).toHaveBeenCalled();
    expect(hit(a, req).status).toHaveBeenCalledWith(429);
  });
});

describe('getRateLimitKey', () => {
  it('ưu tiên user, không có thì dùng IP', () => {
    expect(getRateLimitKey(mockReq({ user_id: 'u1' }))).toBe('u:u1');
    expect(getRateLimitKey(mockReq(undefined, '3.3.3.3'))).toBe('ip:3.3.3.3');
  });
});

describe('N6: giới hạn đăng nhập', () => {
  const loginReq = (email: string, ip: string) => ({ ip, body: { email } }) as unknown as Request;

  it('chặn sau 10 lần thử cùng một email, kể cả đổi IP và viết hoa/thường khác nhau', () => {
    for (let i = 0; i < 10; i++) {
      expect(hit(loginEmailRateLimit, loginReq(i % 2 ? 'Victim@Mail.com' : 'victim@mail.com', `10.0.0.${i}`)).next).toHaveBeenCalled();
    }
    const blocked = hit(loginEmailRateLimit, loginReq('victim@mail.com', '10.0.0.99'));
    expect(blocked.next).not.toHaveBeenCalled();
    expect(blocked.status).toHaveBeenCalledWith(429);
    // Email khác không bị ảnh hưởng
    expect(hit(loginEmailRateLimit, loginReq('other@mail.com', '10.0.0.99')).next).toHaveBeenCalled();
  });

  it('chặn sau 30 lần thử từ cùng một IP và mở lại sau 15 phút', () => {
    for (let i = 0; i < 30; i++) {
      expect(hit(loginIpRateLimit, loginReq(`user${i}@mail.com`, '2.2.2.2')).next).toHaveBeenCalled();
    }
    expect(hit(loginIpRateLimit, loginReq('x@mail.com', '2.2.2.2')).status).toHaveBeenCalledWith(429);
    vi.advanceTimersByTime(15 * 60 * 1000 + 1);
    expect(hit(loginIpRateLimit, loginReq('x@mail.com', '2.2.2.2')).next).toHaveBeenCalled();
  });

  it('không có email trong body thì bỏ qua giới hạn theo email (để controller trả lỗi thiếu dữ liệu)', () => {
    for (let i = 0; i < 20; i++) {
      expect(hit(loginEmailRateLimit, { ip: '3.3.3.3', body: {} } as unknown as Request).next).toHaveBeenCalled();
    }
  });
});
