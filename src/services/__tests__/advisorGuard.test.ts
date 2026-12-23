import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env', () => ({ env: { escrowPaymentDeadlineHours: 48 } }));

import {
  GUARD_FALLBACK_THRESHOLD,
  collectAmounts,
  extractMoneyMentions,
  groundingGuard,
  type AllowedFacts
} from '../advisorGuard';

const COURSE_ID = '11111111-1111-4111-8111-111111111111';
const OTHER_ID = '99999999-9999-4999-8999-999999999999';

const allowed: AllowedFacts = {
  ids: [COURSE_ID],
  urls: [`/courses/${COURSE_ID}`],
  amounts: [500000, 1300000]
};

describe('extractMoneyMentions — nhận diện số tiền', () => {
  it('đọc đúng các cách viết tiền Việt', () => {
    const values = (text: string): number[] => extractMoneyMentions(text).map((mention) => mention.value);

    expect(values('Học phí 500.000đ mỗi khóa')).toEqual([500000]);
    expect(values('khoảng 500k')).toEqual([500000]);
    expect(values('tầm 1,5 triệu')).toEqual([1500000]);
    expect(values('2 triệu đồng')).toEqual([2000000]);
    expect(values('300 nghìn')).toEqual([300000]);
    expect(values('1.200.000 VNĐ')).toEqual([1200000]);
    expect(values('từ 700.000đ đến 800.000đ')).toEqual([700000, 800000]);
  });

  it('không nhầm số thường với số tiền', () => {
    expect(extractMoneyMentions('Học 1 kèm 1, 10 buổi, lớp 9, 3 buổi/tuần, 10 trường đại học, 5 đến 6 giờ')).toEqual([]);
  });

  it('collectAmounts gom giá trị VND từ nhiều văn bản', () => {
    expect(collectAmounts(['thiếu 200.000đ', 'ví 300k'])).toEqual([200000, 300000]);
  });
});

describe('groundingGuard — chặn bịa', () => {
  it('câu trả lời sạch ➜ giữ nguyên, 0 vi phạm', () => {
    const reply = `Khóa này học phí 500.000đ, bạn xem chi tiết tại /courses/${COURSE_ID} nhé.`;
    const result = groundingGuard(reply, allowed);

    expect(result.reply).toBe(reply);
    expect(result.violations).toBe(0);
    expect(result.shouldFallback).toBe(false);
  });

  it('xóa ID không có trong dữ liệu, giữ ID có trong dữ liệu', () => {
    const result = groundingGuard(`Mã khóa ${OTHER_ID} và khóa ${COURSE_ID} đều phù hợp với bạn.`, allowed);

    expect(result.reply).not.toContain(OTHER_ID);
    expect(result.reply).toContain(COURSE_ID);
    expect(result.violations).toBe(1);
  });

  it('xóa URL ngoài và đường dẫn lạ, giữ đường dẫn của thẻ và trang cố định', () => {
    const result = groundingGuard(
      `Xem tại https://evil.example.com/pay hoặc /admin/secret, còn khóa này ở /courses/${COURSE_ID}, đăng nhập ở /auth nhé.`,
      allowed
    );

    expect(result.reply).not.toContain('evil.example.com');
    expect(result.reply).not.toContain('/admin/secret');
    expect(result.reply).toContain(`/courses/${COURSE_ID}`);
    expect(result.reply).toContain('/auth');
    expect(result.violations).toBe(2);
  });

  it('không cắt nhầm "/tháng", "/tuần", "/khóa" sau số tiền hay chữ', () => {
    const reply = 'Gia sư sinh viên 1.300.000đ/tháng, học 3 buổi/tuần, thanh toán/đăng ký ngay trên hệ thống.';
    const result = groundingGuard(reply, allowed);

    expect(result.reply).toBe(reply);
    expect(result.violations).toBe(0);
  });

  it('số tiền không có trong dữ liệu ➜ thay bằng lời nhắc xem giá trên thẻ', () => {
    const result = groundingGuard('Khóa này chỉ 900.000đ thôi, còn khóa kia 500k.', allowed);

    expect(result.reply).not.toContain('900.000');
    expect(result.reply).toContain('(xem giá trên thẻ khóa học)');
    expect(result.reply).toContain('500k');
    expect(result.violations).toBe(1);
    expect(result.removed).toEqual(['900.000đ']);
  });

  it('cùng một số tiền viết khác kiểu (500.000đ, 500k, 0,5 triệu) đều được chấp nhận', () => {
    for (const text of ['500.000đ', '500k', '0,5 triệu', '500 nghìn']) {
      expect(groundingGuard(`Học phí là ${text} cho cả khóa.`, allowed).violations).toBe(0);
    }
  });

  it('tỉ lệ % có trong chính sách thì giữ, số liệu % bịa thì bỏ cả câu', () => {
    const kept = groundingGuard('Học viên lỗi thì bị phạt 20% học phí, hết 7 ngày được hoàn 85% (nền tảng giữ 15%), gia sư nhận phí nhận lớp 35%.', allowed);
    expect(kept.violations).toBe(0);

    const dropped = groundingGuard('Khóa này rất tốt. Tỉ lệ đậu của học viên lên tới 95%. Bạn nên tham khảo thêm nhé.', allowed);
    expect(dropped.reply).not.toContain('95%');
    expect(dropped.reply).toContain('Khóa này rất tốt.');
    expect(dropped.violations).toBe(1);
  });

  it('câu hứa mã giảm giá / khuyến mãi / quà tặng bị bỏ', () => {
    const result = groundingGuard(
      'Khóa này khá phù hợp với bạn. Mình tặng bạn mã giảm giá 100% nhé. Hiện đang có khuyến mãi lớn. Bạn xem thẻ bên dưới.',
      allowed
    );

    expect(result.reply).not.toMatch(/giảm giá|khuyến mãi|mã giảm/i);
    expect(result.reply).toContain('Khóa này khá phù hợp với bạn.');
    expect(result.violations).toBe(2);
  });

  it('C8: câu trả lời dạng danh sách ➜ giữ nguyên xuống dòng', () => {
    const reply = 'Mình gợi ý các khóa sau:\n1. Toán 9 – 500.000đ.\n2. Lý 9 – 1.300.000đ.\n\nBạn xem thẻ bên dưới nhé.';
    const result = groundingGuard(reply, allowed);

    expect(result.reply).toBe(reply);
    expect(result.violations).toBe(0);
  });

  it('C8: bỏ câu bịa trong danh sách nhưng vẫn giữ xuống dòng các dòng còn lại', () => {
    const reply = 'Các khóa phù hợp:\n- Toán 9 – 500.000đ. Tỉ lệ đậu 95%.\n- Lý 9 – 1.300.000đ.\nĐang có khuyến mãi lớn.\nBạn xem thẻ bên dưới nhé.';
    const result = groundingGuard(reply, allowed);

    expect(result.reply).toBe('Các khóa phù hợp:\n- Toán 9 – 500.000đ.\n- Lý 9 – 1.300.000đ.\nBạn xem thẻ bên dưới nhé.');
    expect(result.violations).toBe(2);
  });

  it('"khóa miễn phí" là thông tin thật, không bị coi là khuyến mãi', () => {
    const result = groundingGuard('Khóa Python hiện là khóa miễn phí, bạn đăng ký ở trang khóa học.', allowed);
    expect(result.violations).toBe(0);
  });

  it(`vi phạm từ ${GUARD_FALLBACK_THRESHOLD} lần trở lên ➜ shouldFallback`, () => {
    const result = groundingGuard(
      `Khóa ${OTHER_ID} giá 100.000đ và 200.000đ, xem tại https://evil.example.com để biết thêm nhé các bạn.`,
      allowed
    );

    expect(result.violations).toBeGreaterThanOrEqual(GUARD_FALLBACK_THRESHOLD);
    expect(result.shouldFallback).toBe(true);
  });

  it('sau khi lọc chỉ còn câu quá ngắn ➜ shouldFallback', () => {
    const result = groundingGuard('Tặng bạn mã giảm giá 100% nhé.', allowed);

    expect(result.reply).toBe('');
    expect(result.shouldFallback).toBe(true);
  });

  it('bịa khẳng định có gia sư tên Minh khi tutorNames không có ai tên Minh ➜ shouldFallback = true', () => {
    const result = groundingGuard('Có 3 gia sư có tên là Minh trong hệ thống.', {
      ...allowed,
      requestedTutorName: 'Minh',
      tutorNames: ['Giảng viên PTIT N22DCCN080', 'Le Bắp']
    });

    expect(result.shouldFallback).toBe(true);
    expect(result.violations).toBeGreaterThanOrEqual(1);
  });
});
