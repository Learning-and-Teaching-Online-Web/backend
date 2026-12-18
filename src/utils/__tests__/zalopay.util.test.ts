import { describe, expect, it } from 'vitest';
import {
  buildCreateOrderMac,
  buildQueryOrderMac,
  computeHmacSha256,
  formatVietnamDateYYMMDD,
  generateAppTransId,
  verifyCallbackMac,
} from '../zalopay.util';

describe('zalopay.util', () => {
  it('formatVietnamDateYYMMDD chuyển đúng múi giờ UTC+7 khi giờ UTC đã sang chiều tối', () => {
    // 2026-12-18T18:30:00Z -> 2026-12-19T01:30:00+07:00
    const utcEvening = new Date('2026-12-18T18:30:00.000Z');
    expect(formatVietnamDateYYMMDD(utcEvening)).toBe('261219');

    // 2026-12-18T10:00:00Z -> 2026-12-18T17:00:00+07:00
    const utcMorning = new Date('2026-12-18T10:00:00.000Z');
    expect(formatVietnamDateYYMMDD(utcMorning)).toBe('261218');
  });

  it('generateAppTransId sinh mã chuẩn YYMMDD_<digits> và độ dài <= 40 ký tự', () => {
    const fixedDate = new Date('2026-12-18T05:00:00.000Z');
    const id1 = generateAppTransId(fixedDate);
    const id2 = generateAppTransId(fixedDate);

    expect(id1).toMatch(/^261218_\d{14}$/);
    expect(id1.length).toBeLessThanOrEqual(40);
    expect(id1).not.toBe(id2);
  });

  it('buildCreateOrderMac và buildQueryOrderMac tính đúng HMAC-SHA256 theo đặc tả ZaloPay v2', () => {
    const key1 = 'PcY4iZIKFCIdgZvA6ueMcMHHUbRLYjPL';
    const createParams = {
      app_id: 2553,
      app_trans_id: '261218_123456',
      app_user: 'user001',
      amount: 100000,
      app_time: 1700000000000,
      embed_data: '{"redirecturl":"http://localhost:5173/payment/zalopay-return"}',
      item: '[]',
    };

    const expectedCreateMac = computeHmacSha256(
      '2553|261218_123456|user001|100000|1700000000000|{"redirecturl":"http://localhost:5173/payment/zalopay-return"}|[]',
      key1
    );
    expect(buildCreateOrderMac(createParams, key1)).toBe(expectedCreateMac);

    const expectedQueryMac = computeHmacSha256(`2553|261218_123456|${key1}`, key1);
    expect(buildQueryOrderMac(2553, '261218_123456', key1)).toBe(expectedQueryMac);
  });

  it('verifyCallbackMac trả true với MAC hợp lệ và false khi sai key, sai dữ liệu hoặc rỗng', () => {
    const key2 = 'kLtgPl8YESDmyABkQgeZByOUJsbcpNI2';
    const rawData = JSON.stringify({
      app_id: 2553,
      app_trans_id: '261218_999999',
      amount: 250000,
      zp_trans_id: 261218000001,
    });
    const validMac = computeHmacSha256(rawData, key2);

    expect(verifyCallbackMac(rawData, validMac, key2)).toBe(true);
    expect(verifyCallbackMac(rawData, validMac.toUpperCase(), key2)).toBe(true);
    expect(verifyCallbackMac(`${rawData} `, validMac, key2)).toBe(false);
    expect(verifyCallbackMac(rawData, validMac, 'wrong-key')).toBe(false);
    expect(verifyCallbackMac(rawData, 'short-mac', key2)).toBe(false);
    expect(verifyCallbackMac('', validMac, key2)).toBe(false);
  });
});
