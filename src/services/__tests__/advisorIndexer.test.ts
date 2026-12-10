import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEnv, mockPrisma, mockRepo, mockEmbedTexts } = vi.hoisted(() => ({
  mockEnv: { geminiEmbeddingModel: 'model-1', escrowPaymentDeadlineHours: 48 },
  mockPrisma: {
    course: { findUnique: vi.fn(), findMany: vi.fn() },
    tutorProfile: { findUnique: vi.fn(), findMany: vi.fn() }
  },
  mockRepo: {
    upsertChunk: vi.fn(),
    deleteByEntity: vi.fn(),
    deleteChunksNotIn: vi.fn(),
    findHashesByEntity: vi.fn(),
    listOrphans: vi.fn()
  },
  mockEmbedTexts: vi.fn()
}));

vi.mock('../../config/env', () => ({ env: mockEnv }));
vi.mock('../../config/prisma', () => ({ prisma: mockPrisma }));
vi.mock('../../repositories/catalogEmbedding.repository', () => ({
  catalogEmbeddingRepository: mockRepo,
  default: mockRepo
}));
vi.mock('../ai.service', () => ({ embedTexts: mockEmbedTexts }));

import type { AdvisorIndexChunk } from '../../types/advisor.types';
import { buildCourseDocs, type CourseIndexSource } from '../advisorIndexDocs';
import {
  flushAdvisorIndexQueue,
  indexEntity,
  indexStaticDocs,
  markDirty,
  markTutorDirty,
  markUserDirty,
  reconcileAdvisorIndex,
  resetAdvisorIndexQueue
} from '../advisorIndexer.service';

function makeCourse(overrides: Partial<CourseIndexSource> = {}): CourseIndexSource & { tutor_id: string } {
  const description = Array.from({ length: 260 }, (_, index) => `ý${index}`).join(' ');
  return {
    course_id: 'course-1',
    tutor_id: 'tutor-1',
    title: 'Ôn thi vào 10 môn Toán',
    description,
    level: 'Cơ bản',
    type: 'online',
    status: 'published',
    total_sessions: 20,
    duration_minutes: 90,
    max_students: 8,
    subject_relation: { name: 'Toán' },
    tutor: {
      major: 'Sư phạm Toán',
      university: 'ĐH Sư phạm',
      current_role: 'Giáo viên',
      experience_years: 5,
      verified_status: 'approved',
      user: { status: 'active' }
    },
    lessons: [{ title: 'Phương trình bậc hai', order_index: 1 }],
    ...overrides
  };
}

function storedFrom(chunks: AdvisorIndexChunk[]) {
  return chunks.map((chunk) => ({
    chunk_index: chunk.chunk_index,
    content_hash: chunk.content_hash,
    embedding_model: 'model-1',
    has_embedding: true
  }));
}

describe('advisorIndexer — indexEntity', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAdvisorIndexQueue();
    mockRepo.findHashesByEntity.mockResolvedValue([]);
    mockRepo.deleteByEntity.mockResolvedValue(0);
    mockRepo.deleteChunksNotIn.mockResolvedValue(0);
    mockRepo.upsertChunk.mockResolvedValue(undefined);
    mockRepo.listOrphans.mockResolvedValue([]);
    mockEmbedTexts.mockImplementation(async (texts: readonly string[]) => ({
      vectors: texts.map(() => [0.1, 0.2]),
      model: 'model-1'
    }));
  });

  it('khóa mới ➜ N chunk được embed một lần và upsert đúng N lần', async () => {
    const course = makeCourse();
    const expected = buildCourseDocs(course);
    expect(expected.length).toBeGreaterThan(1);
    mockPrisma.course.findUnique.mockResolvedValue(course);

    const result = await indexEntity('course', 'course-1');

    expect(mockEmbedTexts).toHaveBeenCalledTimes(1);
    expect(mockEmbedTexts.mock.calls[0][0]).toEqual(expected.map((chunk) => chunk.content));
    expect(mockRepo.upsertChunk).toHaveBeenCalledTimes(expected.length);
    expect(mockRepo.upsertChunk.mock.calls[0][0]).toMatchObject({
      entity_type: 'course',
      entity_key: 'course-1',
      chunk_index: 0,
      embedding: [0.1, 0.2],
      embedding_model: 'model-1'
    });
    expect(result).toMatchObject({ embedded: expected.length, skipped: 0 });
    expect(mockRepo.deleteChunksNotIn).toHaveBeenCalledWith('course', 'course-1', expected.map((c) => c.chunk_index));
  });

  it('chunk không đổi ➜ không gọi embedding', async () => {
    const course = makeCourse();
    mockPrisma.course.findUnique.mockResolvedValue(course);
    mockRepo.findHashesByEntity.mockResolvedValue(storedFrom(buildCourseDocs(course)));

    const result = await indexEntity('course', 'course-1');

    expect(mockEmbedTexts).not.toHaveBeenCalled();
    expect(mockRepo.upsertChunk).not.toHaveBeenCalled();
    expect(result.embedded).toBe(0);
    expect(result.skipped).toBe(buildCourseDocs(course).length);
  });

  it('sửa nội dung ➜ chỉ chunk bị đổi được embed lại', async () => {
    const original = makeCourse();
    const edited = makeCourse({ lessons: [{ title: 'Phương trình bậc hai', order_index: 1 }, { title: 'Hệ thức Vi-ét', order_index: 2 }] });
    const oldDocs = buildCourseDocs(original);
    const newDocs = buildCourseDocs(edited);
    const changed = newDocs.filter((chunk) => oldDocs[chunk.chunk_index]?.content_hash !== chunk.content_hash);
    expect(changed.length).toBeGreaterThan(0);
    expect(changed.length).toBeLessThan(newDocs.length);

    mockPrisma.course.findUnique.mockResolvedValue(edited);
    mockRepo.findHashesByEntity.mockResolvedValue(storedFrom(oldDocs));

    await indexEntity('course', 'course-1');

    expect(mockEmbedTexts).toHaveBeenCalledTimes(1);
    expect(mockEmbedTexts.mock.calls[0][0]).toEqual(changed.map((chunk) => chunk.content));
    expect(mockRepo.upsertChunk).toHaveBeenCalledTimes(changed.length);
  });

  it('thiếu vector hoặc đổi model embedding ➜ embed lại dù hash giống', async () => {
    const course = makeCourse();
    const docs = buildCourseDocs(course);
    mockPrisma.course.findUnique.mockResolvedValue(course);
    mockRepo.findHashesByEntity.mockResolvedValue(
      storedFrom(docs).map((row, index) =>
        index === 0 ? { ...row, has_embedding: false } : { ...row, embedding_model: 'model-cu' }
      )
    );

    const result = await indexEntity('course', 'course-1');

    expect(result.embedded).toBe(docs.length);
  });

  it('khóa chuyển hidden ➜ xóa khỏi chỉ mục, không gọi embedding', async () => {
    mockPrisma.course.findUnique.mockResolvedValue(makeCourse({ status: 'hidden' }));
    mockRepo.deleteByEntity.mockResolvedValue(2);

    const result = await indexEntity('course', 'course-1');

    expect(mockRepo.deleteByEntity).toHaveBeenCalledWith('course', 'course-1');
    expect(mockEmbedTexts).not.toHaveBeenCalled();
    expect(result.deleted).toBe(2);
  });

  it('khóa không còn tồn tại hoặc gia sư bị từ chối ➜ xóa khỏi chỉ mục', async () => {
    mockPrisma.course.findUnique.mockResolvedValueOnce(null);
    await indexEntity('course', 'course-x');
    expect(mockRepo.deleteByEntity).toHaveBeenCalledWith('course', 'course-x');

    mockPrisma.tutorProfile.findUnique.mockResolvedValueOnce({
      tutor_id: 'tutor-1',
      major: 'Toán',
      verified_status: 'rejected',
      user: { status: 'active' },
      courses: []
    });
    await indexEntity('tutor', 'tutor-1');
    expect(mockRepo.deleteByEntity).toHaveBeenCalledWith('tutor', 'tutor-1');
    expect(mockEmbedTexts).not.toHaveBeenCalled();
  });

  it('embedding lỗi ➜ ném lỗi và chưa ghi gì vào DB', async () => {
    mockPrisma.course.findUnique.mockResolvedValue(makeCourse());
    mockEmbedTexts.mockRejectedValue(new Error('quota'));

    await expect(indexEntity('course', 'course-1')).rejects.toThrow('quota');
    expect(mockRepo.upsertChunk).not.toHaveBeenCalled();
    expect(mockRepo.deleteChunksNotIn).not.toHaveBeenCalled();
  });

  it('chỉ mục chính sách + từ điển ➜ embed theo 1 lô mỗi loại và xóa mục mồ côi', async () => {
    mockRepo.listOrphans.mockImplementation(async (type: string) => (type === 'glossary' ? ['cu-khong-con'] : []));
    mockRepo.deleteByEntity.mockResolvedValue(1);

    const totals = await indexStaticDocs();

    expect(mockEmbedTexts).toHaveBeenCalledTimes(2);
    expect(mockEmbedTexts.mock.calls[0][0]).toHaveLength(11);
    expect(totals.embedded).toBe(mockRepo.upsertChunk.mock.calls.length);
    expect(mockRepo.deleteByEntity).toHaveBeenCalledWith('glossary', 'cu-khong-con');
  });
});

describe('advisorIndexer — hàng đợi markDirty', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAdvisorIndexQueue();
    mockRepo.findHashesByEntity.mockResolvedValue([]);
    mockRepo.deleteByEntity.mockResolvedValue(0);
    mockRepo.deleteChunksNotIn.mockResolvedValue(0);
    mockRepo.upsertChunk.mockResolvedValue(undefined);
    mockEmbedTexts.mockImplementation(async (texts: readonly string[]) => ({
      vectors: texts.map(() => [0.1]),
      model: 'model-1'
    }));
    mockPrisma.course.findUnique.mockResolvedValue(makeCourse());
    mockPrisma.tutorProfile.findUnique.mockResolvedValue({
      tutor_id: 'tutor-1',
      major: 'Sư phạm Toán',
      university: 'ĐH Sư phạm',
      current_role: 'Giáo viên',
      experience_years: 5,
      teaching_mode: 'both',
      grade_levels: ['grade_9'],
      verified_status: 'approved',
      user: { status: 'active' },
      courses: [{ title: 'Ôn thi vào 10 môn Toán', status: 'published', subject_relation: { name: 'Toán' } }]
    });
  });

  it('gộp trùng: đánh dấu 1 khóa nhiều lần chỉ lập chỉ mục một lần, và cập nhật luôn gia sư của khóa', async () => {
    markDirty('course', 'course-1');
    markDirty('course', 'course-1');
    markDirty('course', 'course-1');
    await flushAdvisorIndexQueue();

    expect(mockPrisma.course.findUnique).toHaveBeenCalledTimes(1);
    expect(mockPrisma.tutorProfile.findUnique).toHaveBeenCalledTimes(1);
    expect(mockRepo.deleteChunksNotIn.mock.calls.map((call) => call[0])).toEqual(['course', 'tutor']);
  });

  it('API gốc không bị ảnh hưởng: embedding lỗi chỉ được log, flush không ném lỗi', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockEmbedTexts.mockRejectedValue(new Error('Gemini sập'));

    expect(() => markDirty('course', 'course-1')).not.toThrow();
    await expect(flushAdvisorIndexQueue()).resolves.toBeUndefined();

    expect(errorSpy).toHaveBeenCalled();
    errorSpy.mockRestore();
  });

  it('id rỗng ➜ bỏ qua, không đưa vào hàng đợi', async () => {
    markDirty('course', '');
    markDirty('tutor', null);
    markUserDirty(undefined);
    await flushAdvisorIndexQueue();

    expect(mockPrisma.course.findUnique).not.toHaveBeenCalled();
    expect(mockPrisma.tutorProfile.findUnique).not.toHaveBeenCalled();
  });

  it('markTutorDirty(includeCourses) ➜ lập chỉ mục gia sư và mọi khóa của họ (kể cả khóa đã ẩn)', async () => {
    mockPrisma.course.findMany.mockResolvedValue([{ course_id: 'course-1' }, { course_id: 'course-2' }]);

    markTutorDirty('tutor-1', { includeCourses: true });
    await flushAdvisorIndexQueue();

    expect(mockPrisma.course.findMany).toHaveBeenCalledWith({ where: { tutor_id: 'tutor-1' }, select: { course_id: true } });
    expect(mockPrisma.course.findUnique).toHaveBeenCalledTimes(2);
    expect(mockPrisma.tutorProfile.findUnique).toHaveBeenCalledTimes(1);
  });

  it('markUserDirty ➜ tìm hồ sơ gia sư của user rồi lập chỉ mục; user không phải gia sư thì bỏ qua', async () => {
    mockPrisma.tutorProfile.findUnique
      .mockResolvedValueOnce({ tutor_id: 'tutor-1' })
      .mockResolvedValue(null);
    mockPrisma.course.findMany.mockResolvedValue([]);

    markUserDirty('user-1');
    await flushAdvisorIndexQueue();
    expect(mockPrisma.tutorProfile.findUnique.mock.calls[0][0]).toMatchObject({ where: { user_id: 'user-1' } });
    expect(mockPrisma.course.findMany).toHaveBeenCalledTimes(1);

    vi.clearAllMocks();
    mockPrisma.tutorProfile.findUnique.mockResolvedValue(null);
    markUserDirty('user-2');
    await flushAdvisorIndexQueue();
    expect(mockPrisma.course.findMany).not.toHaveBeenCalled();
  });
});

describe('advisorIndexer — reconcileAdvisorIndex', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetAdvisorIndexQueue();
    mockRepo.findHashesByEntity.mockResolvedValue([]);
    mockRepo.deleteByEntity.mockResolvedValue(1);
    mockRepo.deleteChunksNotIn.mockResolvedValue(0);
    mockRepo.upsertChunk.mockResolvedValue(undefined);
    mockRepo.listOrphans.mockResolvedValue([]);
    mockEmbedTexts.mockImplementation(async (texts: readonly string[]) => ({
      vectors: texts.map(() => [0.1]),
      model: 'model-1'
    }));
  });

  it('index khóa/gia sư công khai, xóa mồ côi và tiếp tục khi 1 khóa lỗi', async () => {
    const errorSpy = vi.spyOn(console, 'error').mockImplementation(() => undefined);
    mockPrisma.course.findMany.mockResolvedValue([{ course_id: 'c-ok' }, { course_id: 'c-loi' }]);
    mockPrisma.tutorProfile.findMany.mockResolvedValue([]);
    mockPrisma.course.findUnique.mockImplementation(async ({ where }: { where: { course_id: string } }) => {
      if (where.course_id === 'c-loi') throw new Error('db lỗi');
      return makeCourse({ course_id: where.course_id });
    });
    mockRepo.listOrphans.mockImplementation(async (type: string) => (type === 'course' ? ['c-cu'] : []));

    const progress: string[] = [];
    const summary = await reconcileAdvisorIndex((message) => progress.push(message));

    expect(summary.courses).toBe(1);
    expect(summary.failed).toBe(1);
    expect(summary.policy_glossary_failed).toBe(false);
    expect(mockRepo.listOrphans).toHaveBeenCalledWith('course', ['c-ok', 'c-loi']);
    expect(mockRepo.deleteByEntity).toHaveBeenCalledWith('course', 'c-cu');
    expect(progress.some((line) => line.startsWith('Khóa học'))).toBe(true);
    errorSpy.mockRestore();
  });
});
