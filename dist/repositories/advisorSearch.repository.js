"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.advisorSearchRepository = void 0;
const prisma_1 = require("../config/prisma");
const advisorText_1 = require("../utils/advisorText");
const vector_util_1 = require("../utils/vector.util");
function toHits(rows) {
    return rows.map((row) => ({
        entity_type: row.entity_type,
        entity_key: row.entity_key,
        chunk_index: Number(row.chunk_index),
        score: Number(row.score ?? 0)
    }));
}
exports.advisorSearchRepository = {
    /** Tìm theo ngữ nghĩa: sắp xếp theo khoảng cách cosine (<=>) tăng dần, dùng chỉ mục HNSW. */
    async vectorSearch(vector, filters, k) {
        if (vector.length === 0 || filters.entityTypes.length === 0 || k <= 0) {
            return [];
        }
        const literal = (0, vector_util_1.toVectorLiteral)(vector);
        const types = [...filters.entityTypes];
        const rows = await prisma_1.prisma.$queryRaw `
      SELECT entity_type::text AS entity_type, entity_key, chunk_index,
             1 - (embedding <=> ${literal}::vector) AS score
      FROM catalog_embeddings
      WHERE embedding IS NOT NULL
        AND entity_type::text = ANY(${types}::text[])
      ORDER BY embedding <=> ${literal}::vector
      LIMIT ${k}
    `;
        return toHits(rows);
    },
    /**
     * Tìm theo từ khóa hoàn chỉnh (PostgreSQL Full-Text `simple` + trọng số giữ dấu):
     *  - Tách từ theo ranh giới từ nên "hóa" KHÔNG bao giờ khớp nhầm bên trong "khóa".
     *  - Lọc stop-word ("khóa học", "tìm", "môn"...) trước khi tìm và ưu tiên khớp có dấu.
     */
    async lexicalSearch(query, filters, k, minScore) {
        const cleaned = (0, advisorText_1.extractLexicalKeywords)(query);
        if (!cleaned || filters.entityTypes.length === 0 || k <= 0) {
            return [];
        }
        const accentedTokens = Array.from(new Set(cleaned
            .toLowerCase()
            .split(/\s+/)
            .map((t) => t.trim())
            .filter(Boolean)));
        const unaccentTokens = Array.from(new Set((0, advisorText_1.normalizeVietnamese)(cleaned)
            .split(/\s+/)
            .map((t) => t.trim())
            .filter(Boolean)));
        if (unaccentTokens.length === 0) {
            return [];
        }
        const types = [...filters.entityTypes];
        const unaccentCount = unaccentTokens.length;
        const accentedCount = Math.max(1, accentedTokens.length);
        const rows = await prisma_1.prisma.$queryRaw `
      WITH scored AS (
        SELECT
          entity_type::text AS entity_type,
          entity_key,
          chunk_index,
          (
            (
              SELECT COUNT(*)::float
              FROM unnest(${unaccentTokens}::text[]) AS t(tok)
              WHERE to_tsvector('simple', unaccent(content)) @@ plainto_tsquery('simple', t.tok)
            ) / ${unaccentCount}::float * 0.80
            +
            (
              SELECT COUNT(*)::float
              FROM unnest(${accentedTokens}::text[]) AS t(tok)
              WHERE to_tsvector('simple', content) @@ plainto_tsquery('simple', t.tok)
            ) / ${accentedCount}::float * 0.20
          ) AS score
        FROM catalog_embeddings
        WHERE entity_type::text = ANY(${types}::text[])
      )
      SELECT entity_type, entity_key, chunk_index, score
      FROM scored
      WHERE score >= ${minScore}
      ORDER BY score DESC
      LIMIT ${k}
    `;
        return toHits(rows);
    }
};
exports.default = exports.advisorSearchRepository;
