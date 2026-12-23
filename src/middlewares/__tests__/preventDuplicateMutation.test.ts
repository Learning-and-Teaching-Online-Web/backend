import { EventEmitter } from 'events';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Request, Response } from 'express';
import {
  createDuplicateMutationGuard,
  resetDuplicateMutationGuard,
} from '../preventDuplicateMutation.middleware';

function createMockReq(overrides: Partial<Request> & { user?: { id: string } } = {}): Request {
  return {
    method: 'POST',
    originalUrl: '/api/tutors/wallet/withdraw',
    url: '/api/tutors/wallet/withdraw',
    path: '/tutors/wallet/withdraw',
    headers: {},
    body: { amount: 500000, bankName: 'Techcombank', bankAccount: '123456' },
    ip: '127.0.0.1',
    ...overrides,
  } as unknown as Request;
}

function createMockRes() {
  const emitter = new EventEmitter();
  const res = Object.assign(emitter, {
    statusCode: 200,
    body: undefined as unknown,
    status(code: number) {
      this.statusCode = code;
      return this;
    },
    json(payload: unknown) {
      this.body = payload;
      return this;
    },
    finish(statusCode = 200) {
      this.statusCode = statusCode;
      this.emit('finish');
    },
  });
  return res as unknown as Response & {
    statusCode: number;
    body: any;
    finish: (code?: number) => void;
  };
}

describe('preventDuplicateMutation middleware', () => {
  beforeEach(() => {
    resetDuplicateMutationGuard();
    vi.useRealTimers();
  });

  it('chặn request trùng đang xử lý (in-flight) và trả về 409 DUPLICATE_REQUEST', () => {
    const middleware = createDuplicateMutationGuard({ cooldownMs: 3000 });
    const req1 = createMockReq({ user: { id: 'user-1' } });
    const res1 = createMockRes();
    const next1 = vi.fn();

    middleware(req1, res1, next1);
    expect(next1).toHaveBeenCalledTimes(1);

    // Click lần 2 trong lúc request 1 chưa xong
    const req2 = createMockReq({ user: { id: 'user-1' } });
    const res2 = createMockRes();
    const next2 = vi.fn();

    middleware(req2, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(409);
    expect(res2.body?.code).toBe('DUPLICATE_REQUEST');

    res1.finish(201);
  });

  it('giữ cửa sổ chống trùng 3 giây sau khi thành công, và cho phép thực hiện lại sau 3 giây', () => {
    vi.useFakeTimers();
    const middleware = createDuplicateMutationGuard({ cooldownMs: 3000 });

    const req1 = createMockReq({ user: { id: 'user-1' } });
    const res1 = createMockRes();
    const next1 = vi.fn();
    middleware(req1, res1, next1);
    res1.finish(201);
    expect(next1).toHaveBeenCalledTimes(1);

    // Sau 1 giây bấm lại cùng payload -> bị chặn
    vi.advanceTimersByTime(1000);
    const req2 = createMockReq({ user: { id: 'user-1' } });
    const res2 = createMockRes();
    const next2 = vi.fn();
    middleware(req2, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(409);

    // Sau tổng 3.1 giây -> cho phép rút lần 2 bình thường
    vi.advanceTimersByTime(2100);
    const req3 = createMockReq({ user: { id: 'user-1' } });
    const res3 = createMockRes();
    const next3 = vi.fn();
    middleware(req3, res3, next3);
    expect(next3).toHaveBeenCalledTimes(1);
    res3.finish(201);
  });

  it('mở khóa ngay nếu request trước bị lỗi 4xx để người dùng thử lại được liền', () => {
    const middleware = createDuplicateMutationGuard({ cooldownMs: 3000 });

    const req1 = createMockReq({ user: { id: 'user-1' } });
    const res1 = createMockRes();
    const next1 = vi.fn();
    middleware(req1, res1, next1);
    res1.finish(400);

    const req2 = createMockReq({ user: { id: 'user-1' } });
    const res2 = createMockRes();
    const next2 = vi.fn();
    middleware(req2, res2, next2);
    expect(next2).toHaveBeenCalledTimes(1);
    res2.finish(200);
  });

  it('chặn trùng theo X-Idempotency-Key kể cả khi upload multipart/form-data', () => {
    const middleware = createDuplicateMutationGuard({ cooldownMs: 3000 });

    const req1 = createMockReq({
      user: { id: 'user-1' },
      originalUrl: '/api/courses/c-1/lessons',
      headers: {
        'content-type': 'multipart/form-data; boundary=---123',
        'content-length': '204800',
        'x-idempotency-key': 'idem-abc-1',
      },
      body: {},
    });
    const res1 = createMockRes();
    const next1 = vi.fn();
    middleware(req1, res1, next1);
    res1.finish(201);
    expect(next1).toHaveBeenCalledTimes(1);

    const req2 = createMockReq({
      user: { id: 'user-1' },
      originalUrl: '/api/courses/c-1/lessons',
      headers: {
        'content-type': 'multipart/form-data; boundary=---456',
        'content-length': '204800',
        'x-idempotency-key': 'idem-abc-1',
      },
      body: {},
    });
    const res2 = createMockRes();
    const next2 = vi.fn();
    middleware(req2, res2, next2);
    expect(next2).not.toHaveBeenCalled();
    expect(res2.statusCode).toBe(409);
  });

  it('bỏ qua GET và các route miễn trừ (webhook ZaloPay, refresh token, heartbeat)', () => {
    const middleware = createDuplicateMutationGuard({ cooldownMs: 3000 });
    const cases: Array<Partial<Request>> = [
      { method: 'GET', originalUrl: '/api/tutors/wallet' },
      { method: 'POST', originalUrl: '/api/payments/zalopay/callback' },
      { method: 'POST', originalUrl: '/api/payments/zalopay/verify', body: { app_trans_id: '261223_12345' } },
      { method: 'POST', originalUrl: '/api/auth/refresh' },
      { method: 'POST', originalUrl: '/api/classroom/sch-1/attendance/heartbeat' },
      { method: 'POST', originalUrl: '/api/courses/c-1/lessons/l-1/watch-progress' },
    ];

    for (const c of cases) {
      const nextA = vi.fn();
      const nextB = vi.fn();
      middleware(createMockReq(c), createMockRes(), nextA);
      middleware(createMockReq(c), createMockRes(), nextB);
      expect(nextA).toHaveBeenCalledTimes(1);
      expect(nextB).toHaveBeenCalledTimes(1);
    }
  });
});
