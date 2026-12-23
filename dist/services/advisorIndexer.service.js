"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.advisorIndexer = exports.DEBOUNCE_MS = void 0;
exports.syncEntities = syncEntities;
exports.indexEntity = indexEntity;
exports.indexStaticDocs = indexStaticDocs;
exports.scheduleStaticDocsReindex = scheduleStaticDocsReindex;
exports.markDirty = markDirty;
exports.markTutorDirty = markTutorDirty;
exports.markUserDirty = markUserDirty;
exports.flushAdvisorIndexQueue = flushAdvisorIndexQueue;
exports.resetAdvisorIndexQueue = resetAdvisorIndexQueue;
exports.reconcileAdvisorIndex = reconcileAdvisorIndex;
const env_1 = require("../config/env");
const prisma_1 = require("../config/prisma");
const catalogEmbedding_repository_1 = require("../repositories/catalogEmbedding.repository");
const ai_service_1 = require("./ai.service");
const advisorGlossary_1 = require("./advisorGlossary");
const advisorIndexDocs_1 = require("./advisorIndexDocs");
const advisorPolicy_1 = require("./advisorPolicy");
const systemConfig_service_1 = require("./systemConfig.service");
/**
 * Indexer cho Chatbox AI tư vấn [BE-ADV-04]: dựng chunk ➜ so hash ➜ chỉ embed phần mới/đổi ➜ upsert ➜ xóa phần thừa.
 *
 * markDirty*() chỉ đưa vào hàng đợi trong bộ nhớ (gộp trùng, debounce) và chạy nền:
 * mọi lỗi chỉ được log, không bao giờ làm hỏng API gốc. Job đối soát (advisorReindex.job) sẽ làm bù.
 */
exports.DEBOUNCE_MS = 2000;
function emptyResult(type, key) {
    return { entity_type: type, entity_key: key, embedded: 0, skipped: 0, deleted: 0 };
}
// ---------------------------------------------------------------------------
// Đồng bộ chunk của các thực thể cùng loại (embed theo lô)
// ---------------------------------------------------------------------------
/**
 * Đồng bộ chunk của nhiều thực thể cùng loại: chỉ embed chunk mới/đổi (gộp thành 1 lượt gọi embedTexts),
 * rồi upsert và xóa chunk thừa. Nếu embedding lỗi thì ném lỗi và chưa ghi gì.
 */
async function syncEntities(type, entities) {
    const results = new Map();
    const pending = [];
    for (const entity of entities) {
        const result = emptyResult(type, entity.key);
        results.set(entity.key, result);
        const stored = new Map((await catalogEmbedding_repository_1.catalogEmbeddingRepository.findHashesByEntity(type, entity.key)).map((row) => [row.chunk_index, row]));
        for (const chunk of entity.chunks) {
            const current = stored.get(chunk.chunk_index);
            const upToDate = current !== undefined &&
                current.content_hash === chunk.content_hash &&
                current.has_embedding &&
                current.embedding_model === env_1.env.geminiEmbeddingModel;
            if (upToDate) {
                result.skipped += 1;
            }
            else {
                pending.push({ key: entity.key, chunk });
            }
        }
    }
    if (pending.length > 0) {
        const { vectors, model } = await (0, ai_service_1.embedTexts)(pending.map((item) => item.chunk.content), { taskType: 'RETRIEVAL_DOCUMENT' });
        for (let i = 0; i < pending.length; i += 1) {
            const { key, chunk } = pending[i];
            await catalogEmbedding_repository_1.catalogEmbeddingRepository.upsertChunk({
                entity_type: type,
                entity_key: key,
                chunk_index: chunk.chunk_index,
                content: chunk.content,
                content_hash: chunk.content_hash,
                embedding: vectors[i],
                embedding_model: model
            });
            const result = results.get(key);
            if (result)
                result.embedded += 1;
        }
    }
    for (const entity of entities) {
        const result = results.get(entity.key);
        if (!result)
            continue;
        result.deleted +=
            entity.chunks.length === 0
                ? await catalogEmbedding_repository_1.catalogEmbeddingRepository.deleteByEntity(type, entity.key)
                : await catalogEmbedding_repository_1.catalogEmbeddingRepository.deleteChunksNotIn(type, entity.key, entity.chunks.map((chunk) => chunk.chunk_index));
    }
    return entities.map((entity) => results.get(entity.key) ?? emptyResult(type, entity.key));
}
// ---------------------------------------------------------------------------
// Lập chỉ mục từng thực thể
// ---------------------------------------------------------------------------
async function loadCourseChunks(courseId) {
    const course = await prisma_1.prisma.course.findUnique({
        where: { course_id: courseId },
        select: { ...advisorIndexDocs_1.COURSE_INDEX_SELECT, tutor_id: true }
    });
    if (!course) {
        return { chunks: [], tutorId: null };
    }
    return { chunks: (0, advisorIndexDocs_1.buildCourseDocs)((0, advisorIndexDocs_1.toCourseIndexSource)(course)), tutorId: course.tutor_id };
}
async function loadTutorChunks(tutorId) {
    const tutor = await prisma_1.prisma.tutorProfile.findUnique({
        where: { tutor_id: tutorId },
        select: advisorIndexDocs_1.TUTOR_INDEX_SELECT
    });
    return tutor ? (0, advisorIndexDocs_1.buildTutorDocs)((0, advisorIndexDocs_1.toTutorIndexSource)(tutor)) : [];
}
/**
 * Lập chỉ mục lại 1 khóa học hoặc 1 gia sư.
 * Không còn công khai (draft/hidden/archived, gia sư bị từ chối/khóa, hoặc không tồn tại) ➜ xóa khỏi chỉ mục.
 */
async function indexEntity(type, id) {
    const chunks = type === 'course' ? (await loadCourseChunks(id)).chunks : await loadTutorChunks(id);
    const [result] = await syncEntities(type, [{ key: id, chunks }]);
    return result;
}
/** Đồng bộ chính sách và từ điển; xóa mục không còn trong mã nguồn. Trả về tổng số chunk embed / xóa. */
async function indexStaticDocs() {
    const policy = await (0, systemConfig_service_1.getPolicySettings)();
    const groups = [
        { type: 'policy', chunks: (0, advisorPolicy_1.buildPolicyDocs)(policy) },
        { type: 'glossary', chunks: (0, advisorGlossary_1.buildGlossaryDocs)() }
    ];
    const total = { embedded: 0, skipped: 0, deleted: 0 };
    for (const group of groups) {
        const entities = group.chunks.map((chunk) => ({ key: chunk.entity_key, chunks: [chunk] }));
        const results = await syncEntities(group.type, entities);
        for (const result of results) {
            total.embedded += result.embedded;
            total.skipped += result.skipped;
            total.deleted += result.deleted;
        }
        const orphans = await catalogEmbedding_repository_1.catalogEmbeddingRepository.listOrphans(group.type, entities.map((entity) => entity.key));
        for (const key of orphans) {
            total.deleted += await catalogEmbedding_repository_1.catalogEmbeddingRepository.deleteByEntity(group.type, key);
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
function scheduleStaticDocsReindex() {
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
        }
        catch (error) {
            console.error('[advisorIndexer] scheduleStaticDocsReindex failed:', error);
        }
        finally {
            staticReindexRunning = false;
        }
    })();
}
const pendingItems = new Map();
let debounceTimer = null;
let flushChain = Promise.resolve();
function enqueue(kind, id) {
    try {
        if (!id)
            return;
        pendingItems.set(`${kind}:${id}`, { kind, id });
        if (debounceTimer)
            clearTimeout(debounceTimer);
        debounceTimer = setTimeout(() => {
            debounceTimer = null;
            void flushAdvisorIndexQueue();
        }, exports.DEBOUNCE_MS);
        debounceTimer.unref?.();
    }
    catch (error) {
        console.error('[advisorIndexer] enqueue failed:', error);
    }
}
/** Khóa học / gia sư vừa đổi. Khóa học đổi sẽ kéo theo cập nhật hồ sơ gia sư của khóa đó. */
function markDirty(type, id) {
    enqueue(type, id);
}
/** Hồ sơ gia sư đổi trạng thái công khai ➜ cập nhật gia sư và toàn bộ khóa học của họ. */
function markTutorDirty(tutorId, options = {}) {
    enqueue(options.includeCourses ? 'tutor_with_courses' : 'tutor', tutorId);
}
/** Tài khoản người dùng đổi trạng thái (active/blocked...) ➜ nếu là gia sư thì cập nhật như markTutorDirty. */
function markUserDirty(userId) {
    enqueue('user', userId);
}
async function runFlush() {
    const items = [...pendingItems.values()];
    pendingItems.clear();
    if (items.length === 0)
        return;
    const courseIds = new Set();
    const tutorIds = new Set();
    const cascadeTutorIds = new Set();
    for (const item of items) {
        if (item.kind === 'course')
            courseIds.add(item.id);
        else if (item.kind === 'tutor')
            tutorIds.add(item.id);
        else if (item.kind === 'tutor_with_courses')
            cascadeTutorIds.add(item.id);
        else {
            try {
                const profile = await prisma_1.prisma.tutorProfile.findUnique({
                    where: { user_id: item.id },
                    select: { tutor_id: true }
                });
                if (profile)
                    cascadeTutorIds.add(profile.tutor_id);
            }
            catch (error) {
                console.error(`[advisorIndexer] resolve user ${item.id} failed:`, error);
            }
        }
    }
    for (const tutorId of cascadeTutorIds) {
        tutorIds.add(tutorId);
        try {
            const courses = await prisma_1.prisma.course.findMany({ where: { tutor_id: tutorId }, select: { course_id: true } });
            courses.forEach((course) => courseIds.add(course.course_id));
        }
        catch (error) {
            console.error(`[advisorIndexer] list courses of tutor ${tutorId} failed:`, error);
        }
    }
    for (const courseId of courseIds) {
        try {
            const { chunks, tutorId } = await loadCourseChunks(courseId);
            await syncEntities('course', [{ key: courseId, chunks }]);
            if (tutorId)
                tutorIds.add(tutorId);
        }
        catch (error) {
            console.error(`[advisorIndexer] index course ${courseId} failed:`, error);
        }
    }
    for (const tutorId of tutorIds) {
        try {
            await indexEntity('tutor', tutorId);
        }
        catch (error) {
            console.error(`[advisorIndexer] index tutor ${tutorId} failed:`, error);
        }
    }
}
/** Chạy ngay các mục đang chờ (dùng cho test, hoặc khi tắt server). Không bao giờ ném lỗi. */
function flushAdvisorIndexQueue() {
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
function resetAdvisorIndexQueue() {
    pendingItems.clear();
    if (debounceTimer) {
        clearTimeout(debounceTimer);
        debounceTimer = null;
    }
    flushChain = Promise.resolve();
}
/**
 * So khớp toàn bộ chỉ mục với DB: index khóa/gia sư công khai còn thiếu hoặc lệch hash,
 * xóa chunk mồ côi, đồng bộ chính sách + từ điển. Chạy lại nhiều lần vẫn an toàn (idempotent).
 */
async function reconcileAdvisorIndex(onProgress) {
    const summary = {
        courses: 0,
        tutors: 0,
        embedded: 0,
        skipped: 0,
        deleted: 0,
        failed: 0,
        policy_glossary_failed: false
    };
    const log = onProgress ?? (() => undefined);
    const addResult = (result) => {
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
    }
    catch (error) {
        summary.policy_glossary_failed = true;
        console.error('[advisorIndexer] index policy/glossary failed:', error);
    }
    const publicCourses = await prisma_1.prisma.course.findMany({
        where: { status: 'published', tutor: { verified_status: 'approved', user: { status: 'active' } } },
        select: { course_id: true }
    });
    const courseIds = publicCourses.map((course) => course.course_id);
    for (const [index, courseId] of courseIds.entries()) {
        try {
            addResult(await indexEntity('course', courseId));
            summary.courses += 1;
        }
        catch (error) {
            summary.failed += 1;
            console.error(`[advisorIndexer] reconcile course ${courseId} failed:`, error);
        }
        log(`Khóa học ${index + 1}/${courseIds.length}`);
    }
    for (const courseId of await catalogEmbedding_repository_1.catalogEmbeddingRepository.listOrphans('course', courseIds)) {
        summary.deleted += await catalogEmbedding_repository_1.catalogEmbeddingRepository.deleteByEntity('course', courseId);
    }
    const publicTutors = await prisma_1.prisma.tutorProfile.findMany({
        where: { verified_status: 'approved', user: { status: 'active' } },
        select: { tutor_id: true }
    });
    const tutorIds = publicTutors.map((tutor) => tutor.tutor_id);
    for (const [index, tutorId] of tutorIds.entries()) {
        try {
            addResult(await indexEntity('tutor', tutorId));
            summary.tutors += 1;
        }
        catch (error) {
            summary.failed += 1;
            console.error(`[advisorIndexer] reconcile tutor ${tutorId} failed:`, error);
        }
        log(`Gia sư ${index + 1}/${tutorIds.length}`);
    }
    for (const tutorId of await catalogEmbedding_repository_1.catalogEmbeddingRepository.listOrphans('tutor', tutorIds)) {
        summary.deleted += await catalogEmbedding_repository_1.catalogEmbeddingRepository.deleteByEntity('tutor', tutorId);
    }
    return summary;
}
exports.advisorIndexer = {
    indexEntity,
    indexStaticDocs,
    markDirty,
    markTutorDirty,
    markUserDirty,
    flushAdvisorIndexQueue,
    reconcileAdvisorIndex
};
exports.default = exports.advisorIndexer;
