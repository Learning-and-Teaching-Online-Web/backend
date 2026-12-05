import { APIRequestContext, expect } from '@playwright/test';

export const BASE_URL = process.env.BASE_URL || 'http://localhost:5000/api';
export const API_SLOW_MO = Number(process.env.API_SLOW_MO ?? 400);

/**
 * Tạm dừng nhẹ giữa các bước API test để dễ quan sát log trên terminal.
 */
export async function apiPause(label?: string, ms: number = API_SLOW_MO): Promise<void> {
  if (label) {
    console.log(`[API-STEP] ${label}`);
  }
  if (ms > 0) {
    await new Promise((resolve) => setTimeout(resolve, ms));
  }
}

/**
 * Lấy JWT access token từ env sẵn có hoặc tự động gọi POST /auth/login.
 */
export async function resolveAuthToken(
  req: APIRequestContext,
  options: {
    tokenEnv?: string;
    emailEnv?: string;
    passwordEnv?: string;
    roleLabel: string;
  }
): Promise<string> {
  const existingToken = options.tokenEnv?.trim();
  if (existingToken) {
    return existingToken;
  }

  const email = options.emailEnv?.trim();
  const password = options.passwordEnv?.trim();
  if (!email || !password) {
    return '';
  }

  const res = await req.post(`${BASE_URL}/auth/signin`, {
    data: { email, password },
  });

  if (!res.ok()) {
    console.warn(`[AUTH] Không thể đăng nhập ${options.roleLabel} (${email}): HTTP ${res.status()}`);
    return '';
  }

  const body = await res.json();
  const token = body?.data?.access_token || body?.access_token || '';
  expect(token, `Token của ${options.roleLabel} phải tồn tại sau khi login`).toBeTruthy();
  return token;
}
