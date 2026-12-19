/**
 * Script Backfill nhãn nghiệp vụ chuẩn (`category` & `direction`) cho các giao dịch cũ trong bảng `transactions`.
 *
 * Cách dùng:
 *  - Xem trước trên DB Test (không ghi DB):  npm run backfill:tx:test -- --dry-run
 *  - Ghi cập nhật trên DB Test:              npm run backfill:tx:test
 *  - Xem trước trên DB Thật (không ghi DB):  npm run backfill:tx -- --dry-run
 *  - Ghi cập nhật trên DB Thật:              npm run backfill:tx
 *  - Gắn lại toàn bộ kể cả dòng đã có nhãn:   thêm cờ --force
 */
import '../src/config/env';
import { prisma } from '../src/config/prisma';
import { resolveTransactionLabel } from '../src/utils/transactionLabel.util';

async function main(): Promise<void> {
  const args = new Set(process.argv.slice(2));
  const isDryRun = args.has('--dry-run');
  const isForce = args.has('--force');
  const envFile = process.env.DOTENV_CONFIG_PATH || '.env';

  console.log('==============================================================');
  console.log(`[Backfill Transactions] Môi trường: ${envFile}`);
  console.log(`[Backfill Transactions] Chế độ: ${isDryRun ? 'DRY-RUN (Chỉ xem trước, KHÔNG ghi DB)' : 'APPLY (Cập nhật vào DB)'}${isForce ? ' + FORCE' : ''}`);
  console.log('==============================================================');

  const rows = await prisma.transaction.findMany({
    where: isForce
      ? {}
      : {
          OR: [{ category: null }, { direction: null }],
        },
    include: {
      user: {
        select: {
          email: true,
          role: true,
        },
      },
      offline_class_payment: {
        select: {
          type: true,
        },
      },
    },
    orderBy: { created_at: 'asc' },
  });

  if (rows.length === 0) {
    console.log('✅ Không có giao dịch nào thiếu nhãn category/direction. Mọi thứ đã đồng bộ 100%!');
    return;
  }

  console.log(`Tìm thấy ${rows.length} giao dịch cần gắn nhãn:\n`);

  const summaryCounts: Record<string, number> = {};
  const updates: Array<{
    transaction_id: string;
    category: ReturnType<typeof resolveTransactionLabel>['category'];
    direction: ReturnType<typeof resolveTransactionLabel>['direction'];
    preview: string;
  }> = [];

  for (const row of rows) {
    const resolved = resolveTransactionLabel({
      category: isForce ? null : row.category,
      direction: isForce ? null : row.direction,
      description: row.description,
      status: row.status,
      payment_method: row.payment_method,
      booking_id: row.booking_id,
      userRole: row.user?.role,
      offlinePaymentType: row.offline_class_payment?.type,
      zalopayCallbackData: row.zalopay_callback_data,
    });

    const key = `${resolved.category} (${resolved.direction === 'credit' ? '+ credit' : '- debit'})`;
    summaryCounts[key] = (summaryCounts[key] || 0) + 1;

    updates.push({
      transaction_id: row.transaction_id,
      category: resolved.category,
      direction: resolved.direction,
      preview: `[${row.transaction_id.slice(0, 8)}] ${row.user?.role || '?'} | ${Number(row.amount).toLocaleString('vi-VN')}đ | ${resolved.category} (${resolved.direction}) | "${row.description || ''}"`,
    });
  }

  console.log('--- Thống kê theo nhóm nhãn ---');
  for (const [label, count] of Object.entries(summaryCounts)) {
    console.log(`  • ${label}: ${count} giao dịch`);
  }

  console.log('\n--- Mẫu đối chiếu chi tiết (tối đa 20 dòng đầu) ---');
  for (const item of updates.slice(0, 20)) {
    console.log(`  ${item.preview}`);
  }
  if (updates.length > 20) {
    console.log(`  ... và ${updates.length - 20} giao dịch khác.`);
  }

  if (isDryRun) {
    console.log('\nℹ️ Đang ở chế độ --dry-run nên chưa ghi vào Database. Bỏ cờ --dry-run để áp dụng.');
    return;
  }

  let updatedCount = 0;
  const BATCH_SIZE = 25;
  for (let i = 0; i < updates.length; i += BATCH_SIZE) {
    const batch = updates.slice(i, i + BATCH_SIZE);
    await Promise.all(
      batch.map((item) =>
        prisma.transaction.update({
          where: { transaction_id: item.transaction_id },
          data: {
            category: item.category,
            direction: item.direction,
          },
        })
      )
    );
    updatedCount += batch.length;
  }

  console.log(`\n✅ Đã cập nhật thành công nhãn category & direction cho ${updatedCount}/${updates.length} giao dịch!`);
}

main()
  .catch((err: unknown) => {
    console.error('❌ Lỗi khi chạy backfill-transaction-labels:', err);
    process.exitCode = 1;
  })
  .finally(async () => {
    await prisma.$disconnect();
  });
