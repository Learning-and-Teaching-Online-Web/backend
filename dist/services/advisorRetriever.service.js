"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.advisorRetriever = void 0;
exports.clearQueryEmbeddingCache = clearQueryEmbeddingCache;
exports.hasSpecificNeed = hasSpecificNeed;
exports.buildSearchQueries = buildSearchQueries;
exports.fuseRankings = fuseRankings;
exports.groupByEntity = groupByEntity;
exports.computeBusinessScore = computeBusinessScore;
exports.scoreConfidence = scoreConfidence;
exports.fetchPublicCourseData = fetchPublicCourseData;
exports.fetchPublicCoursesByPrice = fetchPublicCoursesByPrice;
exports.fetchPublicPriceRange = fetchPublicPriceRange;
exports.loadSubjectFacets = loadSubjectFacets;
exports.dropWeakCandidates = dropWeakCandidates;
exports.retrieve = retrieve;
const advisorConfig_1 = require("../config/advisorConfig");
const env_1 = require("../config/env");
const prisma_1 = require("../config/prisma");
const advisorSearch_repository_1 = require("../repositories/advisorSearch.repository");
const advisorText_1 = require("../utils/advisorText");
const ai_service_1 = require("./ai.service");
const advisorPolicy_1 = require("./advisorPolicy");
// ---------------------------------------------------------------------------
// Danh sách trắng trường dữ liệu & điều kiện công khai
// ---------------------------------------------------------------------------
const PUBLIC_COURSE_WHERE = {
    status: 'published',
    tutor: { verified_status: 'approved', user: { status: 'active' } }
};
const PUBLIC_TUTOR_WHERE = {
    verified_status: 'approved',
    user: { status: 'active' }
};
const COURSE_RETRIEVAL_SELECT = {
    course_id: true,
    title: true,
    type: true,
    level: true,
    price: true,
    total_sessions: true,
    max_students: true,
    tutor_id: true,
    subject_relation: { select: { name: true } },
    tutor: { select: { full_name: true, rating: true } },
    schedules: { where: { status: 'upcoming' }, select: { booked_count: true, max_slot: true } }
};
const TUTOR_RETRIEVAL_SELECT = {
    tutor_id: true,
    full_name: true,
    avatar_url: true,
    university: true,
    major: true,
    rating: true,
    teaching_mode: true,
    grade_levels: true,
    // Chỉ dùng nội bộ để lọc gia sư theo môn (không đưa vào dữ liệu thẻ).
    courses: {
        where: { status: 'published' },
        select: { title: true, subject_relation: { select: { name: true } } }
    }
};
/** Loại thực thể cần tìm theo từng ý định; ý định không có trong bảng thì không cần truy hồi. */
const SEARCH_TYPES_BY_INTENT = {
    search_course: ['course'],
    refine: ['course'],
    find_tutor: ['tutor'],
    policy_faq: ['policy'],
    offline_guide: ['policy']
};
const MAX_QUERIES = 3;
const MAX_QUERY_CHARS = 200;
const FACET_SCAN_LIMIT = 1000;
// ---------------------------------------------------------------------------
// Embedding câu truy vấn (có bộ nhớ tạm)
// ---------------------------------------------------------------------------
const queryEmbeddingCache = new Map();
/** Chỉ dùng cho test. */
function clearQueryEmbeddingCache() {
    queryEmbeddingCache.clear();
}
async function embedQueries(queries) {
    const now = Date.now();
    const keyOf = (text) => (0, advisorText_1.buildEmbeddingCacheKey)({
        model: env_1.env.geminiEmbeddingModel,
        taskType: 'RETRIEVAL_QUERY',
        dimension: env_1.env.advisorEmbedDim,
        text
    });
    const vectors = queries.map((text) => {
        const hit = queryEmbeddingCache.get(keyOf(text));
        return hit && hit.expiresAt > now ? hit.vector : undefined;
    });
    const missingIndexes = vectors.flatMap((vector, index) => (vector ? [] : [index]));
    if (missingIndexes.length > 0) {
        const { vectors: fresh } = await (0, ai_service_1.embedTexts)(missingIndexes.map((index) => queries[index]), { taskType: 'RETRIEVAL_QUERY' });
        missingIndexes.forEach((queryIndex, position) => {
            const vector = fresh[position];
            vectors[queryIndex] = vector;
            queryEmbeddingCache.set(keyOf(queries[queryIndex]), {
                vector,
                expiresAt: now + advisorConfig_1.advisorConfig.embedCacheTtlMs
            });
        });
        while (queryEmbeddingCache.size > advisorConfig_1.advisorConfig.embedCacheMaxEntries) {
            const oldest = queryEmbeddingCache.keys().next().value;
            if (oldest === undefined)
                break;
            queryEmbeddingCache.delete(oldest);
        }
    }
    return vectors.filter((vector) => vector !== undefined);
}
// ---------------------------------------------------------------------------
// Hàm thuần: câu truy vấn, RRF, gộp thực thể, điểm nghiệp vụ, mức tự tin
// ---------------------------------------------------------------------------
/** Có ít nhất một thông tin cụ thể về nhu cầu học (không tính câu chào hay câu quá chung chung). */
function hasSpecificNeed(slots) {
    return Boolean(slots.subject ||
        slots.goal ||
        slots.grade_level ||
        slots.level ||
        slots.min_price !== undefined ||
        slots.max_price !== undefined ||
        slots.learning_mode !== 'any');
}
const GRADE_NUMBER_PATTERN = /(\d{1,2})/;
function gradeNumber(grade) {
    const digits = grade ? GRADE_NUMBER_PATTERN.exec(grade)?.[1] : undefined;
    return digits ? Number(digits) : null;
}
/** Lấy tối đa 3 câu truy vấn viết lại; nếu rỗng thì ghép từ các ô thông tin đã biết. */
function buildSearchQueries(intent) {
    const unique = new Set();
    for (const raw of intent.rewritten_queries) {
        const text = (0, advisorText_1.collapseWhitespace)(raw).slice(0, MAX_QUERY_CHARS);
        if (text)
            unique.add(text);
    }
    if (unique.size === 0) {
        const grade = gradeNumber(intent.slots.grade_level);
        const fallback = (0, advisorText_1.collapseWhitespace)([intent.slots.subject, grade ? `lớp ${grade}` : '', intent.slots.level, intent.slots.goal].filter(Boolean).join(' ')).slice(0, MAX_QUERY_CHARS);
        if (fallback)
            unique.add(fallback);
    }
    return [...unique].slice(0, MAX_QUERIES);
}
const chunkKey = (hit) => `${hit.entity_type}:${hit.entity_key}:${hit.chunk_index}`;
/** Reciprocal Rank Fusion trên mức chunk: điểm = Σ 1 / (k + hạng) qua các danh sách. */
function fuseRankings(lists, k = advisorConfig_1.advisorConfig.rrfK) {
    const scores = new Map();
    for (const list of lists) {
        list.forEach((hit, index) => {
            const key = chunkKey(hit);
            scores.set(key, (scores.get(key) ?? 0) + 1 / (k + index + 1));
        });
    }
    return scores;
}
/** Gộp chunk về từng thực thể (lấy điểm cao nhất), kèm độ tương đồng vector và điểm ký tự tốt nhất. */
function groupByEntity(fused, vectorLists, lexicalLists) {
    const entities = new Map();
    const entityOf = (type, key) => {
        const id = `${type}:${key}`;
        let entity = entities.get(id);
        if (!entity) {
            entity = { entity_type: type, entity_key: key, rrf: 0, similarity: 0, lexical: 0 };
            entities.set(id, entity);
        }
        return entity;
    };
    for (const [chunk, score] of fused) {
        const [type, key] = chunk.split(':');
        const entity = entityOf(type, key);
        entity.rrf = Math.max(entity.rrf, score);
    }
    for (const hit of vectorLists.flat()) {
        const entity = entityOf(hit.entity_type, hit.entity_key);
        entity.similarity = Math.max(entity.similarity, hit.score);
    }
    for (const hit of lexicalLists.flat()) {
        const entity = entityOf(hit.entity_type, hit.entity_key);
        entity.lexical = Math.max(entity.lexical, hit.score);
    }
    return [...entities.values()];
}
/** Điểm khớp nghiệp vụ 0–1. */
function computeBusinessScore(signals) {
    const weights = advisorConfig_1.advisorConfig.business;
    const reasons = [];
    let score = 0;
    if (signals.gradeMatch) {
        score += weights.gradeMatch;
        reasons.push('đúng khối lớp');
    }
    if (signals.withinBudget) {
        score += weights.withinBudget;
        reasons.push('trong ngân sách');
    }
    if (signals.rating !== null && signals.rating >= weights.highRatingThreshold) {
        score += weights.highRating;
        reasons.push('đánh giá cao');
    }
    else if (signals.rating !== null && signals.rating >= weights.goodRatingThreshold) {
        score += weights.goodRating;
        reasons.push('đánh giá tốt');
    }
    if (signals.hasSeats) {
        score += weights.hasSeats;
        reasons.push('còn chỗ');
    }
    const max = weights.gradeMatch + weights.withinBudget + weights.highRating + weights.hasSeats;
    return { score: Math.min(1, score / max), reasons };
}
const CONFIDENCE_ORDER = { LOW: 0, MEDIUM: 1, HIGH: 2 };
function higherLevel(a, b) {
    return CONFIDENCE_ORDER[a] >= CONFIDENCE_ORDER[b] ? a : b;
}
/**
 * Mức tự tin của kết quả truy hồi (khác với độ chắc chắn khi hiểu câu hỏi).
 * Dựa trên chunk khớp tốt nhất của các ứng viên còn lại sau khi nạp lại và lọc:
 *  - không có ứng viên ➜ LOW;
 *  - chỉ tìm theo ký tự (embedding lỗi) ➜ tối đa MEDIUM;
 *  - thiếu nhiều ô thông tin quan trọng ➜ tối đa MEDIUM.
 */
function scoreConfidence(params) {
    if (params.candidateCount === 0 || params.vagueRequest)
        return 'LOW';
    const thresholds = advisorConfig_1.advisorConfig.confidence;
    const fromVector = params.bestSimilarity >= thresholds.highSimilarity
        ? 'HIGH'
        : params.bestSimilarity >= thresholds.mediumSimilarity
            ? 'MEDIUM'
            : 'LOW';
    const fromLexical = params.bestLexical >= thresholds.lexicalHigh
        ? 'HIGH'
        : params.bestLexical >= thresholds.lexicalMedium
            ? 'MEDIUM'
            : 'LOW';
    let level = higherLevel(fromVector, fromLexical);
    if (params.degraded && level === 'HIGH')
        level = 'MEDIUM';
    if (params.missingSlotCount >= thresholds.missingSlotsCap && level === 'HIGH')
        level = 'MEDIUM';
    return level;
}
// ---------------------------------------------------------------------------
// Nạp lại từ DB + lọc cứng
// ---------------------------------------------------------------------------
function buildCourseWhere(slots, ids) {
    const where = { ...PUBLIC_COURSE_WHERE };
    if (Array.isArray(ids)) {
        where.course_id = { in: ids };
    }
    if (slots.learning_mode !== 'any') {
        where.type = slots.learning_mode;
    }
    const price = {};
    if (typeof slots.max_price === 'number')
        price.lte = slots.max_price;
    if (typeof slots.min_price === 'number')
        price.gte = slots.min_price;
    if (price.lte !== undefined || price.gte !== undefined) {
        where.price = price;
    }
    return where;
}
function buildTutorWhere(slots, ids) {
    const where = { ...PUBLIC_TUTOR_WHERE };
    if (Array.isArray(ids)) {
        where.tutor_id = { in: ids };
    }
    if (slots.grade_level) {
        where.grade_levels = { has: slots.grade_level };
    }
    if (slots.learning_mode === 'offline') {
        where.teaching_mode = { in: ['offline', 'both'] };
    }
    else if (slots.learning_mode === 'online' || slots.learning_mode === 'video') {
        where.teaching_mode = { in: ['online', 'both'] };
    }
    return where;
}
function toNumberOrNull(value) {
    if (value === null || value === undefined)
        return null;
    const number = Number(value);
    return Number.isFinite(number) ? number : null;
}
function hasOpenSeats(row) {
    // Khóa video và khóa chưa có lịch thì không bị giới hạn chỗ theo buổi.
    if (row.type !== 'online' || row.schedules.length === 0)
        return true;
    return row.schedules.some((schedule) => schedule.booked_count < schedule.max_slot);
}
function toCourseData(row) {
    const price = toNumberOrNull(row.price) ?? 0;
    return {
        course_id: row.course_id,
        title: row.title,
        course_type: row.type,
        level: row.level,
        subject: row.subject_relation?.name ?? null,
        price,
        is_free: price <= 0,
        total_sessions: row.total_sessions,
        max_students: row.max_students,
        tutor_id: row.tutor_id,
        tutor_name: row.tutor.full_name,
        rating: toNumberOrNull(row.tutor.rating),
        has_seats: hasOpenSeats(row)
    };
}
function toTutorData(row) {
    return {
        tutor_id: row.tutor_id,
        full_name: row.full_name,
        avatar_url: row.avatar_url,
        university: row.university,
        major: row.major,
        rating: toNumberOrNull(row.rating),
        teaching_mode: row.teaching_mode,
        grade_levels: [...row.grade_levels]
    };
}
function mentionsGrade(course, grade) {
    if (grade === null)
        return false;
    const text = (0, advisorText_1.normalizeVietnamese)(`${course.title} ${course.level ?? ''}`);
    return new RegExp(`\\blop\\s*${grade}\\b`).test(text);
}
/**
 * Nạp lại dữ liệu công khai của các khóa học theo id (chỉ khóa published của gia sư approved + active).
 * Dùng cho các công cụ nghiệp vụ cần số liệu mới nhất từ DB (VD: so sánh khóa).
 */
async function fetchPublicCourseData(ids) {
    if (ids.length === 0)
        return [];
    const rows = await prisma_1.prisma.course.findMany({
        where: { ...PUBLIC_COURSE_WHERE, course_id: { in: [...ids] } },
        select: COURSE_RETRIEVAL_SELECT
    });
    return rows.map(toCourseData);
}
/** Số dòng nạp thêm để ưu tiên khóa còn chỗ mà vẫn giữ thứ tự rẻ trước. */
const PRICE_LISTING_OVERFETCH = 4;
/**
 * [C4] Người dùng chỉ nêu khoảng giá (không môn/khối): lọc thẳng khóa công khai trong DB theo giá
 * (cùng điều kiện công khai + hình thức học như bước nạp lại), rẻ trước, khóa còn chỗ được ưu tiên.
 * Không có giới hạn giá nào ➜ trả rỗng, không truy vấn.
 */
async function fetchPublicCoursesByPrice(slots, limit) {
    if (typeof slots.min_price !== 'number' && typeof slots.max_price !== 'number')
        return [];
    const take = Math.max(1, Math.floor(limit));
    const rows = await prisma_1.prisma.course.findMany({
        where: buildCourseWhere(slots),
        select: COURSE_RETRIEVAL_SELECT,
        orderBy: [{ price: 'asc' }, { course_id: 'asc' }],
        take: take * PRICE_LISTING_OVERFETCH
    });
    const courses = rows.map(toCourseData);
    // Sắp xếp ổn định: khóa còn chỗ lên trước, trong mỗi nhóm vẫn giữ thứ tự giá tăng dần từ DB.
    return [...courses.filter((course) => course.has_seats), ...courses.filter((course) => !course.has_seats)].slice(0, take);
}
/** Khoảng giá thật của các khóa có phí đang công khai (VND); null nếu chưa có khóa nào. */
async function fetchPublicPriceRange() {
    const aggregate = await prisma_1.prisma.course.aggregate({
        where: { ...PUBLIC_COURSE_WHERE, price: { gt: 0 } },
        _min: { price: true },
        _max: { price: true }
    });
    const min = toNumberOrNull(aggregate._min.price);
    const max = toNumberOrNull(aggregate._max.price);
    return min !== null && max !== null ? { min, max } : null;
}
async function loadSubjectFacets() {
    const rows = await prisma_1.prisma.course.findMany({
        where: PUBLIC_COURSE_WHERE,
        select: { subject_relation: { select: { name: true } } },
        take: FACET_SCAN_LIMIT
    });
    const counts = new Map();
    for (const row of rows) {
        const name = row.subject_relation?.name?.trim();
        if (name)
            counts.set(name, (counts.get(name) ?? 0) + 1);
    }
    return [...counts.entries()]
        .map(([subject, course_count]) => ({ subject, course_count }))
        .sort((a, b) => b.course_count - a.course_count || a.subject.localeCompare(b.subject))
        .slice(0, advisorConfig_1.advisorConfig.maxFacets);
}
/**
 * Loại ứng viên khớp yếu đi kèm: khi đã có kết quả khớp tốt (theo vector), chỉ giữ các ứng viên
 * có độ tương đồng gần với kết quả tốt nhất hoặc khớp mạnh theo ký tự. Không áp dụng khi không có điểm vector.
 */
function dropWeakCandidates(candidates) {
    const best = Math.max(0, ...candidates.map((candidate) => candidate.similarity));
    if (best <= 0)
        return [...candidates];
    const { relativeSimilarityMargin, confidence } = advisorConfig_1.advisorConfig;
    return candidates.filter((candidate) => candidate.similarity >= best - relativeSimilarityMargin || candidate.lexical_score >= confidence.lexicalMedium);
}
// ---------------------------------------------------------------------------
// Truy hồi chính
// ---------------------------------------------------------------------------
async function safeFacets() {
    try {
        return await loadSubjectFacets();
    }
    catch (error) {
        console.error('[advisorRetriever] load facets failed:', error);
        return [];
    }
}
async function retrieve(intent, rawMessage) {
    const requestedTutorName = rawMessage ? (0, advisorText_1.extractRequestedTutorName)(rawMessage) : null;
    const effectiveIntent = requestedTutorName
        ? { ...intent, intent: 'find_tutor' }
        : intent;
    const entityTypes = SEARCH_TYPES_BY_INTENT[effectiveIntent.intent];
    const missingSlots = [...effectiveIntent.missing_slots];
    const empty = { candidates: [], policies: [], confidence: 'LOW', missing_slots: missingSlots };
    if (!entityTypes) {
        return empty;
    }
    const searchesCatalog = entityTypes.includes('course') || entityTypes.includes('tutor');
    const queries = buildSearchQueries(effectiveIntent);
    if (queries.length === 0 && !requestedTutorName) {
        return searchesCatalog ? { ...empty, facets: await safeFacets() } : empty;
    }
    const filters = { entityTypes };
    const { vectorTopK, lexicalTopK, lexicalMinScore } = advisorConfig_1.advisorConfig;
    // 1. Tìm vector (có thể lỗi ➜ hạ cấp) và tìm theo ký tự song song.
    let degraded = false;
    const searchQueries = queries.length > 0 ? queries : [requestedTutorName];
    const vectorTask = (async () => {
        try {
            const vectors = await embedQueries(searchQueries);
            return await Promise.all(vectors.map((vector) => advisorSearch_repository_1.advisorSearchRepository.vectorSearch(vector, filters, vectorTopK)));
        }
        catch (error) {
            degraded = true;
            console.error('[advisorRetriever] vector search failed, falling back to lexical only:', error);
            return [];
        }
    })();
    const lexicalTask = Promise.all(searchQueries.map((query) => advisorSearch_repository_1.advisorSearchRepository.lexicalSearch(query, filters, lexicalTopK, lexicalMinScore))).catch((error) => {
        console.error('[advisorRetriever] lexical search failed:', error);
        return [];
    });
    const [vectorLists, lexicalLists] = await Promise.all([vectorTask, lexicalTask]);
    // 2. RRF ➜ gộp chunk về thực thể.
    const entities = groupByEntity(fuseRankings([...vectorLists, ...lexicalLists]), vectorLists, lexicalLists);
    // 3. Chính sách: không cần nạp lại DB, chỉ nhận id hợp lệ.
    const policyIds = new Set(advisorPolicy_1.ADVISOR_POLICY_IDS);
    const policies = entities
        .filter((entity) => entity.entity_type === 'policy' && policyIds.has(entity.entity_key))
        .sort((a, b) => b.rrf - a.rrf)
        .slice(0, advisorConfig_1.advisorConfig.maxPolicies)
        .map((entity) => ({ policy_id: entity.entity_key, score: entity.rrf }));
    // 4. Nạp lại khóa học / gia sư từ DB với bộ lọc công khai + lọc cứng (chỉ mục có thể đã cũ).
    const courseEntities = entities.filter((entity) => entity.entity_type === 'course');
    const tutorEntities = entities.filter((entity) => entity.entity_type === 'tutor');
    const [courseRows, tutorRows] = await Promise.all([
        courseEntities.length > 0
            ? prisma_1.prisma.course.findMany({
                where: buildCourseWhere(effectiveIntent.slots, courseEntities.map((entity) => entity.entity_key)),
                select: COURSE_RETRIEVAL_SELECT
            })
            : Promise.resolve([]),
        requestedTutorName
            ? prisma_1.prisma.tutorProfile.findMany({
                where: buildTutorWhere(effectiveIntent.slots),
                select: TUTOR_RETRIEVAL_SELECT
            })
            : tutorEntities.length > 0
                ? prisma_1.prisma.tutorProfile.findMany({
                    where: buildTutorWhere(effectiveIntent.slots, tutorEntities.map((entity) => entity.entity_key)),
                    select: TUTOR_RETRIEVAL_SELECT
                })
                : Promise.resolve([])
    ]);
    if (requestedTutorName) {
        const matchedTutors = tutorRows
            .map(toTutorData)
            .filter((tutor) => (0, advisorText_1.matchesNormalizedTokens)(tutor.full_name, requestedTutorName));
        if (matchedTutors.length === 0) {
            return {
                candidates: [],
                policies: [],
                confidence: 'LOW',
                missing_slots: missingSlots,
                ...(degraded ? { degraded: 'lexical_only' } : {}),
                facets: await safeFacets(),
                unmatchedRequestedTutorName: requestedTutorName
            };
        }
        const nameCandidates = matchedTutors.slice(0, advisorConfig_1.advisorConfig.maxCandidates).map((tutor) => {
            const business = computeBusinessScore({
                gradeMatch: Boolean(effectiveIntent.slots.grade_level),
                withinBudget: false,
                rating: tutor.rating,
                hasSeats: true
            });
            return {
                kind: 'tutor',
                tutor,
                score: 0.9 + business.score * 0.1,
                similarity: 0.9,
                lexical_score: 1,
                reasons: ['khớp tên gia sư', ...business.reasons]
            };
        });
        return {
            candidates: nameCandidates,
            policies: [],
            confidence: 'HIGH',
            missing_slots: missingSlots
        };
    }
    const courseById = new Map(courseRows.map((row) => [row.course_id, toCourseData(row)]));
    const tutorById = new Map(tutorRows.map((row) => [row.tutor_id, toTutorData(row)]));
    // Môn của gia sư: ngành học + môn/tên các khóa đang công khai (giống nội dung chỉ mục gia sư).
    const tutorSubjectText = new Map(tutorRows.map((row) => {
        const courses = row.courses ?? [];
        return [
            row.tutor_id,
            {
                subjects: courses.map((course) => course.subject_relation?.name ?? '').filter(Boolean).join(' '),
                titles: [row.major ?? '', ...courses.map((course) => course.title)].filter(Boolean).join(' ')
            }
        ];
    }));
    const tutorMatchesRequestedSubject = (tutorId, requested) => {
        const text = tutorSubjectText.get(tutorId);
        return Boolean(text) && (0, advisorText_1.courseMatchesRequestedSubject)(text.titles, text.subjects, requested);
    };
    // 5. Chấm điểm: relevance (RRF chuẩn hóa) + điểm nghiệp vụ.
    const survivingRrf = entities
        .filter((entity) => entity.entity_type === 'course' ? courseById.has(entity.entity_key) : tutorById.has(entity.entity_key))
        .map((entity) => entity.rrf);
    const maxRrf = Math.max(...survivingRrf, 0);
    const grade = gradeNumber(effectiveIntent.slots.grade_level);
    const maxPrice = effectiveIntent.slots.max_price;
    const { relevanceWeight, businessWeight } = advisorConfig_1.advisorConfig;
    const candidates = [];
    for (const entity of entities) {
        const relevance = maxRrf > 0 ? entity.rrf / maxRrf : 0;
        if (entity.entity_type === 'course') {
            const course = courseById.get(entity.entity_key);
            if (!course)
                continue;
            const business = computeBusinessScore({
                gradeMatch: mentionsGrade(course, grade),
                withinBudget: typeof maxPrice === 'number' && course.price <= maxPrice,
                rating: course.rating,
                hasSeats: course.has_seats
            });
            candidates.push({
                kind: 'course',
                course,
                score: relevance * relevanceWeight + business.score * businessWeight,
                similarity: entity.similarity,
                lexical_score: entity.lexical,
                reasons: business.reasons
            });
        }
        else if (entity.entity_type === 'tutor') {
            const tutor = tutorById.get(entity.entity_key);
            if (!tutor)
                continue;
            const business = computeBusinessScore({
                gradeMatch: Boolean(effectiveIntent.slots.grade_level),
                withinBudget: false,
                rating: tutor.rating,
                hasSeats: true
            });
            candidates.push({
                kind: 'tutor',
                tutor,
                score: relevance * relevanceWeight + business.score * businessWeight,
                similarity: entity.similarity,
                lexical_score: entity.lexical,
                reasons: business.reasons
            });
        }
    }
    candidates.sort((a, b) => b.score - a.score);
    let filtered = dropWeakCandidates(candidates);
    // Lọc độ liên quan môn học nếu người dùng nêu rõ môn (loại thẻ khóa học / gia sư lạc môn).
    const requestedSubject = effectiveIntent.slots.subject?.trim();
    if (requestedSubject) {
        const subjectMatched = filtered.filter((item) => item.kind === 'course'
            ? (0, advisorText_1.courseMatchesRequestedSubject)(item.course.title, item.course.subject, requestedSubject)
            : tutorMatchesRequestedSubject(item.tutor.tutor_id, requestedSubject));
        if (subjectMatched.length > 0) {
            filtered = subjectMatched;
        }
        else {
            filtered = filtered.filter((item) => item.similarity >= advisorConfig_1.advisorConfig.confidence.highSimilarity ||
                item.lexical_score >= advisorConfig_1.advisorConfig.confidence.lexicalMedium);
        }
    }
    const top = filtered.slice(0, advisorConfig_1.advisorConfig.maxCandidates);
    // 6. Mức tự tin: theo chunk khớp tốt nhất của các ứng viên còn lại, hoặc chính sách khớp nhất.
    const catalogResult = searchesCatalog;
    const bestSimilarity = catalogResult
        ? Math.max(0, ...top.map((candidate) => candidate.similarity))
        : Math.max(0, ...entities.filter((e) => e.entity_type === 'policy').map((e) => e.similarity));
    const bestLexical = catalogResult
        ? Math.max(0, ...top.map((candidate) => candidate.lexical_score))
        : Math.max(0, ...entities.filter((e) => e.entity_type === 'policy').map((e) => e.lexical));
    const confidence = scoreConfidence({
        bestSimilarity,
        bestLexical,
        candidateCount: catalogResult ? top.length : policies.length,
        missingSlotCount: missingSlots.length,
        degraded,
        vagueRequest: catalogResult && !hasSpecificNeed(effectiveIntent.slots)
    });
    const result = { candidates: top, policies, confidence, missing_slots: missingSlots };
    if (degraded)
        result.degraded = 'lexical_only';
    if (catalogResult && top.length === 0)
        result.facets = await safeFacets();
    return result;
}
exports.advisorRetriever = { retrieve };
exports.default = exports.advisorRetriever;
