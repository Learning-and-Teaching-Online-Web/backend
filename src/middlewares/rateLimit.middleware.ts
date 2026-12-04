import { NextFunction, Request, RequestHandler, Response } from 'express';

/**
 * Giới hạn số yêu cầu trong bộ nhớ (cửa sổ cố định) [BE-ADV-08].
 * Khóa theo người dùng đã đăng nhập, khách thì theo IP. Một tiến trình duy nhất là đủ cho đồ án;
 * nếu chạy nhiều tiến trình cần chuyển sang Redis.
 */

export interface RateLimitOptions {
  /** Tên nhóm giới hạn, để các nhóm không dùng chung bộ đếm. */
  scope: string;
  windowMs: number;
  max: number;
  message: string;
}

interface Bucket {
  count: number;
  resetAt: number;
}

const buckets = new Map<string, Bucket>();
const MAX_BUCKETS = 10000;

/** Chỉ dùng cho test. */
export function resetRateLimits(): void {
  buckets.clear();
}

interface RequestWithUser extends Request {
  user?: { user_id?: string; id?: string };
}

export function getRateLimitKey(req: Request): string {
  const user = (req as RequestWithUser).user;
  const userId = user?.user_id || user?.id;
  if (userId) return `u:${userId}`;
  return `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

function sweepExpired(now: number): void {
  for (const [key, bucket] of buckets) {
    if (bucket.resetAt <= now) buckets.delete(key);
  }
}

export function createRateLimiter(options: RateLimitOptions): RequestHandler {
  return (req: Request, res: Response, next: NextFunction): void => {
    const now = Date.now();
    if (buckets.size >= MAX_BUCKETS) sweepExpired(now);

    const key = `${options.scope}|${getRateLimitKey(req)}`;
    let bucket = buckets.get(key);
    if (!bucket || bucket.resetAt <= now) {
      bucket = { count: 0, resetAt: now + options.windowMs };
      buckets.set(key, bucket);
    }

    if (bucket.count >= options.max) {
      const retryAfter = Math.max(1, Math.ceil((bucket.resetAt - now) / 1000));
      res.setHeader('Retry-After', String(retryAfter));
      res.status(429).json({
        success: false,
        error: options.message,
        retry_after_seconds: retryAfter
      });
      return;
    }

    bucket.count += 1;
    next();
  };
}

/** Chatbox tư vấn: 10 yêu cầu/phút. */
export const advisorRateLimit = createRateLimiter({
  scope: 'advisor-minute',
  windowMs: 60 * 1000,
  max: 10,
  message: 'Bạn gửi quá nhanh, vui lòng đợi một chút rồi thử lại.'
});

/** Mỗi câu hỏi dùng tối đa 1 lần gọi embedding ➜ giới hạn số câu/ngày để bảo vệ quota Gemini. */
export const advisorDailyLimit = createRateLimiter({
  scope: 'advisor-day',
  windowMs: 24 * 60 * 60 * 1000,
  max: 200,
  message: 'Bạn đã dùng hết lượt hỏi trợ lý hôm nay, vui lòng quay lại vào ngày mai.'
});
