/**
 * Lập chỉ mục toàn bộ lần đầu cho Chatbox AI tư vấn: khóa học + gia sư công khai + chính sách + từ điển.
 * Chạy lại nhiều lần vẫn an toàn (idempotent): chỉ embed phần mới/đổi, xóa phần mồ côi.
 *
 * Cách chạy (trong thư mục backend):  npx tsx scripts/backfill-advisor-index.ts
 */
import { reconcileAdvisorIndex } from '../src/services/advisorIndexer.service';

async function main(): Promise<void> {
  console.log('Bắt đầu lập chỉ mục tư vấn...');
  const summary = await reconcileAdvisorIndex((message) => console.log(`  ${message}`));

  console.log('\nHoàn tất:');
  console.log(`  Khóa học đã xử lý : ${summary.courses}`);
  console.log(`  Gia sư đã xử lý   : ${summary.tutors}`);
  console.log(`  Chunk đã embed    : ${summary.embedded}`);
  console.log(`  Chunk giữ nguyên  : ${summary.skipped}`);
  console.log(`  Chunk đã xóa      : ${summary.deleted}`);
  console.log(`  Lỗi               : ${summary.failed}${summary.policy_glossary_failed ? ' (+ lỗi chính sách/từ điển)' : ''}`);

  if (summary.failed > 0 || summary.policy_glossary_failed) {
    console.log('\nCó lỗi (thường do quota Gemini). Chạy lại script để xử lý phần còn thiếu.');
    process.exitCode = 1;
  }
}

main()
  .catch((error: unknown) => {
    console.error('Backfill thất bại:', error);
    process.exitCode = 1;
  })
  .finally(() => process.exit());
