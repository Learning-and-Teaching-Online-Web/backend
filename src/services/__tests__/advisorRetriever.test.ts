import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mockPrisma, mockSearchRepo, mockEmbedTexts } = vi.hoisted(() => ({
  mockEnv: { geminiEmbeddingModel: 'model-1', advisorEmbedDim: 1536, escrowPaymentDeadlineHours: 48 },
  mockPrisma: {
    course: { findMany: vi.fn() },
    tutorProfile: { findMany: vi.fn() }
  },
  mockSearchRepo: { vectorSearch: vi.fn(), lexicalSearch: vi.fn() },
  mockEmbedTexts: vi.fn()
}));

vi.mock('../../config/env', () => ({ env: mockEnv }));
vi.mock('../../config/prisma', () => ({ prisma: mockPrisma }));
vi.mock('../../repositories/advisorSearch.repository', () => ({
  advisorSearchRepository: mockSearchRepo,
  default: mockSearchRepo
}));
vi.mock('../ai.service', () => ({ embedTexts: mockEmbedTexts }));

import type { SearchHit } from '../../repositories/advisorSearch.repository';
import type { AdvisorIntent } from '../../types/advisor.types';
import {
  buildSearchQueries,
  clearQueryEmbeddingCache,
  computeBusinessScore,
  dropWeakCandidates,
  fetchPublicCoursesByPrice,
  fuseRankings,
  hasSpecificNeed,
  retrieve,
  scoreConfidence
} from '../advisorRetriever.service';

function makeIntent(overrides: Partial<AdvisorIntent> = {}): AdvisorIntent {
  return {
    intent: 'search_course',
    slots: { learning_mode: 'any', subject: 'Toán' },
    rewritten_queries: ['ôn thi vào 10 môn Toán cho học sinh mất gốc, học căn bản'],
    missing_slots: [],
    confidence: 0.9,
    ...overrides
  };
}

function courseHit(key: string, score: number, chunk = 0): SearchHit {
  return { entity_type: 'course', entity_key: key, chunk_index: chunk, score };
}

function courseRow(id: string, overrides: Record<string, unknown> = {}) {
  return {
    course_id: id,
    title: `Khóa ${id}`,
    type: 'online',
    level: 'Cơ bản',
    price: 400000,
    total_sessions: 20,
    max_students: 5,
    tutor_id: 't1',
    subject_relation: { name: 'Toán' },
    tutor: { full_name: 'Cô Lan', rating: 4.8 },
    schedules: [{ booked_count: 1, max_slot: 5 }],
    ...overrides
  };
}

const FORBIDDEN_KEYS = ['ai_summary', 'transcript', 'phone', 'id_card_front_url', 'current_address', 'file_url', 'video_url'];

describe('advisorRetriever — hàm thuần', () => {
  it('fuseRankings: chunk xuất hiện ở nhiều danh sách có điểm RRF cao hơn chunk chỉ ở một danh sách', () => {
    const a = courseHit('a', 0.9);
    const b = courseHit('b', 0.8);
    const fused = fuseRankings([[a, b], [courseHit('b', 0.5)]], 60);

    expect(fused.get('course:a:0')).toBeCloseTo(1 / 61);
    expect(fused.get('course:b:0')).toBeCloseTo(1 / 62 + 1 / 61);
    expect(fused.get('course:b:0')!).toBeGreaterThan(fused.get('course:a:0')!);
  });

  it('buildSearchQueries: bỏ trùng, tối đa 3 câu, và tự ghép từ slots khi không có câu viết lại', () => {
    const many = makeIntent({ rewritten_queries: ['a', 'A ', 'b', 'c', 'd'] });
    expect(buildSearchQueries(many)).toEqual(['a', 'A', 'b'].slice(0, 3));

    const fallback = makeIntent({
      rewritten_queries: [],
      slots: { learning_mode: 'any', subject: 'Toán', grade_level: 'grade_9', goal: 'thi vào 10' }
    });
    expect(buildSearchQueries(fallback)).toEqual(['Toán lớp 9 thi vào 10']);
    expect(buildSearchQueries(makeIntent({ rewritten_queries: [], slots: { learning_mode: 'any' } }))).toEqual([]);
  });

  it('scoreConfidence: theo ngưỡng, hạ cấp khi embedding lỗi hoặc thiếu nhiều thông tin', () => {
    const base = { bestLexical: 0, candidateCount: 2, missingSlotCount: 0, degraded: false };
    expect(scoreConfidence({ ...base, bestSimilarity: 0.8 })).toBe('HIGH');
    expect(scoreConfidence({ ...base, bestSimilarity: 0.65 })).toBe('MEDIUM');
    expect(scoreConfidence({ ...base, bestSimilarity: 0.3 })).toBe('LOW');
    expect(scoreConfidence({ ...base, bestSimilarity: 0.9, candidateCount: 0 })).toBe('LOW');
    expect(scoreConfidence({ ...base, bestSimilarity: 0.9, missingSlotCount: 2 })).toBe('MEDIUM');
    expect(scoreConfidence({ ...base, bestSimilarity: 0, bestLexical: 0.9, degraded: true })).toBe('MEDIUM');
    expect(scoreConfidence({ ...base, bestSimilarity: 0.2, bestLexical: 0.8 })).toBe('HIGH');
    expect(scoreConfidence({ ...base, bestSimilarity: 0.9, vagueRequest: true })).toBe('LOW');
  });

  it('computeBusinessScore: nằm trong 0–1 và có lý do tương ứng', () => {
    const none = computeBusinessScore({ gradeMatch: false, withinBudget: false, rating: null, hasSeats: false });
    const all = computeBusinessScore({ gradeMatch: true, withinBudget: true, rating: 4.9, hasSeats: true });
    expect(none.score).toBe(0);
    expect(all.score).toBeCloseTo(1);
    expect(all.reasons).toEqual(['đúng khối lớp', 'trong ngân sách', 'đánh giá cao', 'còn chỗ']);
  });
});

describe('advisorRetriever — retrieve', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    clearQueryEmbeddingCache();
    mockEmbedTexts.mockImplementation(async (texts: readonly string[]) => ({
      vectors: texts.map(() => [0.1, 0.2]),
      model: 'model-1'
    }));
    mockSearchRepo.vectorSearch.mockResolvedValue([]);
    mockSearchRepo.lexicalSearch.mockResolvedValue([]);
    mockPrisma.course.findMany.mockResolvedValue([]);
    mockPrisma.tutorProfile.findMany.mockResolvedValue([]);
  });

  it('câu mơ hồ: khóa khớp ngữ nghĩa đứng đầu, mức tự tin HIGH theo ngưỡng', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([courseHit('c-on-thi-10', 0.81), courseHit('c-khac', 0.4)]);
    mockPrisma.course.findMany.mockResolvedValue([
      courseRow('c-khac'),
      courseRow('c-on-thi-10', { title: 'Ôn thi vào 10 môn Toán' })
    ]);

    const result = await retrieve(makeIntent({ missing_slots: ['grade_level'] }));

    expect(result.candidates[0].kind).toBe('course');
    expect(result.candidates[0].kind === 'course' && result.candidates[0].course.course_id).toBe('c-on-thi-10');
    expect(result.confidence).toBe('HIGH');
    expect(result.missing_slots).toEqual(['grade_level']);
    expect(result.degraded).toBeUndefined();
    expect(result.facets).toBeUndefined();
    expect(mockEmbedTexts.mock.calls[0][1]).toMatchObject({ taskType: 'RETRIEVAL_QUERY' });
  });

  it('câu quá chung chung (chưa nói môn, mục tiêu, khối lớp, giá, hình thức) ➜ LOW dù có khóa gần nghĩa', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([courseHit('c1', 0.9)]);
    mockPrisma.course.findMany.mockResolvedValue([courseRow('c1')]);

    const result = await retrieve(makeIntent({ slots: { learning_mode: 'any' }, rewritten_queries: ['học gì đó hay hay'] }));

    expect(result.confidence).toBe('LOW');
    expect(hasSpecificNeed({ learning_mode: 'any' })).toBe(false);
    expect(hasSpecificNeed({ learning_mode: 'any', max_price: 500000 })).toBe(true);
    expect(hasSpecificNeed({ learning_mode: 'video' })).toBe(true);
  });

  it('loại thẻ lạc đề đi kèm: chỉ giữ ứng viên có độ tương đồng gần kết quả tốt nhất', () => {
    const kept = dropWeakCandidates([
      { id: 'a', similarity: 0.76, lexical_score: 0.1 },
      { id: 'b', similarity: 0.72, lexical_score: 0.1 },
      { id: 'c', similarity: 0.62, lexical_score: 0.1 },
      { id: 'd', similarity: 0.6, lexical_score: 0.9 }
    ]);
    expect(kept.map((item) => item.id)).toEqual(['a', 'b', 'd']);
    expect(dropWeakCandidates([{ id: 'x', similarity: 0, lexical_score: 0.3 }])).toHaveLength(1);
  });

  it('chỉ mục cũ: khóa vừa hidden / gia sư vừa bị từ chối bị loại ở bước nạp lại', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([courseHit('c-hidden', 0.9), courseHit('c-ok', 0.7)]);
    // DB đã lọc theo điều kiện công khai nên không trả khóa hidden.
    mockPrisma.course.findMany.mockResolvedValue([courseRow('c-ok')]);

    const result = await retrieve(makeIntent());

    const ids = result.candidates.map((candidate) => candidate.kind === 'course' && candidate.course.course_id);
    expect(ids).toEqual(['c-ok']);
    const where = mockPrisma.course.findMany.mock.calls[0][0].where;
    expect(where).toMatchObject({
      status: 'published',
      tutor: { verified_status: 'approved', user: { status: 'active' } },
      course_id: { in: expect.arrayContaining(['c-hidden', 'c-ok']) }
    });
  });

  it('gia sư bị từ chối cũng bị lọc bằng điều kiện công khai khi nạp lại', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([
      { entity_type: 'tutor', entity_key: 't-rejected', chunk_index: 0, score: 0.9 }
    ]);

    const result = await retrieve(makeIntent({ intent: 'find_tutor' }));

    expect(result.candidates).toEqual([]);
    expect(mockPrisma.tutorProfile.findMany.mock.calls[0][0].where).toMatchObject({
      verified_status: 'approved',
      user: { status: 'active' }
    });
  });

  it('lọc cứng: max_price và learning_mode được đẩy vào truy vấn; khóa giá 0 có is_free = true', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([courseHit('c-free', 0.8)]);
    mockPrisma.course.findMany.mockResolvedValue([courseRow('c-free', { price: 0, type: 'video', schedules: [] })]);

    const result = await retrieve(
      makeIntent({ slots: { learning_mode: 'video', max_price: 500000, min_price: 100000 } })
    );

    const where = mockPrisma.course.findMany.mock.calls[0][0].where;
    expect(where.type).toBe('video');
    expect(where.price).toEqual({ lte: 500000, gte: 100000 });
    const first = result.candidates[0];
    expect(first.kind === 'course' && first.course.is_free).toBe(true);
    expect(first.kind === 'course' && first.course.price).toBe(0);
  });

  it('lọc cứng gia sư theo khối lớp và hình thức dạy', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([
      { entity_type: 'tutor', entity_key: 't1', chunk_index: 0, score: 0.8 }
    ]);

    await retrieve(makeIntent({ intent: 'find_tutor', slots: { learning_mode: 'offline', grade_level: 'grade_9' } }));

    const where = mockPrisma.tutorProfile.findMany.mock.calls[0][0].where;
    expect(where.grade_levels).toEqual({ has: 'grade_9' });
    expect(where.teaching_mode).toEqual({ in: ['offline', 'both'] });
  });

  it('điểm nghiệp vụ: đúng khối lớp + trong ngân sách có thể vượt khóa xếp trên một chút', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([courseHit('c-a', 0.8), courseHit('c-b', 0.79)]);
    mockPrisma.course.findMany.mockResolvedValue([
      courseRow('c-a', { title: 'Toán nâng cao', level: 'Nâng cao', price: 900000, tutor: { full_name: 'A', rating: 3 } }),
      courseRow('c-b', { title: 'Toán lớp 9 củng cố', price: 400000, tutor: { full_name: 'B', rating: 4.9 } })
    ]);

    const result = await retrieve(
      makeIntent({ slots: { learning_mode: 'any', grade_level: 'grade_9', max_price: 500000 } })
    );

    expect(result.candidates.map((c) => c.kind === 'course' && c.course.course_id)).toEqual(['c-b', 'c-a']);
    expect(result.candidates[0].reasons).toContain('đúng khối lớp');
    expect(result.candidates[0].reasons).toContain('trong ngân sách');
  });

  it('embedding lỗi: vẫn trả kết quả từ tìm theo ký tự, degraded = lexical_only, không quá MEDIUM', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockEmbedTexts.mockRejectedValue(new Error('quota'));
    mockSearchRepo.lexicalSearch.mockResolvedValue([courseHit('c1', 0.95)]);
    mockPrisma.course.findMany.mockResolvedValue([courseRow('c1')]);

    const result = await retrieve(makeIntent());

    expect(result.degraded).toBe('lexical_only');
    expect(result.candidates).toHaveLength(1);
    expect(result.confidence).toBe('MEDIUM');
    expect(mockSearchRepo.vectorSearch).not.toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('không có kết quả: LOW kèm danh mục môn thật (facets) đếm theo khóa published', async () => {
    mockPrisma.course.findMany.mockResolvedValue([
      { subject_relation: { name: 'Toán' } },
      { subject_relation: { name: 'Toán' } },
      { subject_relation: { name: 'Tiếng Anh' } },
      { subject_relation: null }
    ]);

    const result = await retrieve(makeIntent());

    expect(result.candidates).toEqual([]);
    expect(result.confidence).toBe('LOW');
    expect(result.facets).toEqual([
      { subject: 'Toán', course_count: 2 },
      { subject: 'Tiếng Anh', course_count: 1 }
    ]);
    expect(mockPrisma.course.findMany.mock.calls[0][0].where).toMatchObject({ status: 'published' });
  });

  it('kết quả và truy vấn DB không chứa trường nhạy cảm (ai_summary, transcript, phone...)', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([courseHit('c1', 0.8)]);
    mockPrisma.course.findMany.mockResolvedValue([courseRow('c1')]);

    const result = await retrieve(makeIntent());

    const course = result.candidates[0].kind === 'course' ? result.candidates[0].course : null;
    expect(course).not.toBeNull();
    const keys = [...Object.keys(result.candidates[0]), ...Object.keys(course ?? {})];
    for (const forbidden of FORBIDDEN_KEYS) {
      expect(keys).not.toContain(forbidden);
    }

    const selectJson = JSON.stringify(mockPrisma.course.findMany.mock.calls[0][0].select);
    for (const forbidden of FORBIDDEN_KEYS) {
      expect(selectJson).not.toContain(forbidden);
    }
  });

  it('cache embedding: cùng câu truy vấn lần hai không gọi lại embedTexts', async () => {
    await retrieve(makeIntent());
    await retrieve(makeIntent());

    expect(mockEmbedTexts).toHaveBeenCalledTimes(1);
    expect(mockSearchRepo.vectorSearch).toHaveBeenCalledTimes(2);
  });

  it('câu hỏi về chính sách: trả policy hợp lệ, bỏ id lạ, không nạp DB', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([
      { entity_type: 'policy', entity_key: 'refund_7_days', chunk_index: 0, score: 0.85 },
      { entity_type: 'policy', entity_key: 'id-la-khong-co', chunk_index: 0, score: 0.84 }
    ]);

    const result = await retrieve(makeIntent({ intent: 'policy_faq', rewritten_queries: ['hủy lớp mất bao nhiêu tiền'] }));

    expect(result.policies.map((policy) => policy.policy_id)).toEqual(['refund_7_days']);
    expect(result.confidence).toBe('HIGH');
    expect(result.facets).toBeUndefined();
    expect(mockPrisma.course.findMany).not.toHaveBeenCalled();
    expect(mockSearchRepo.vectorSearch.mock.calls[0][1]).toEqual({ entityTypes: ['policy'] });
  });

  it('ý định không cần truy hồi (smalltalk, out_of_scope, compare) ➜ không gọi embedding hay DB', async () => {
    for (const name of ['smalltalk', 'out_of_scope', 'compare', 'my_status'] as const) {
      const result = await retrieve(makeIntent({ intent: name }));
      expect(result).toMatchObject({ candidates: [], policies: [], confidence: 'LOW' });
    }
    expect(mockEmbedTexts).not.toHaveBeenCalled();
    expect(mockSearchRepo.vectorSearch).not.toHaveBeenCalled();
    expect(mockPrisma.course.findMany).not.toHaveBeenCalled();
  });

  it('hỏi gia sư theo tên nhưng DB không có ai trùng tên ➜ không trả gia sư lạ và gắn unmatchedRequestedTutorName', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([
      { entity_type: 'tutor', entity_key: 't1', chunk_index: 0, score: 0.72 }
    ]);
    mockPrisma.tutorProfile.findMany.mockResolvedValue([
      {
        tutor_id: 't1',
        full_name: 'Giảng viên PTIT N22DCCN080',
        avatar_url: null,
        university: 'PTIT',
        major: 'CNTT',
        rating: null,
        teaching_mode: 'both',
        grade_levels: ['grade_10']
      }
    ]);

    const result = await retrieve(
      makeIntent({ intent: 'find_tutor', slots: { learning_mode: 'any' } }),
      'Có gia sư nào tên Minh không ?'
    );

    expect(result.candidates).toEqual([]);
    expect(result.confidence).toBe('LOW');
    expect(result.unmatchedRequestedTutorName).toBe('Minh');
  });

  it('khi có slots.subject, loại bỏ các khóa học lệch môn khi đã có khóa đúng môn', async () => {
    mockSearchRepo.vectorSearch.mockResolvedValue([
      courseHit('c-toan', 0.8),
      courseHit('c-cpp', 0.79)
    ]);
    mockPrisma.course.findMany.mockResolvedValue([
      courseRow('c-toan', { title: 'Toán lớp 9', subject_relation: { name: 'Toán' } }),
      courseRow('c-cpp', { title: 'Khóa học video C++', subject_relation: { name: 'Lập trình & Web' } })
    ]);

    const result = await retrieve(makeIntent({ slots: { learning_mode: 'any', subject: 'Toán' } }));
    expect(result.candidates.map((c) => c.kind === 'course' && c.course.course_id)).toEqual(['c-toan']);
  });

  it('C2: tìm gia sư có slots.subject ➜ loại gia sư lệch môn (theo ngành và môn các khóa đang dạy)', async () => {
    const tutorHit = (key: string, score: number): SearchHit => ({ entity_type: 'tutor', entity_key: key, chunk_index: 0, score });
    const tutorRow = (id: string, major: string | null, courses: Array<{ title: string; subject: string | null }>) => ({
      tutor_id: id,
      full_name: `Gia sư ${id}`,
      avatar_url: null,
      university: null,
      major,
      rating: 4.5,
      teaching_mode: 'both',
      grade_levels: ['grade_12'],
      courses: courses.map((course) => ({
        title: course.title,
        subject_relation: course.subject ? { name: course.subject } : null
      }))
    });
    mockSearchRepo.vectorSearch.mockResolvedValue([
      tutorHit('t-van', 0.8),
      tutorHit('t-ly', 0.79),
      tutorHit('t-toan', 0.78),
      tutorHit('t-ly-khoa', 0.77)
    ]);
    mockPrisma.tutorProfile.findMany.mockResolvedValue([
      tutorRow('t-van', 'Sư phạm Ngữ văn', [{ title: 'Ngữ văn 12', subject: 'Ngữ văn' }]),
      tutorRow('t-ly', 'Sư phạm Vật lý', []),
      tutorRow('t-toan', 'Sư phạm Toán', [{ title: 'Toán 12 luyện thi', subject: 'Toán' }]),
      tutorRow('t-ly-khoa', null, [{ title: 'Ôn thi THPT', subject: 'Vật lý' }])
    ]);

    const result = await retrieve(
      makeIntent({ intent: 'find_tutor', slots: { learning_mode: 'any', subject: 'Vật lý', grade_level: 'grade_12' } })
    );

    expect(result.candidates.map((c) => c.kind === 'tutor' && c.tutor.tutor_id)).toEqual(['t-ly', 't-ly-khoa']);
    expect(mockPrisma.tutorProfile.findMany.mock.calls[0][0].select).toHaveProperty('courses');
  });
});

describe('advisorRetriever — fetchPublicCoursesByPrice (C4)', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockPrisma.course.findMany.mockResolvedValue([]);
  });

  it('lọc khóa công khai theo khoảng giá (không cần id từ tìm kiếm), rẻ trước, khóa còn chỗ lên trước, giới hạn số thẻ', async () => {
    mockPrisma.course.findMany.mockResolvedValue([
      courseRow('c-full', { price: 100000, schedules: [{ booked_count: 5, max_slot: 5 }] }),
      courseRow('c-a', { price: 200000 }),
      courseRow('c-b', { price: 300000, type: 'video', schedules: [] }),
      courseRow('c-c', { price: 450000 })
    ]);

    const courses = await fetchPublicCoursesByPrice({ learning_mode: 'any', min_price: 100000, max_price: 500000 }, 3);

    const args = mockPrisma.course.findMany.mock.calls[0][0];
    expect(args.where).toMatchObject({
      status: 'published',
      tutor: { verified_status: 'approved', user: { status: 'active' } },
      price: { gte: 100000, lte: 500000 }
    });
    expect(args.where.course_id).toBeUndefined();
    expect(args.orderBy).toEqual([{ price: 'asc' }, { course_id: 'asc' }]);
    expect(courses.map((course) => course.course_id)).toEqual(['c-a', 'c-b', 'c-c']);
    const selectJson = JSON.stringify(args.select);
    for (const key of FORBIDDEN_KEYS) expect(selectJson).not.toContain(key);
  });

  it('giữ lọc hình thức học; không có giới hạn giá thì không truy vấn', async () => {
    await fetchPublicCoursesByPrice({ learning_mode: 'video', max_price: 0 }, 5);
    expect(mockPrisma.course.findMany.mock.calls[0][0].where).toMatchObject({ type: 'video', price: { lte: 0 } });

    mockPrisma.course.findMany.mockClear();
    expect(await fetchPublicCoursesByPrice({ learning_mode: 'any' }, 5)).toEqual([]);
    expect(mockPrisma.course.findMany).not.toHaveBeenCalled();
  });
});
