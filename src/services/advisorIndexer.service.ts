import { env } from '../config/env';
import { prisma } from '../config/prisma';
import { catalogEmbeddingRepository } from '../repositories/catalogEmbedding.repository';
import type { AdvisorIndexChunk, AdvisorIndexEntityType } from '../types/advisor.types';
import { embedTexts } from './ai.service';
import { buildGlossaryDocs } from './advisorGlossary';
import {
  COURSE_INDEX_SELECT,
  TUTOR_INDEX_SELECT,
  buildCourseDocs,
  buildTutorDocs,
  toCourseIndexSource,
  toTutorIndexSource
} from './advisorIndexDocs';
import { buildPolicyDocs } from './advisorPolicy';
import { getPolicySettings } from './systemConfig.service';

/**
 * Indexer cho Chatbox AI tư vấn [BE-ADV-04]: dựng chunk ➜ so hash ➜ chỉ embed phần mới/đổi ➜ upsert ➜ xóa phần thừa.
 *
 * markDirty*() chỉ đưa vào hàng đợi trong bộ nhớ (gộp trùng, debounce) và chạy nền:
 * mọi lỗi chỉ được log, không bao giờ làm hỏng API gốc. Job đối soát (advisorReindex.job) sẽ làm bù.
 */

export const DEBOUNCE_MS = 2000;

export interface IndexEntityResult {
  entity_type: AdvisorIndexEntityType;
  entity_key: string;
  /** Số chunk đã gọi Embedding API và ghi vào DB. */
  embedded: number;
  /** Số chunk giữ nguyên (hash không đổi). */
  skipped: number;
  /** Số chunk đã xóa khỏi chỉ mục. */
  deleted: number;
}

export interface EntityChunks {
  key: string;
  chunks: AdvisorIndexChunk[];
}

function emptyResult(type: AdvisorIndexEntityType, key: string): IndexEntityResult {
  return { entity_type: type, entity_key: key, embedded: 0, skipped: 0, deleted: 0 };
}

// ---------------------------------------------------------------------------
// Đồng bộ chunk của các thực thể cùng loại (embed theo lô)
// ---------------------------------------------------------------------------

/**
 * Đồng bộ chunk của nhiều thực thể cùng loại: chỉ embed chunk mới/đổi (gộp thành 1 lượt gọi embedTexts),
 * rồi upsert và xóa chunk thừa. Nếu embedding lỗi thì ném lỗi và chưa ghi gì.
 */
export async function syncEntities(
  type: AdvisorIndexEntityType,
  entities: readonly EntityChunks[]
): Promise<IndexEntityResult[]> {
  const results = new Map<string, IndexEntityResult>();
  const pending: Array<{ key: string; chunk: AdvisorIndexChunk }> = [];

  for (const entity of entities) {
    const result = emptyResult(type, entity.key);
    results.set(entity.key, result);

    const stored = new Map(
      (await catalogEmbeddingRepository.findHashesByEntity(type, entity.key)).map((row) => [row.chunk_index, row])
    );

    for (const chunk of entity.chunks) {
      const current = stored.get(chunk.chunk_index);
      const upToDate =
        current !== undefined &&
        current.content_hash === chunk.content_hash &&
        current.has_embedding &&
        current.embedding_model === env.geminiEmbeddingModel;
      if (upToDate) {
        result.skipped += 1;
      } else {
        pending.push({ key: entity.key, chunk });
      }
    }
  }

  if (pending.length > 0) {
    const { vectors, model } = await embedTexts(
      pending.map((item) => item.chunk.content),
      { taskType: 'RETRIEVAL_DOCUMENT' }
    );
    for (let i = 0; i < pending.length; i += 1) {
      const { key, chunk } = pending[i];
      await catalogEmbeddingRepository.upsertChunk({
        entity_type: type,
        entity_key: key,
        chunk_index: chunk.chunk_index,
        content: chunk.content,
        content_hash: chunk.content_hash,
        embedding: vectors[i],
        embedding_model: model
      });
      const result = results.get(key);
      if (result) result.embedded += 1;
    }
  }

  for (const entity of entities) {
    const result = results.get(entity.key);
    if (!result) continue;
    result.deleted +=
      entity.chunks.length === 0
        ? await catalogEmbeddingRepository.deleteByEntity(type, entity.key)
        : await catalogEmbeddingRepository.deleteChunksNotIn(
            type,
            entity.key,
            entity.chunks.map((chunk) => chunk.chunk_index)
          );
  }

  return entities.map((entity) => results.get(entity.key) ?? emptyResult(type, entity.key));
}

// ---------------------------------------------------------------------------
// Lập chỉ mục từng thực thể
// ---------------------------------------------------------------------------

async function loadCourseChunks(courseId: string): Promise<{ chunks: AdvisorIndexChunk[]; tutorId: string | null }> {
  const course = await prisma.course.findUnique({
    where: { course_id: courseId },
    select: { ...COURSE_INDEX_SELECT, tutor_id: true }
  });
  if (!course) {
    return { chunks: [], tutorId: null };
  }
  return { chunks: buildCourseDocs(toCourseIndexSource(course)), tutorId: course.tutor_id };
}

async function loadTutorChunks(tutorId: string): Promise<AdvisorIndexChunk[]> {
  const tutor = await prisma.tutorProfile.findUnique({
    where: { tutor_id: tutorId },
    select: TUTOR_INDEX_SELECT
  });
  return tutor ? buildTutorDocs(toTutorIndexSource(tutor)) : [];
}

/**
 * Lập chỉ mục lại 1 khóa học hoặc 1 gia sư.
 * Không còn công khai (draft/hidden/archived, gia sư bị từ chối/khóa, hoặc không tồn tại) ➜ xóa khỏi chỉ mục.
 */
export async function indexEntity(type: 'course' | 'tutor', id: string): Promise<IndexEntityResult> {
  const chunks = type === 'course' ? (await loadCourseChunks(id)).chunks : await loadTutorChunks(id);
  const [result] = await syncEntities(type, [{ key: id, chunks }]);
  return result;
}

/** Đồng bộ chính sách và từ điển; xóa mục không còn trong mã nguồn. Trả về tổng số chunk embed / xóa. */
export async function indexStaticDocs(): Promise<{ embedded: number; skipped: number; deleted: number }> {
  const policy = await getPolicySettings();
  const groups: Array<{ type: 'policy' | 'glossary'; chunks: AdvisorIndexChunk[] }> = [
    { type: 'policy', chunks: buildPolicyDocs(policy) },
    { type: 'glossary', chunks: buildGlossaryDocs() }
  ];
  const total = { embedded: 0, skipped: 0, deleted: 0 };

  for (const group of groups) {
    const entities: EntityChunks[] = group.chunks.map((chunk) => ({ key: chunk.entity_key, chunks: [chunk] }));
    const results = await syncEntities(group.type, entities);
    for (const result of results) {
      total.embedded += result.embedded;
      total.skipped += result.skipped;
      total.deleted += result.deleted;
    }
    const orphans = await catalogEmbeddingRepository.listOrphans(
      group.type,
      entities.map((entity) => entity.key)
    );
    for (const key of orphans) {
      total.deleted += await catalogEmbeddingRepository.deleteByEntity(group.type, key);
    }
  }
  return total;
}

let staticReindexRunning = false;
let staticReindexPending = false;

/**
 * Kích hoạt re-index chính sách & từ điển ở chế độ nền (không chặn HTTP response).
 * Nếu có nhiều lần gọi liên tiếp khi đang chạy, gộp lại thành tối đa 1 lượt chạy nối tiếp.
 */
export function scheduleStaticDocsReindex(): void {
  if (staticReindexRunning) {
    staticReindexPending = true;
    return;
  }

  staticReindexRunning = true;
  void (async () => {
    try {
      do {
        staticReindexPending = false;
        await indexStaticDocs();
      } while (staticReindexPending);
    } catch (error) {
      console.error('[advisorIndexer] scheduleStaticDocsReindex failed:', error);
    } finally {
      staticReindexRunning = false;
    }
  })();
}

// ---------------------------------------------------------------------------
// Hàng đợi markDirty (gộp trùng + debounce, chạy nền)
// ---------------------------------------------------------------------------

type DirtyKind = 'course' | 'tutor' | 'tutor_with_courses' | 'user';

const pendingItems = new Map<string, { kind: DirtyKind; id: string }>();
let debounceTimer: ReturnType<typeof setTimeout> | null = null;
let flushChain: Promise<void> = Promise.resolve();

function enqueue(kind: DirtyKind, id: string | null | undefined): void {
  try {
    if (!id) return;
    pendingItems.set(`${kind}:${id}`, { kind, id });
    if (debounceTimer) clearTimeout(debounceTimer);
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flushAdvisorIndexQueue();
    }, DEBOUNCE_MS);
    debounceTimer.unref?.();
  } catch (error) {
    console.error('[advisorIndexer] enqueue failed:', error);
  }
}

/** Khóa học / gia sư vừa đổi. Khóa học đổi sẽ kéo theo cập nhật hồ sơ gia sư của khóa đó. */
export function markDirty(type: 'course' | 'tutor', id: string | null | undefined): void {
  enqueue(type, id);
}

/** Hồ sơ gia sư đổi trạng thái công khai ➜ cập nhật gia sư và toàn bộ khóa học của họ. */
export function markTutorDirty(tutorId: string | null | undefined, options: { includeCourses?: boolean } = {}): void {
  enqueue(options.includeCourses ? 'tutor_with_courses' : 'tutor', tutorId);
}

/** Tài khoản người dùng đổi trạng thái (active/blocked...) ➜ nếu là gia sư thì cập nhật như markTutorDirty. */
export function markUserDirty(userId: string | null | undefined): void {
  enqueue('user', userId);
}

async function runFlush(): Promise<void> {
  const items = [...pendingItems.values()];
  pendingItems.clear();
  if (items.length === 0) return;

  const courseIds = new Set<string>();
  const tutorIds = new Set<string>();
  const cascadeTutorIds = new Set<string>();

  for (const item of items) {
    if (item.kind === 'course') courseIds.add(item.id);
    else if (item.kind === 'tutor') tutorIds.add(item.id);
    else if (item.kind === 'tutor_with_courses') cascadeTutorIds.add(item.id);
    else {
      try {
        const profile = await prisma.tutorProfile.findUnique({
          where: { user_id: item.id },
          select: { tutor_id: true }
        });
        if (profile) cascadeTutorIds.add(profile.tutor_id);
      } catch (error) {
        console.error(`[advisorIndexer] resolve user ${item.id} failed:`, error);
      }
    }
  }

  for (const tutorId of cascadeTutorIds) {
    tutorIds.add(tutorId);
    try {
      const courses = await prisma.course.findMany({ where: { tutor_id: tutorId }, select: { course_id: true } });
      courses.forEach((course) => courseIds.add(course.course_id));
    } catch (error) {
      console.error(`[advisorIndexer] list courses of tutor ${tutorId} failed:`, error);
    }
  }

  for (const courseId of courseIds) {
    try {
      const { chunks, tutorId } = await loadCourseChunks(courseId);
      await syncEntities('course', [{ key: courseId, chunks }]);
      if (tutorId) tutorIds.add(tutorId);
    } catch (error) {
      console.error(`[advisorIndexer] index course ${courseId} failed:`, error);
    }
  }

  for (const tutorId of tutorIds) {
    try {
      await indexEntity('tutor', tutorId);
    } catch (error) {
      console.error(`[advisorIndexer] index tutor ${tutorId} failed:`, error);
    }
  }
}

/** Chạy ngay các mục đang chờ (dùng cho test, hoặc khi tắt server). Không bao giờ ném lỗi. */
export function flushAdvisorIndexQueue(): Promise<void> {
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  flushChain = flushChain.then(runFlush).catch((error) => {
    console.error('[advisorIndexer] flush failed:', error);
  });
  return flushChain;
}

/** Chỉ dùng cho test: xóa hàng đợi và timer. */
export function resetAdvisorIndexQueue(): void {
  pendingItems.clear();
  if (debounceTimer) {
    clearTimeout(debounceTimer);
    debounceTimer = null;
  }
  flushChain = Promise.resolve();
}

// ---------------------------------------------------------------------------
// Đối soát toàn bộ (job định kỳ & script backfill)
// ---------------------------------------------------------------------------

export interface ReconcileSummary {
  courses: number;
  tutors: number;
  embedded: number;
  skipped: number;
  deleted: number;
  failed: number;
  policy_glossary_failed: boolean;
}

export type ReconcileProgress = (message: string) => void;

/**
 * So khớp toàn bộ chỉ mục với DB: index khóa/gia sư công khai còn thiếu hoặc lệch hash,
 * xóa chunk mồ côi, đồng bộ chính sách + từ điển. Chạy lại nhiều lần vẫn an toàn (idempotent).
 */
export async function reconcileAdvisorIndex(onProgress?: ReconcileProgress): Promise<ReconcileSummary> {
  const summary: ReconcileSummary = {
    courses: 0,
    tutors: 0,
    embedded: 0,
    skipped: 0,
    deleted: 0,
    failed: 0,
    policy_glossary_failed: false
  };
  const log = onProgress ?? (() => undefined);

  const addResult = (result: IndexEntityResult): void => {
    summary.embedded += result.embedded;
    summary.skipped += result.skipped;
    summary.deleted += result.deleted;
  };

  try {
    const staticTotals = await indexStaticDocs();
    summary.embedded += staticTotals.embedded;
    summary.skipped += staticTotals.skipped;
    summary.deleted += staticTotals.deleted;
    log(`Chính sách + từ điển: embed ${staticTotals.embedded}, giữ ${staticTotals.skipped}, xóa ${staticTotals.deleted}`);
  } catch (error) {
    summary.policy_glossary_failed = true;
    console.error('[advisorIndexer] index policy/glossary failed:', error);
  }

  const publicCourses = await prisma.course.findMany({
    where: { status: 'published', tutor: { verified_status: 'approved', user: { status: 'active' } } },
    select: { course_id: true }
  });
  const courseIds = publicCourses.map((course) => course.course_id);
  for (const [index, courseId] of courseIds.entries()) {
    try {
      addResult(await indexEntity('course', courseId));
      summary.courses += 1;
    } catch (error) {
      summary.failed += 1;
      console.error(`[advisorIndexer] reconcile course ${courseId} failed:`, error);
    }
    log(`Khóa học ${index + 1}/${courseIds.length}`);
  }
  for (const courseId of await catalogEmbeddingRepository.listOrphans('course', courseIds)) {
    summary.deleted += await catalogEmbeddingRepository.deleteByEntity('course', courseId);
  }

  const publicTutors = await prisma.tutorProfile.findMany({
    where: { verified_status: 'approved', user: { status: 'active' } },
    select: { tutor_id: true }
  });
  const tutorIds = publicTutors.map((tutor) => tutor.tutor_id);
  for (const [index, tutorId] of tutorIds.entries()) {
    try {
      addResult(await indexEntity('tutor', tutorId));
      summary.tutors += 1;
    } catch (error) {
      summary.failed += 1;
      console.error(`[advisorIndexer] reconcile tutor ${tutorId} failed:`, error);
    }
    log(`Gia sư ${index + 1}/${tutorIds.length}`);
  }
  for (const tutorId of await catalogEmbeddingRepository.listOrphans('tutor', tutorIds)) {
    summary.deleted += await catalogEmbeddingRepository.deleteByEntity('tutor', tutorId);
  }

  return summary;
}

export const advisorIndexer = {
  indexEntity,
  indexStaticDocs,
  markDirty,
  markTutorDirty,
  markUserDirty,
  flushAdvisorIndexQueue,
  reconcileAdvisorIndex
};

export default advisorIndexer;
