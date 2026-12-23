import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mockPrisma, mockFetchCourses } = vi.hoisted(() => ({
  mockEnv: { escrowPaymentDeadlineHours: 48 },
  mockPrisma: { referencePrice: { findMany: vi.fn() } },
  mockFetchCourses: vi.fn()
}));

vi.mock('../../config/env', () => ({ env: mockEnv }));
vi.mock('../../config/prisma', () => ({ prisma: mockPrisma }));
vi.mock('../advisorRetriever.service', () => ({ fetchPublicCourseData: mockFetchCourses }));

import type { AdvisorSlots } from '../../types/advisor.types';
import type { CourseCandidateData } from '../advisorRetriever.service';
import {
  compareCourses,
  draftClassRequest,
  formatVndBalance,
  formatVndLabel,
  getReferencePrices,
  getRefundAdvice,
  resolveReferenceGroup
} from '../advisorTools.service';

const slots = (overrides: Partial<AdvisorSlots> = {}): AdvisorSlots => ({ learning_mode: 'any', ...overrides });

function course(id: string, overrides: Partial<CourseCandidateData> = {}): CourseCandidateData {
  return {
    course_id: id,
    title: `Khóa ${id}`,
    course_type: 'online',
    level: null,
    subject: 'Toán',
    price: 500000,
    is_free: false,
    total_sessions: 10,
    max_students: 5,
    tutor_id: 't1',
    tutor_name: 'Cô Lan',
    rating: 4.5,
    has_seats: true,
    ...overrides
  };
}

describe('formatVndLabel', () => {
  it('định dạng tiền Việt, 0 là Miễn phí', () => {
    expect(formatVndLabel(1200000)).toBe('1.200.000đ');
    expect(formatVndLabel(0)).toBe('Miễn phí');
    expect(formatVndLabel(Number.NaN)).toBe('Miễn phí');
  });
});

describe('formatVndBalance (C6)', () => {
  it('số dư ví 0 hiện "0đ" chứ không phải "Miễn phí"', () => {
    expect(formatVndBalance(0)).toBe('0đ');
    expect(formatVndBalance(Number.NaN)).toBe('0đ');
    expect(formatVndBalance(300000)).toBe('300.000đ');
  });
});

describe('getReferencePrices', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('lớp 9 + 3 buổi/tuần ➜ tra đúng nhóm LỚP 9, 10, 11, 12 và đúng số buổi', async () => {
    mockPrisma.referencePrice.findMany.mockResolvedValue([
      { sessions_per_week: 3, student_tutor_price: '700 - 800', teacher_tutor_price: '1300 - 1500' }
    ]);

    const result = await getReferencePrices(slots({ grade_level: 'grade_9', sessions_per_week: 3 }));

    expect(mockPrisma.referencePrice.findMany).toHaveBeenCalledWith({
      where: { grade_group: 'LỚP 9, 10, 11, 12', sessions_per_week: 3 },
      orderBy: { sessions_per_week: 'asc' }
    });
    expect(result.grade_group).toBe('LỚP 9, 10, 11, 12');
    expect(result.missing).toEqual([]);
    expect(result.rows).toEqual([
      {
        sessions_per_week: 3,
        student_tutor: { min: 700000, max: 800000 },
        student_tutor_label: '700.000đ – 800.000đ/tháng',
        teacher_tutor: { min: 1300000, max: 1500000 },
        teacher_tutor_label: '1.300.000đ – 1.500.000đ/tháng'
      }
    ]);
  });

  it('chưa biết số buổi ➜ trả mọi dòng của nhóm lớp; giá sai định dạng ➜ null, không NaN', async () => {
    mockPrisma.referencePrice.findMany.mockResolvedValue([
      { sessions_per_week: 2, student_tutor_price: 'abc', teacher_tutor_price: '900' }
    ]);

    const result = await getReferencePrices(slots({ grade_level: 'grade_2' }));

    expect(mockPrisma.referencePrice.findMany.mock.calls[0][0].where).toEqual({ grade_group: 'LỚP 1, 2, 3, 4' });
    expect(result.rows[0].student_tutor).toBeNull();
    expect(result.rows[0].student_tutor_label).toBeNull();
    expect(result.rows[0].teacher_tutor_label).toBe('900.000đ/tháng');
  });

  it('thiếu khối lớp ➜ không đoán, không truy vấn DB, báo thiếu grade_level', async () => {
    const result = await getReferencePrices(slots({ subject: 'Toán' }));

    expect(result).toEqual({ grade_group: null, rows: [], missing: ['grade_level'] });
    expect(mockPrisma.referencePrice.findMany).not.toHaveBeenCalled();
  });

  it('ngoại ngữ / luyện thi đại học ➜ nhóm LTDH - NGOẠI NGỮ, kể cả khi chưa biết khối lớp', () => {
    expect(resolveReferenceGroup(slots({ subject: 'Tiếng Anh', grade_level: 'grade_9' }))).toBe('LTDH - NGOẠI NGỮ');
    expect(resolveReferenceGroup(slots({ goal: 'luyện thi IELTS' }))).toBe('LTDH - NGOẠI NGỮ');
    expect(resolveReferenceGroup(slots({ subject: 'Toán', grade_level: 'grade_6' }))).toBe('LỚP 5, 6, 7, 8');
  });
});

describe('draftClassRequest', () => {
  it('đủ thông tin ➜ nháp đầy đủ, không thiếu gì, không chứa thông tin liên hệ', () => {
    const result = draftClassRequest(
      slots({
        grade_level: 'grade_9',
        subject: 'Toán',
        sessions_per_week: 3,
        district: 'Thủ Đức',
        province: 'Hồ Chí Minh',
        max_price: 800000,
        level: 'học yếu'
      })
    );

    expect(result.missing_fields).toEqual([]);
    expect(result.draft).toEqual({
      grade_level: 'grade_9',
      subject_name: 'Toán',
      sessions_per_week: 3,
      district: 'Thủ Đức',
      province: 'Hồ Chí Minh',
      desired_price: 800000,
      academic_level: 'học yếu'
    });
    expect(result.form_only_fields).toEqual(['student_name', 'phone', 'address_detail']);
    expect(result.form_url).toBe('/tim-gia-su');
    expect(Object.keys(result.draft)).not.toContain('phone');
  });

  it('thiếu địa chỉ và khối lớp ➜ missing_fields đúng, không bịa giá trị', () => {
    const result = draftClassRequest(slots({ subject: 'Toán', sessions_per_week: 2 }));

    expect(result.missing_fields).toEqual(['grade_level', 'district_or_province']);
    expect(result.draft).toEqual({ subject_name: 'Toán', sessions_per_week: 2 });
  });

  it('chỉ cần quận hoặc tỉnh là đủ phần địa chỉ; không có gì ➜ thiếu cả 4', () => {
    expect(draftClassRequest(slots({ province: 'Hà Nội' })).missing_fields).toEqual([
      'grade_level',
      'subject',
      'sessions_per_week'
    ]);
    expect(draftClassRequest(slots()).missing_fields).toEqual([
      'grade_level',
      'subject',
      'sessions_per_week',
      'district_or_province'
    ]);
  });
});

describe('compareCourses', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('id có trong lastCardIds ➜ so sánh bằng dữ liệu DB, giữ thứ tự và chỉ ra rẻ nhất / rating cao nhất', async () => {
    mockFetchCourses.mockResolvedValue([
      course('b', { price: 300000, rating: 4.0 }),
      course('a', { price: 500000, rating: 4.9 })
    ]);

    const result = await compareCourses(['a', 'b'], ['a', 'b', 'c']);

    expect(mockFetchCourses).toHaveBeenCalledWith(['a', 'b']);
    expect(result.status).toBe('ok');
    expect(result.courses.map((c) => c.course_id)).toEqual(['a', 'b']);
    expect(result.cheapest_course_id).toBe('b');
    expect(result.highest_rated_course_id).toBe('a');
  });

  it('id không nằm trong lastCardIds ➜ bị từ chối, không đụng DB', async () => {
    const result = await compareCourses(['a', 'id-la'], ['a', 'b']);

    expect(result.status).toBe('rejected');
    expect(result.reason).toBe('ids_not_in_previous_cards');
    expect(result.rejected_ids).toEqual(['id-la']);
    expect(mockFetchCourses).not.toHaveBeenCalled();
  });

  it('còn đủ 2 id hợp lệ thì vẫn so sánh, id lạ chỉ bị báo là bị loại; tối đa 3 khóa', async () => {
    mockFetchCourses.mockImplementation(async (ids: readonly string[]) => ids.map((id) => course(id)));

    const result = await compareCourses(['a', 'b', 'c', 'd', 'x'], ['a', 'b', 'c', 'd']);

    expect(mockFetchCourses).toHaveBeenCalledWith(['a', 'b', 'c']);
    expect(result.status).toBe('ok');
    expect(result.rejected_ids).toEqual(['x']);
    expect(result.courses).toHaveLength(3);
  });

  it('chỉ có 1 khóa, hoặc khóa đã không còn công khai ➜ không đủ để so sánh', async () => {
    expect((await compareCourses(['a'], ['a'])).reason).toBe('not_enough_courses');

    mockFetchCourses.mockResolvedValue([course('a')]);
    const hidden = await compareCourses(['a', 'b'], ['a', 'b']);
    expect(hidden.status).toBe('rejected');
    expect(hidden.reason).toBe('not_enough_courses');
  });

  it('bằng giá / bằng điểm ➜ không khen khóa nào là rẻ nhất hay đánh giá cao nhất', async () => {
    mockFetchCourses.mockResolvedValue([course('a'), course('b')]);

    const result = await compareCourses(['a', 'b'], ['a', 'b']);

    expect(result.cheapest_course_id).toBeNull();
    expect(result.highest_rated_course_id).toBeNull();
  });
});

describe('getRefundAdvice', () => {
  it('Offline ➜ quy tắc 7 ngày, mức phạt đúng 20% / 20% và hoàn 85% khi hết bảo hộ', () => {
    const advice = getRefundAdvice('offline');

    expect(advice.refundable).toBe(true);
    expect(advice.applies_to).toBe('offline');
    expect(advice.message).toContain('7 ngày');
    expect(advice.message).toContain('phạt 20% học phí');
    expect(advice.message).toContain('phạt 20% phí nhận lớp');
    expect(advice.message).toContain('hoàn 85% học phí tháng đầu');
    expect(advice.message).toContain('15% từ học viên');
    expect(advice.message).toContain('hoàn 80%');
  });

  it('Online / Video ➜ không hứa hoàn tiền', () => {
    for (const type of ['online', 'video'] as const) {
      const advice = getRefundAdvice(type);
      expect(advice.refundable).toBe(false);
      expect(advice.message).toContain('chưa có chức năng hoàn tiền');
      expect(advice.message).not.toContain('7 ngày');
    }
  });

  it('chưa rõ loại ➜ nêu cả hai quy tắc, không hứa chung chung', () => {
    const advice = getRefundAdvice();
    expect(advice.refundable).toBe(false);
    expect(advice.applies_to).toBe('unknown');
    expect(advice.message).toContain('7 ngày');
    expect(advice.message).toContain('Khóa Online và Video');
  });
});
