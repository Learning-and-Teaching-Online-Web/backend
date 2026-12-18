import crypto from 'node:crypto';

const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;

export interface CreateOrderMacParams {
  app_id: number;
  app_trans_id: string;
  app_user: string;
  amount: number;
  app_time: number;
  embed_data: string;
  item: string;
}

/**
 * Định dạng ngày YYMMDD theo múi giờ Việt Nam (UTC+7) — bắt buộc với tiền tố `app_trans_id` của ZaloPay.
 */
export function formatVietnamDateYYMMDD(date: Date = new Date()): string {
  const vnTime = new Date(date.getTime() + VIETNAM_OFFSET_MS);
  const yy = String(vnTime.getUTCFullYear()).slice(-2);
  const mm = String(vnTime.getUTCMonth() + 1).padStart(2, '0');
  const dd = String(vnTime.getUTCDate()).padStart(2, '0');
  return `${yy}${mm}${dd}`;
}

/**
 * Sinh mã giao dịch `app_trans_id` chuẩn ZaloPay: `yymmdd_<unique>` (tối đa <= 40 ký tự).
 */
export function generateAppTransId(date: Date = new Date()): string {
  const prefix = formatVietnamDateYYMMDD(date);
  const timePart = String(date.getTime()).slice(-8);
  const randomPart = crypto.randomInt(100000, 999999);
  return `${prefix}_${timePart}${randomPart}`;
}

/**
 * Tính HMAC-SHA256 dạng chuỗi hex chữ thường.
 */
export function computeHmacSha256(data: string, key: string): string {
  return crypto.createHmac('sha256', key).update(data, 'utf8').digest('hex');
}

/**
 * Tạo chữ ký MAC cho API `/v2/create`:
 * `app_id|app_trans_id|app_user|amount|app_time|embed_data|item` ký bằng `KEY1`.
 */
export function buildCreateOrderMac(params: CreateOrderMacParams, key1: string): string {
  const hmacInput = [
    params.app_id,
    params.app_trans_id,
    params.app_user,
    params.amount,
    params.app_time,
    params.embed_data,
    params.item,
  ].join('|');

  return computeHmacSha256(hmacInput, key1);
}

/**
 * Tạo chữ ký MAC cho API `/v2/query`:
 * `app_id|app_trans_id|key1` ký bằng `KEY1`.
 */
export function buildQueryOrderMac(appId: number, appTransId: string, key1: string): string {
  const hmacInput = `${appId}|${appTransId}|${key1}`;
  return computeHmacSha256(hmacInput, key1);
}

/**
 * Xác thực chữ ký MAC của Webhook Callback gửi từ ZaloPay:
 * `HMAC-SHA256(data, KEY2)` so sánh bằng `crypto.timingSafeEqual`.
 */
export function verifyCallbackMac(rawData: string, receivedMac: string, key2: string): boolean {
  if (!rawData || !receivedMac || !key2) {
    return false;
  }

  const expectedMac = computeHmacSha256(rawData, key2);
  const expectedBuf = Buffer.from(expectedMac, 'utf8');
  const receivedBuf = Buffer.from(receivedMac.trim().toLowerCase(), 'utf8');

  if (expectedBuf.length !== receivedBuf.length) {
    return false;
  }

  return crypto.timingSafeEqual(expectedBuf, receivedBuf);
}
