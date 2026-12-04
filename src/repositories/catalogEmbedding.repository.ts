import { prisma } from '../config/prisma';
import type { AdvisorIndexEntityType } from '../types/advisor.types';
import { toVectorLiteral } from '../utils/vector.util';

/**
 * Truy cập bảng catalog_embeddings [BE-ADV-04].
 * Cột vector không được Prisma hỗ trợ nên ghi bằng $executeRaw; mọi giá trị đều đi qua tham số hóa.
 */

export interface UpsertChunkInput {
  entity_type: AdvisorIndexEntityType;
  entity_key: string;
  chunk_index: number;
  content: string;
  content_hash: string;
  embedding: readonly number[];
  embedding_model: string;
}

export interface StoredChunkInfo {
  chunk_index: number;
  content_hash: string;
  embedding_model: string | null;
  has_embedding: boolean;
}

interface StoredChunkRow {
  chunk_index: number;
  content_hash: string;
  embedding_model: string | null;
  has_embedding: boolean;
}

export const catalogEmbeddingRepository = {
  /** Thêm mới hoặc cập nhật 1 chunk theo (entity_type, entity_key, chunk_index). */
  async upsertChunk(input: UpsertChunkInput): Promise<void> {
    const vector = toVectorLiteral(input.embedding);
    await prisma.$executeRaw`
      INSERT INTO catalog_embeddings
        (entity_type, entity_key, chunk_index, content, content_hash, embedding, embedding_model, created_at, updated_at)
      VALUES
        (${input.entity_type}::"CatalogEntityType", ${input.entity_key}, ${input.chunk_index}, ${input.content},
         ${input.content_hash}, ${vector}::vector, ${input.embedding_model}, now(), now())
      ON CONFLICT (entity_type, entity_key, chunk_index) DO UPDATE SET
        content = EXCLUDED.content,
        content_hash = EXCLUDED.content_hash,
        embedding = EXCLUDED.embedding,
        embedding_model = EXCLUDED.embedding_model,
        updated_at = now()
    `;
  },

  /** Xóa mọi chunk của 1 thực thể. Trả về số dòng đã xóa. */
  async deleteByEntity(entityType: AdvisorIndexEntityType, entityKey: string): Promise<number> {
    const result = await prisma.catalogEmbedding.deleteMany({
      where: { entity_type: entityType, entity_key: entityKey }
    });
    return result.count;
  },

  /** Xóa các chunk thừa (chunk_index không còn trong danh sách giữ lại). */
  async deleteChunksNotIn(
    entityType: AdvisorIndexEntityType,
    entityKey: string,
    keepChunkIndexes: readonly number[]
  ): Promise<number> {
    const result = await prisma.catalogEmbedding.deleteMany({
      where: {
        entity_type: entityType,
        entity_key: entityKey,
        chunk_index: { notIn: [...keepChunkIndexes] }
      }
    });
    return result.count;
  },

  /** Hash, model và trạng thái vector của các chunk đang lưu, để quyết định chunk nào cần embed lại. */
  async findHashesByEntity(entityType: AdvisorIndexEntityType, entityKey: string): Promise<StoredChunkInfo[]> {
    const rows = await prisma.$queryRaw<StoredChunkRow[]>`
      SELECT chunk_index, content_hash, embedding_model, (embedding IS NOT NULL) AS has_embedding
      FROM catalog_embeddings
      WHERE entity_type = ${entityType}::"CatalogEntityType" AND entity_key = ${entityKey}
      ORDER BY chunk_index ASC
    `;
    return rows.map((row) => ({
      chunk_index: Number(row.chunk_index),
      content_hash: row.content_hash,
      embedding_model: row.embedding_model,
      has_embedding: Boolean(row.has_embedding)
    }));
  },

  /** Các entity_key đang có trong chỉ mục nhưng không nằm trong danh sách còn công khai (mồ côi). */
  async listOrphans(entityType: AdvisorIndexEntityType, validKeys: readonly string[]): Promise<string[]> {
    const rows = await prisma.catalogEmbedding.findMany({
      where: { entity_type: entityType, entity_key: { notIn: [...validKeys] } },
      select: { entity_key: true },
      distinct: ['entity_key']
    });
    return rows.map((row) => row.entity_key);
  }
};

export default catalogEmbeddingRepository;
