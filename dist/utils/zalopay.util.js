"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.formatVietnamDateYYMMDD = formatVietnamDateYYMMDD;
exports.generateAppTransId = generateAppTransId;
exports.computeHmacSha256 = computeHmacSha256;
exports.buildCreateOrderMac = buildCreateOrderMac;
exports.buildQueryOrderMac = buildQueryOrderMac;
exports.verifyCallbackMac = verifyCallbackMac;
const node_crypto_1 = __importDefault(require("node:crypto"));
const VIETNAM_OFFSET_MS = 7 * 60 * 60 * 1000;
/**
 * Định dạng ngày YYMMDD theo múi giờ Việt Nam (UTC+7) — bắt buộc với tiền tố `app_trans_id` của ZaloPay.
 */
function formatVietnamDateYYMMDD(date = new Date()) {
    const vnTime = new Date(date.getTime() + VIETNAM_OFFSET_MS);
    const yy = String(vnTime.getUTCFullYear()).slice(-2);
    const mm = String(vnTime.getUTCMonth() + 1).padStart(2, '0');
    const dd = String(vnTime.getUTCDate()).padStart(2, '0');
    return `${yy}${mm}${dd}`;
}
/**
 * Sinh mã giao dịch `app_trans_id` chuẩn ZaloPay: `yymmdd_<unique>` (tối đa <= 40 ký tự).
 */
function generateAppTransId(date = new Date()) {
    const prefix = formatVietnamDateYYMMDD(date);
    const timePart = String(date.getTime()).slice(-8);
    const randomPart = node_crypto_1.default.randomInt(100000, 999999);
    return `${prefix}_${timePart}${randomPart}`;
}
/**
 * Tính HMAC-SHA256 dạng chuỗi hex chữ thường.
 */
function computeHmacSha256(data, key) {
    return node_crypto_1.default.createHmac('sha256', key).update(data, 'utf8').digest('hex');
}
/**
 * Tạo chữ ký MAC cho API `/v2/create`:
 * `app_id|app_trans_id|app_user|amount|app_time|embed_data|item` ký bằng `KEY1`.
 */
function buildCreateOrderMac(params, key1) {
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
function buildQueryOrderMac(appId, appTransId, key1) {
    const hmacInput = `${appId}|${appTransId}|${key1}`;
    return computeHmacSha256(hmacInput, key1);
}
/**
 * Xác thực chữ ký MAC của Webhook Callback gửi từ ZaloPay:
 * `HMAC-SHA256(data, KEY2)` so sánh bằng `crypto.timingSafeEqual`.
 */
function verifyCallbackMac(rawData, receivedMac, key2) {
    if (!rawData || !receivedMac || !key2) {
        return false;
    }
    const expectedMac = computeHmacSha256(rawData, key2);
    const expectedBuf = Buffer.from(expectedMac, 'utf8');
    const receivedBuf = Buffer.from(receivedMac.trim().toLowerCase(), 'utf8');
    if (expectedBuf.length !== receivedBuf.length) {
        return false;
    }
    return node_crypto_1.default.timingSafeEqual(expectedBuf, receivedBuf);
}
