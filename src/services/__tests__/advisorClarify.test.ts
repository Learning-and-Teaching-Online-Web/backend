import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env', () => ({ env: { escrowPaymentDeadlineHours: 48 } }));
vi.mock('../../config/prisma', () => ({ prisma: {} }));
vi.mock('../advisorRetriever.service', () => ({ fetchPublicCourseData: vi.fn() }));

import type { AdvisorSlots } from '../../types/advisor.types';
import { buildPriceBands, pickClarification, subjectQuickReplies } from '../advisorClarify';

const slots = (overrides: Partial<AdvisorSlots> = {}): AdvisorSlots => ({ learning_mode: 'any', ...overrides });
const facets = [
  { subject: 'Toán', course_count: 10 },
  { subject: 'Tiếng Anh', course_count: 6 },
  { subject: 'Lý', course_count: 4 },
  { subject: 'Hóa', course_count: 3 },
  { subject: 'Sinh', course_count: 1 }
];

describe('pickClarification — chọn đúng 1 câu hỏi', () => {
  it('chưa biết gì ➜ hỏi môn học trước, nút trả lời lấy từ môn thật đang có khóa (tối đa 4)', () => {
    const result = pickClarification({ intent: 'search_course', slots: slots(), missingSlots: [], facets });

    expect(result?.slot).toBe('subject');
    expect(result?.question).toBe('Bạn muốn học môn nào?');
    expect(result?.quick_replies.map((reply) => reply.label)).toEqual(['Toán', 'Tiếng Anh', 'Lý', 'Hóa']);
    expect(result?.quick_replies[0].message).toBe('Mình muốn học Toán');
  });

  it('học Offline ➜ hỏi khối lớp trước (bảng giá và yêu cầu mở lớp phụ thuộc khối lớp)', () => {
    const result = pickClarification({
      intent: 'search_course',
      slots: slots({ learning_mode: 'offline' }),
      missingSlots: ['subject', 'grade_level'],
      facets
    });

    expect(result?.slot).toBe('grade_level');
    expect(result?.question).toBe('Học viên đang học lớp mấy?');
  });

  it('offline_guide cũng ưu tiên khối lớp rồi mới tới môn, số buổi, địa điểm', () => {
    const base = { intent: 'offline_guide' as const, missingSlots: [] };
    expect(pickClarification({ ...base, slots: slots() })?.slot).toBe('grade_level');
    expect(pickClarification({ ...base, slots: slots({ grade_level: 'grade_9' }) })?.slot).toBe('subject');
    expect(pickClarification({ ...base, slots: slots({ grade_level: 'grade_9', subject: 'Toán' }) })?.slot).toBe(
      'sessions_per_week'
    );
    expect(
      pickClarification({ ...base, slots: slots({ grade_level: 'grade_9', subject: 'Toán', sessions_per_week: 3 }) })?.slot
    ).toBe('province');
  });

  it('ưu tiên thông tin mà bước hiểu câu hỏi báo thiếu, bỏ qua thông tin đã biết', () => {
    const result = pickClarification({
      intent: 'search_course',
      slots: slots({ subject: 'Toán' }),
      missingSlots: ['goal'],
      facets
    });

    expect(result?.slot).toBe('goal');
    expect(result?.quick_replies.length).toBeGreaterThan(0);
  });

  it('mọi thông tin chính đã đủ ➜ không hỏi thêm', () => {
    const result = pickClarification({
      intent: 'search_course',
      slots: slots({ subject: 'Toán', grade_level: 'grade_9', goal: 'thi vào 10', max_price: 500000, learning_mode: 'online' }),
      missingSlots: []
    });

    expect(result).toBeNull();
  });

  it('luôn đúng 1 dấu hỏi chấm trong câu hỏi, với mọi loại thông tin', () => {
    const cases: AdvisorSlots[] = [
      slots(),
      slots({ subject: 'Toán' }),
      slots({ subject: 'Toán', grade_level: 'grade_9' }),
      slots({ subject: 'Toán', grade_level: 'grade_9', goal: 'x' }),
      slots({ subject: 'Toán', grade_level: 'grade_9', goal: 'x', max_price: 1 }),
      slots({ learning_mode: 'offline', grade_level: 'grade_9', subject: 'Toán' })
    ];
    for (const item of cases) {
      const result = pickClarification({ intent: 'search_course', slots: item, missingSlots: [] });
      expect(result?.question.match(/\?/g)).toHaveLength(1);
    }
  });

  it('hỏi ngân sách ➜ nút trả lời là các khoảng giá thật; thiếu dữ liệu giá thì không có nút', () => {
    const base = {
      intent: 'search_course' as const,
      slots: slots({ subject: 'Toán', grade_level: 'grade_9', goal: 'ôn thi' }),
      missingSlots: []
    };
    const bands = buildPriceBands({ min: 300000, max: 2000000 });

    expect(pickClarification({ ...base, priceBands: bands })?.quick_replies).toHaveLength(3);
    expect(pickClarification(base)?.quick_replies).toEqual([]);
    expect(pickClarification(base)?.slot).toBe('max_price');
  });

  it('hỏi hình thức học và số buổi có nút cố định, hỏi địa điểm thì không có nút', () => {
    const mode = pickClarification({
      intent: 'search_course',
      slots: slots({ subject: 'Toán', grade_level: 'grade_9', goal: 'x', max_price: 1 }),
      missingSlots: []
    });
    expect(mode?.slot).toBe('learning_mode');
    expect(mode?.quick_replies).toHaveLength(3);

    const place = pickClarification({
      intent: 'offline_guide',
      slots: slots({ grade_level: 'grade_9', subject: 'Toán', sessions_per_week: 3 }),
      missingSlots: []
    });
    expect(place?.slot).toBe('province');
    expect(place?.quick_replies).toEqual([]);
  });
});

describe('buildPriceBands', () => {
  it('chia khoảng giá thật thành 3 mức làm tròn', () => {
    const bands = buildPriceBands({ min: 300000, max: 2000000 });

    expect(bands.map((band) => band.label)).toEqual(['Dưới 900.000đ', '900.000đ – 1.400.000đ', 'Trên 1.400.000đ']);
    expect(bands[0].message).toContain('900.000đ');
  });

  it('không có dữ liệu hoặc khoảng giá quá hẹp ➜ không gợi ý', () => {
    expect(buildPriceBands(null)).toEqual([]);
    expect(buildPriceBands({ min: 500000, max: 500000 })).toEqual([]);
  });
});

describe('subjectQuickReplies', () => {
  it('tối đa 4 nút, lấy đúng tên môn', () => {
    expect(subjectQuickReplies(facets)).toHaveLength(4);
    expect(subjectQuickReplies([])).toEqual([]);
  });
});
