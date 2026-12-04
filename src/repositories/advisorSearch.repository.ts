import { prisma } from '../config/prisma';
import type { AdvisorIndexEntityType } from '../types/advisor.types';
import { toVectorLiteral } from '../utils/vector.util';

/**
 * Truy vấn tìm kiếm trên catalog_embeddings [BE-ADV-05].
 * Chỉ trả về entity_type, entity_key, chunk_index, score — không bao giờ trả nội dung hay dữ liệu khác.
 * Mọi giá trị đều đi qua tham số hóa của Prisma, không nối chuỗi vào SQL.
 */

export interface SearchHit {
  entity_type: AdvisorIndexEntityType;
  entity_key: string;
  chunk_index: number;
  /** Vector: độ tương đồng cosine (0–1). Lexical: word_similarity của pg_trgm (0–1). */
  score: number;
}

export interface SearchFilters {
  entityTypes: readonly AdvisorIndexEntityType[];
}

interface SearchRow {
  entity_type: AdvisorIndexEntityType;
  entity_key: string;
  chunk_index: number;
  score: number | string | null;
}

function toHits(rows: readonly SearchRow[]): SearchHit[] {
  return rows.map((row) => ({
    entity_type: row.entity_type,
    entity_key: row.entity_key,
    chunk_index: Number(row.chunk_index),
    score: Number(row.score ?? 0)
  }));
}

export const advisorSearchRepository = {
  /** Tìm theo ngữ nghĩa: sắp xếp theo khoảng cách cosine (<=>) tăng dần, dùng chỉ mục HNSW. */
  async vectorSearch(vector: readonly number[], filters: SearchFilters, k: number): Promise<SearchHit[]> {
    if (vector.length === 0 || filters.entityTypes.length === 0 || k <= 0) {
      return [];
    }
    const literal = toVectorLiteral(vector);
    const types = [...filters.entityTypes];
    const rows = await prisma.$queryRaw<SearchRow[]>`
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
   * Tìm theo ký tự (pg_trgm) không phân biệt dấu: bắt tốt tên riêng, từ khóa hiếm mà vector bỏ sót.
   * Dùng word_similarity vì câu truy vấn ngắn còn chunk thì dài.
   */
  async lexicalSearch(
    query: string,
    filters: SearchFilters,
    k: number,
    minScore: number
  ): Promise<SearchHit[]> {
    const text = query.trim();
    if (!text || filters.entityTypes.length === 0 || k <= 0) {
      return [];
    }
    const types = [...filters.entityTypes];
    const rows = await prisma.$queryRaw<SearchRow[]>`
      SELECT entity_type::text AS entity_type, entity_key, chunk_index,
             word_similarity(unaccent(${text}), unaccent(content)) AS score
      FROM catalog_embeddings
      WHERE entity_type::text = ANY(${types}::text[])
        AND word_similarity(unaccent(${text}), unaccent(content)) >= ${minScore}
      ORDER BY score DESC
      LIMIT ${k}
    `;
    return toHits(rows);
  }
};

export default advisorSearchRepository;
