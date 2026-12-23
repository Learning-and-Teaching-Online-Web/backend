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
  /** Khóa đếm tùy chọn (vd theo email đăng nhập). Trả về null ➜ bỏ qua giới hạn này. Mặc định: người dùng / IP. */
  keyBy?: (req: Request) => string | null;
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

    const subjectKey = options.keyBy ? options.keyBy(req) : getRateLimitKey(req);
    if (subjectKey === null) {
      next();
      return;
    }
    const key = `${options.scope}|${subjectKey}`;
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

const LOGIN_WINDOW_MS = 15 * 60 * 1000;
const TOO_MANY_LOGIN_MESSAGE = 'Bạn đã thử đăng nhập quá nhiều lần. Vui lòng thử lại sau 15 phút.';

function ipKey(req: Request): string {
  return `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

/** Đăng nhập: tối đa 30 lần / 15 phút cho mỗi IP (chống dò mật khẩu hàng loạt). */
export const loginIpRateLimit = createRateLimiter({
  scope: 'login-ip',
  windowMs: LOGIN_WINDOW_MS,
  max: 30,
  message: TOO_MANY_LOGIN_MESSAGE,
  keyBy: ipKey
});

/** Đăng nhập: tối đa 10 lần / 15 phút cho mỗi email (chống dò mật khẩu một tài khoản từ nhiều IP). */
export const loginEmailRateLimit = createRateLimiter({
  scope: 'login-email',
  windowMs: LOGIN_WINDOW_MS,
  max: 10,
  message: TOO_MANY_LOGIN_MESSAGE,
  keyBy: (req) => {
    const email = (req.body as { email?: unknown } | undefined)?.email;
    return typeof email === 'string' && email.trim() ? `email:${email.trim().toLowerCase()}` : null;
  }
});

/** Các API gửi email (quên mật khẩu, gửi lại xác minh): tối đa 5 lần / 15 phút cho mỗi IP. */
export const emailSendRateLimit = createRateLimiter({
  scope: 'email-send',
  windowMs: LOGIN_WINDOW_MS,
  max: 5,
  message: 'Bạn đã yêu cầu gửi email quá nhiều lần. Vui lòng thử lại sau 15 phút.',
  keyBy: ipKey
});
