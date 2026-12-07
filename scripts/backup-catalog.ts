/**
 * Sao lưu CHỈ ĐỌC các bảng danh mục khóa học trước khi chuẩn hóa dữ liệu demo.
 *
 * - Không ghi/xóa gì trong DB (chỉ SELECT, chạy trong transaction READ ONLY).
 * - Không lấy bảng người dùng / ví / giao dịch, nên không chứa email, SĐT, mật khẩu.
 * - Ghi ra backups/catalog/catalog-<thời điểm>.json kèm số dòng từng bảng để đối chiếu.
 * - Cột vector (embedding) bị bỏ qua vì sinh lại được bằng backfill-advisor-index.
 *
 * Chạy:  npx tsx scripts/backup-catalog.ts
 * Kiểm:  npx tsx scripts/backup-catalog.ts --verify <đường-dẫn-file>
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

/** Bảng cần sao lưu và cột bị loại (kiểu vector/ nhạy cảm). */
const TABLES: { name: string; skipColumns?: string[] }[] = [
  { name: 'subjects' },
  { name: 'courses' },
  { name: 'course_days' },
  { name: 'course_lessons', skipColumns: ['transcript'] },
  { name: 'course_schedules' },
  { name: 'tutor_profiles' },
  { name: 'tutor_available_times' },
  { name: 'offline_classes' },
  { name: 'reference_prices' },
  { name: 'catalog_embeddings', skipColumns: ['embedding'] }
];

type Row = Record<string, unknown>;
interface CatalogBackup {
  created_at: string;
  tables: Record<string, Row[]>;
  row_counts: Record<string, number>;
}

function quote(identifier: string): string {
  return `"${identifier.replace(/"/g, '""')}"`;
}

async function createBackup(pool: Pool): Promise<string> {
  const client = await pool.connect();
  const tables: Record<string, Row[]> = {};
  const rowCounts: Record<string, number> = {};

  try {
    // Một ảnh chụp nhất quán và không thể ghi nhầm.
    await client.query('BEGIN TRANSACTION ISOLATION LEVEL REPEATABLE READ READ ONLY');

    for (const table of TABLES) {
      const columnsRes = await client.query<{ column_name: string }>(
        `SELECT column_name FROM information_schema.columns
         WHERE table_schema = 'public' AND table_name = $1
         ORDER BY ordinal_position`,
        [table.name]
      );
      const columns = columnsRes.rows
        .map((r) => r.column_name)
        .filter((c) => !(table.skipColumns ?? []).includes(c));

      if (columns.length === 0) {
        console.warn(`  Bỏ qua '${table.name}': bảng không tồn tại.`);
        continue;
      }

      const res = await client.query<Row>(
        `SELECT ${columns.map(quote).join(', ')} FROM ${quote(table.name)}`
      );
      tables[table.name] = res.rows;

      const countRes = await client.query<{ n: string }>(`SELECT count(*) AS n FROM ${quote(table.name)}`);
      rowCounts[table.name] = Number(countRes.rows[0].n);

      console.log(`  ${table.name.padEnd(24)} ${String(res.rows.length).padStart(5)} dòng`);
    }

    await client.query('ROLLBACK'); // chỉ đọc, không có gì để commit
  } finally {
    client.release();
  }

  const backup: CatalogBackup = {
    created_at: new Date().toISOString(),
    tables,
    row_counts: rowCounts
  };

  const dir = path.resolve(__dirname, '../backups/catalog');
  fs.mkdirSync(dir, { recursive: true });
  const stamp = backup.created_at.replace(/[:.]/g, '-');
  const filePath = path.join(dir, `catalog-${stamp}.json`);
  fs.writeFileSync(filePath, JSON.stringify(backup, null, 2), 'utf-8');
  return filePath;
}

/** Đọc lại file và so số dòng với DB hiện tại. Trả về danh sách bảng lệch. */
async function verifyBackup(pool: Pool, filePath: string): Promise<string[]> {
  const backup = JSON.parse(fs.readFileSync(filePath, 'utf-8')) as CatalogBackup;
  const mismatches: string[] = [];

  for (const [name, rows] of Object.entries(backup.tables)) {
    const res = await pool.query<{ n: string }>(`SELECT count(*) AS n FROM ${quote(name)}`);
    const live = Number(res.rows[0].n);
    const ok = rows.length === backup.row_counts[name] && rows.length === live;
    console.log(
      `  ${ok ? 'OK ' : 'LỆCH'} ${name.padEnd(24)} file=${rows.length}  ghi nhận=${backup.row_counts[name]}  DB hiện tại=${live}`
    );
    if (!ok) mismatches.push(name);
  }
  return mismatches;
}

async function main(): Promise<void> {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    console.error('Không thấy DATABASE_URL / DIRECT_URL trong .env');
    process.exit(1);
  }
  const pool = new Pool({ connectionString });

  try {
    const verifyIdx = process.argv.indexOf('--verify');
    if (verifyIdx !== -1) {
      const file = process.argv[verifyIdx + 1];
      if (!file) throw new Error('Thiếu đường dẫn file sau --verify');
      const mismatches = await verifyBackup(pool, path.resolve(file));
      if (mismatches.length > 0) {
        console.error(`\nLệch ở ${mismatches.length} bảng: ${mismatches.join(', ')}`);
        process.exitCode = 1;
      } else {
        console.log('\nSố dòng khớp hoàn toàn.');
      }
      return;
    }

    console.log('Sao lưu danh mục (chỉ đọc)...');
    const filePath = await createBackup(pool);
    console.log(`\nĐã lưu: ${filePath}`);
    console.log('Đối chiếu lại với DB:');
    const mismatches = await verifyBackup(pool, filePath);
    if (mismatches.length > 0) process.exitCode = 1;
  } finally {
    await pool.end();
  }
}

main().catch((err) => {
  console.error('Sao lưu thất bại:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
