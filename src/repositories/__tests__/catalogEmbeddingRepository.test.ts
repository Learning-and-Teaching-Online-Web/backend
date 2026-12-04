import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockPrisma } = vi.hoisted(() => ({
  mockPrisma: {
    $executeRaw: vi.fn(),
    $queryRaw: vi.fn(),
    catalogEmbedding: { deleteMany: vi.fn(), findMany: vi.fn() }
  }
}));

vi.mock('../../config/prisma', () => ({ prisma: mockPrisma }));

import { catalogEmbeddingRepository } from '../catalogEmbedding.repository';

/** Ghép lại câu SQL từ template literal để kiểm tra cấu trúc. */
function sqlOf(call: unknown[]): string {
  const strings = call[0] as readonly string[];
  return strings.join('?');
}

describe('catalogEmbeddingRepository', () => {
  beforeEach(() => {
    vi.clearAllMocks();
  });

  it('upsertChunk: INSERT ... ON CONFLICT, vector truyền qua tham số dạng literal', async () => {
    mockPrisma.$executeRaw.mockResolvedValue(1);

    await catalogEmbeddingRepository.upsertChunk({
      entity_type: 'course',
      entity_key: 'c1',
      chunk_index: 2,
      content: "Toán lớp 9'; DROP TABLE x;--",
      content_hash: 'hash',
      embedding: [0.5, -0.25],
      embedding_model: 'gemini-embedding-001'
    });

    const call = mockPrisma.$executeRaw.mock.calls[0];
    const sql = sqlOf(call);
    expect(sql).toContain('INSERT INTO catalog_embeddings');
    expect(sql).toContain('ON CONFLICT (entity_type, entity_key, chunk_index) DO UPDATE');
    expect(sql).toContain('::vector');
    // Nội dung người dùng chỉ nằm trong tham số, không bao giờ nối vào câu SQL.
    expect(sql).not.toContain('DROP TABLE');
    const params = call.slice(1);
    expect(params).toContain("Toán lớp 9'; DROP TABLE x;--");
    expect(params).toContain('[0.5,-0.25]');
    expect(params).toContain('course');
    expect(params).toContain(2);
  });

  it('findHashesByEntity: chuẩn hóa kiểu dữ liệu trả về', async () => {
    mockPrisma.$queryRaw.mockResolvedValue([
      { chunk_index: 0, content_hash: 'h0', embedding_model: 'm', has_embedding: true },
      { chunk_index: 1, content_hash: 'h1', embedding_model: null, has_embedding: false }
    ]);

    const rows = await catalogEmbeddingRepository.findHashesByEntity('tutor', 't1');

    expect(rows).toEqual([
      { chunk_index: 0, content_hash: 'h0', embedding_model: 'm', has_embedding: true },
      { chunk_index: 1, content_hash: 'h1', embedding_model: null, has_embedding: false }
    ]);
    expect(sqlOf(mockPrisma.$queryRaw.mock.calls[0])).toContain('FROM catalog_embeddings');
  });

  it('deleteByEntity / deleteChunksNotIn trả về số dòng đã xóa và lọc đúng điều kiện', async () => {
    mockPrisma.catalogEmbedding.deleteMany.mockResolvedValue({ count: 3 });

    await expect(catalogEmbeddingRepository.deleteByEntity('course', 'c1')).resolves.toBe(3);
    expect(mockPrisma.catalogEmbedding.deleteMany).toHaveBeenLastCalledWith({
      where: { entity_type: 'course', entity_key: 'c1' }
    });

    await expect(catalogEmbeddingRepository.deleteChunksNotIn('course', 'c1', [0, 1])).resolves.toBe(3);
    expect(mockPrisma.catalogEmbedding.deleteMany).toHaveBeenLastCalledWith({
      where: { entity_type: 'course', entity_key: 'c1', chunk_index: { notIn: [0, 1] } }
    });
  });

  it('listOrphans: trả về các entity_key không nằm trong danh sách hợp lệ', async () => {
    mockPrisma.catalogEmbedding.findMany.mockResolvedValue([{ entity_key: 'c-cu' }]);

    await expect(catalogEmbeddingRepository.listOrphans('course', ['c1', 'c2'])).resolves.toEqual(['c-cu']);
    expect(mockPrisma.catalogEmbedding.findMany).toHaveBeenCalledWith({
      where: { entity_type: 'course', entity_key: { notIn: ['c1', 'c2'] } },
      select: { entity_key: true },
      distinct: ['entity_key']
    });
  });
});
