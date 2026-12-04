/**
 * Script kiểm tra nhanh Embedding API của Gemini cho Chatbox AI tư vấn khóa học.
 *
 * Mục đích:
 *  - Xác nhận model GEMINI_EMBEDDING_MODEL gọi được với API key hiện tại.
 *  - Xác nhận độ dài vector = ADVISOR_EMBED_DIM (1536, khớp cột vector(1536)).
 *  - Đo độ dài (chuẩn L2) của vector để biết có cần chuẩn hóa L2 khi dùng số chiều nhỏ hơn mặc định hay không.
 *
 * Chỉ gửi 1 câu thử nghiệm cố định, không gửi dữ liệu người dùng.
 * Cách chạy (trong thư mục backend):  npx tsx scripts/check-advisor-embedding.ts
 */
import { env } from '../src/config/env';
import { getGeminiClient } from '../src/services/ai.service';

const SAMPLE_TEXTS: readonly string[] = [
  'Khóa học Toán lớp 9 ôn thi vào lớp 10 cho học sinh mất gốc',
  'Học tiếng Anh giao tiếp cho người đi làm',
];

function l2Norm(vector: readonly number[]): number {
  return Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
}

async function main(): Promise<void> {
  const dimension = env.advisorEmbedDim;
  console.log(`Model embedding : ${env.geminiEmbeddingModel}`);
  console.log(`Số chiều yêu cầu: ${dimension}`);

  const client = getGeminiClient();
  const response = await client.models.embedContent({
    model: env.geminiEmbeddingModel,
    contents: [...SAMPLE_TEXTS],
    config: { taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: dimension },
  });

  const embeddings = response.embeddings ?? [];
  if (embeddings.length !== SAMPLE_TEXTS.length) {
    throw new Error(`API trả ${embeddings.length} vector, mong đợi ${SAMPLE_TEXTS.length}.`);
  }

  embeddings.forEach((item, index) => {
    const values = item.values ?? [];
    const norm = l2Norm(values);
    const lengthOk = values.length === dimension;
    console.log(
      `#${index + 1}: độ dài=${values.length} ${lengthOk ? '(OK)' : '(SAI SỐ CHIỀU!)'} | chuẩn L2=${norm.toFixed(4)}`
    );
    if (!lengthOk) {
      process.exitCode = 1;
    }
  });

  console.log(
    'Kết luận: nếu chuẩn L2 ≈ 1.0000 thì không cần chuẩn hóa; nếu lệch xa 1 thì Dev 1 phải chuẩn hóa L2 (normalizeL2) trước khi lưu.'
  );
}

main().catch((error: unknown) => {
  console.error('[LỖI]', error instanceof Error ? error.message : error);
  process.exitCode = 1;
});
