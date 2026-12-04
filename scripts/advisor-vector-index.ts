/**
 * Script tạo chỉ mục vector (HNSW) cho bảng catalog_embeddings của Chatbox AI tư vấn khóa học.
 *
 * Vì sao cần script riêng?
 *  - Prisma không khai báo được index cho cột `Unsupported("vector(1536)")`, nên `prisma db push`
 *    chỉ tạo bảng/cột chứ không tạo chỉ mục HNSW.
 *  - Script chạy lại nhiều lần an toàn (idempotent): dùng IF NOT EXISTS.
 *
 * Cách chạy (trong thư mục backend):  npx tsx scripts/advisor-vector-index.ts
 */
import { prisma } from '../src/config/prisma';

const REQUIRED_EXTENSIONS = ['vector', 'pg_trgm', 'unaccent'] as const;
const HNSW_INDEX_NAME = 'idx_catalog_embeddings_embedding_hnsw';

interface ExtensionRow {
  extname: string;
}

interface IndexRow {
  indexname: string;
}

async function ensureExtensions(): Promise<void> {
  const rows = await prisma.$queryRaw<ExtensionRow[]>`
    SELECT extname FROM pg_extension WHERE extname IN ('vector', 'pg_trgm', 'unaccent')
  `;
  const installed = new Set(rows.map((row) => row.extname));
  const missing = REQUIRED_EXTENSIONS.filter((name) => !installed.has(name));

  if (missing.length > 0) {
    throw new Error(
      `Thiếu extension PostgreSQL: ${missing.join(', ')}. ` +
        'Bật trong Supabase (Database > Extensions) hoặc chạy CREATE EXTENSION rồi thử lại.'
    );
  }
  console.log(`[OK] Extension đã bật: ${REQUIRED_EXTENSIONS.join(', ')}`);
}

async function createHnswIndex(): Promise<void> {
  // vector_cosine_ops: khớp toán tử cosine distance (<=>) dùng khi truy hồi.
  await prisma.$executeRawUnsafe(`
    CREATE INDEX IF NOT EXISTS ${HNSW_INDEX_NAME}
    ON catalog_embeddings USING hnsw (embedding vector_cosine_ops)
  `);

  const rows = await prisma.$queryRaw<IndexRow[]>`
    SELECT indexname FROM pg_indexes
    WHERE tablename = 'catalog_embeddings' AND indexname = ${HNSW_INDEX_NAME}
  `;
  if (rows.length === 0) {
    throw new Error(`Không tìm thấy chỉ mục ${HNSW_INDEX_NAME} sau khi tạo.`);
  }
  console.log(`[OK] Chỉ mục HNSW sẵn sàng: ${HNSW_INDEX_NAME}`);
}

async function main(): Promise<void> {
  console.log('--- Thiết lập chỉ mục vector cho catalog_embeddings ---');
  await ensureExtensions();
  await createHnswIndex();
  console.log('--- Hoàn tất ---');
}

main()
  .catch((error: unknown) => {
    console.error('[LỖI]', error instanceof Error ? error.message : error);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
