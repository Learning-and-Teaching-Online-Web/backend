import crypto from 'crypto';
import { NextFunction, Request, RequestHandler, Response } from 'express';
import { jwtUtil } from '../utils/jwt.util';

const WRITE_METHODS = new Set(['POST', 'PUT', 'PATCH', 'DELETE']);
const DEFAULT_COOLDOWN_MS = 3000;
const FAVORITES_COOLDOWN_MS = 500;
const IDEMPOTENCY_KEY_TTL_MS = 30_000;
const MAX_IN_FLIGHT_MS = 60_000;
const MAX_ENTRIES = 10_000;

interface GuardEntry {
  inFlight: boolean;
  startedAt: number;
  expiresAt: number;
}

const entries = new Map<string, GuardEntry>();

interface RequestWithUser extends Request {
  user?: { id?: string; user_id?: string };
}

export interface DuplicateMutationGuardOptions {
  cooldownMs?: number;
  favoritesCooldownMs?: number;
  idempotencyTtlMs?: number;
}

/** Chỉ dùng cho unit test. */
export function resetDuplicateMutationGuard(): void {
  entries.clear();
}

function normalizePath(req: Request): string {
  const raw = req.originalUrl || req.url || req.path || '';
  const qIndex = raw.indexOf('?');
  const pathname = qIndex >= 0 ? raw.slice(0, qIndex) : raw;
  return pathname.replace(/\/+$/, '') || '/';
}

function isExemptRoute(method: string, pathname: string): boolean {
  if (method !== 'POST') return false;
  if (pathname === '/api/payments/zalopay/callback') return true;
  if (pathname === '/api/payments/zalopay/verify') return true;
  if (pathname === '/api/auth/refresh') return true;
  if (/^\/api\/classroom\/[^/]+\/attendance\/(heartbeat|leave)$/.test(pathname)) return true;
  if (/^\/api\/courses\/[^/]+\/lessons\/[^/]+\/watch-progress$/.test(pathname)) return true;
  return false;
}

function resolveActorKey(req: Request): string {
  const reqUser = (req as RequestWithUser).user;
  const userId = reqUser?.id || reqUser?.user_id;
  if (userId) return `u:${userId}`;

  const authHeader = req.headers.authorization;
  if (typeof authHeader === 'string' && authHeader.startsWith('Bearer ')) {
    const token = authHeader.slice(7).trim();
    if (token) {
      try {
        const decoded = jwtUtil.verifyAccessToken(token);
        if (decoded?.userId) return `u:${decoded.userId}`;
      } catch {
        // Fallback to token hash so invalid tokens still pass through to verifyAuth (401)
      }
      const tokenHash = crypto.createHash('sha256').update(token).digest('hex').slice(0, 16);
      return `tok:${tokenHash}`;
    }
  }

  return `ip:${req.ip || req.socket?.remoteAddress || 'unknown'}`;
}

function stableStringify(value: unknown): string {
  if (value === null || typeof value !== 'object') {
    return JSON.stringify(value) ?? '';
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => stableStringify(item)).join(',')}]`;
  }
  const obj = value as Record<string, unknown>;
  const keys = Object.keys(obj).sort();
  return `{${keys.map((k) => `${JSON.stringify(k)}:${stableStringify(obj[k])}`).join(',')}}`;
}

function buildBodyHash(req: Request): string {
  const contentType = String(req.headers['content-type'] || '').toLowerCase();
  if (contentType.includes('multipart/form-data')) {
    const contentLength = String(req.headers['content-length'] || '0');
    return `multipart:${contentLength}`;
  }
  const serialized = stableStringify(req.body ?? {});
  return crypto.createHash('sha256').update(serialized).digest('hex');
}

function sweepExpired(now: number): void {
  for (const [key, entry] of entries) {
    const staleInFlight = entry.inFlight && now - entry.startedAt > MAX_IN_FLIGHT_MS;
    const expired = !entry.inFlight && entry.expiresAt <= now;
    if (staleInFlight || expired) {
      entries.delete(key);
    }
  }
}

function isKeyBlocked(key: string, now: number): boolean {
  const entry = entries.get(key);
  if (!entry) return false;
  if (entry.inFlight) {
    if (now - entry.startedAt > MAX_IN_FLIGHT_MS) {
      entries.delete(key);
      return false;
    }
    return true;
  }
  if (entry.expiresAt > now) {
    return true;
  }
  entries.delete(key);
  return false;
}

/**
 * Middleware chống bấm đúp / gửi trùng toàn cục cho mọi API ghi (POST/PUT/PATCH/DELETE).
 * - Khóa đồng thời (in-flight) theo (actor + method + path + payload hash) và X-Idempotency-Key.
 * - Sau khi xử lý thành công (2xx), giữ cửa sổ chống trùng ngắn (mặc định 3 giây; favorites 500ms).
 * - Nếu request lỗi (4xx/5xx), mở khóa ngay để người dùng sửa và thử lại.
 */
export function createDuplicateMutationGuard(
  options: DuplicateMutationGuardOptions = {},
): RequestHandler {
  const defaultCooldownMs = options.cooldownMs ?? DEFAULT_COOLDOWN_MS;
  const favoritesCooldownMs = options.favoritesCooldownMs ?? FAVORITES_COOLDOWN_MS;
  const idempotencyTtlMs = options.idempotencyTtlMs ?? IDEMPOTENCY_KEY_TTL_MS;

  return (req: Request, res: Response, next: NextFunction): void => {
    const method = (req.method || '').toUpperCase();
    if (!WRITE_METHODS.has(method)) {
      next();
      return;
    }

    const pathname = normalizePath(req);
    if (isExemptRoute(method, pathname)) {
      next();
      return;
    }

    const now = Date.now();
    if (entries.size >= MAX_ENTRIES) {
      sweepExpired(now);
    }

    const actor = resolveActorKey(req);
    const rawIdemHeader = req.headers['x-idempotency-key'] ?? req.headers['idempotency-key'];
    const idempotencyHeader =
      typeof rawIdemHeader === 'string' && rawIdemHeader.trim().length > 0
        ? rawIdemHeader.trim().slice(0, 128)
        : null;

    const fingerprintKey = `fp|${actor}|${method}|${pathname}|${buildBodyHash(req)}`;
    const idempotencyKey = idempotencyHeader
      ? `idem|${actor}|${method}|${pathname}|${idempotencyHeader}`
      : null;

    if (
      (idempotencyKey && isKeyBlocked(idempotencyKey, now)) ||
      isKeyBlocked(fingerprintKey, now)
    ) {
      res.status(409).json({
        success: false,
        code: 'DUPLICATE_REQUEST',
        error: 'Yêu cầu đang được xử lý hoặc vừa được thực hiện. Vui lòng không bấm liên tục.',
      });
      return;
    }

    const lockedEntry: GuardEntry = {
      inFlight: true,
      startedAt: now,
      expiresAt: now + MAX_IN_FLIGHT_MS,
    };
    entries.set(fingerprintKey, { ...lockedEntry });
    if (idempotencyKey) {
      entries.set(idempotencyKey, { ...lockedEntry });
    }

    let finalized = false;
    const finalize = (completed: boolean) => {
      if (finalized) return;
      finalized = true;

      const finishedAt = Date.now();
      const isSuccess = completed && res.statusCode >= 200 && res.statusCode < 300;

      if (isSuccess) {
        const cooldown =
          method === 'POST' && pathname === '/api/favorites'
            ? favoritesCooldownMs
            : defaultCooldownMs;

        if (cooldown > 0) {
          entries.set(fingerprintKey, {
            inFlight: false,
            startedAt: now,
            expiresAt: finishedAt + cooldown,
          });
        } else {
          entries.delete(fingerprintKey);
        }

        if (idempotencyKey) {
          entries.set(idempotencyKey, {
            inFlight: false,
            startedAt: now,
            expiresAt: finishedAt + idempotencyTtlMs,
          });
        }
      } else {
        entries.delete(fingerprintKey);
        if (idempotencyKey) {
          entries.delete(idempotencyKey);
        }
      }
    };

    res.on('finish', () => finalize(true));
    res.on('close', () => finalize(false));

    next();
  };
}

export const preventDuplicateMutation = createDuplicateMutationGuard();
