/**
 * Nhóm C: chuẩn hóa tối thiểu 9 khóa thật CHƯA công khai (nháp / ẩn / lưu trữ).
 *
 * Chỉ sửa môn học (subject_id) và bỏ chữ "(Thi Test)" ở 1 tên khóa. KHÔNG đổi mô tả, giá, loại,
 * trạng thái, lịch. Chatbox không đọc các khóa này nên không ảnh hưởng kết quả tư vấn.
 * Mặc định chạy thử; thêm --apply để ghi. Nhật ký: backups/catalog/changes-group-c-<thời điểm>.json
 *
 * Chạy thử : npx tsx scripts/fix-catalog-group-c.ts
 * Ghi thật : npx tsx scripts/fix-catalog-group-c.ts --apply
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const PROGRAMMING = 'Lập trình & Web';
const POLITICS = 'Lý luận chính trị';

interface Edit {
  prefix: string;
  /** Tiêu đề hiện tại phải bắt đầu bằng chuỗi này, nếu không thì bỏ qua (đã có người sửa). */
  titleStartsWith: string;
  title?: string;
  subject?: string;
}

export const GROUP_C_EDITS: Edit[] = [
  { prefix: '61c00eb0', titleStartsWith: 'Triết học Mac-Lenin', subject: POLITICS },
  { prefix: '3ed69a7f', titleStartsWith: 'Triet Hoc Mac-LeNin-2', title: 'Triết học Mác – Lênin (phần 2)', subject: POLITICS },
  { prefix: '3cd8ca25', titleStartsWith: 'SQL Và PostgreSQL', subject: PROGRAMMING },
  { prefix: 'f32d3916', titleStartsWith: 'di động', subject: PROGRAMMING },
  { prefix: '1cb1f748', titleStartsWith: 'web', subject: PROGRAMMING },
  { prefix: 'd0d229cd', titleStartsWith: 'Khóa học lập trình', subject: PROGRAMMING },
  { prefix: '3f965055', titleStartsWith: '[FREE]', subject: PROGRAMMING },
  { prefix: 'd7d80687', titleStartsWith: 'Học lập trình Free', subject: PROGRAMMING },
  { prefix: '2042a1cf', titleStartsWith: 'Khóa Học Tiếng Anh cho người mới', title: 'Khóa Học Tiếng Anh cho người mới' }
];

interface ChangeRecord {
  course_id: string;
  before: { title: string; description: string | null; subject_id: string | null; updated_at: string };
  after: { title: string; description: string | null; subject_id: string | null };
}

async function run(apply: boolean): Promise<void> {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Không thấy DATABASE_URL / DIRECT_URL trong .env');

  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  const changes: ChangeRecord[] = [];
  const appliedAt = new Date().toISOString();

  try {
    await client.query('BEGIN');

    const subjectIds = new Map<string, string>();
    for (const name of [PROGRAMMING, POLITICS]) {
      const res = await client.query<{ subject_id: string }>('SELECT subject_id FROM subjects WHERE name = $1', [name]);
      if (res.rows.length !== 1) throw new Error(`Thiếu môn "${name}" (chạy fix-catalog-group-a.ts trước)`);
      subjectIds.set(name, res.rows[0].subject_id);
    }

    for (const edit of GROUP_C_EDITS) {
      const found = await client.query<{
        course_id: string;
        title: string;
        description: string | null;
        subject_id: string | null;
        updated_at: Date;
      }>('SELECT course_id, title, description, subject_id, updated_at FROM courses WHERE course_id::text LIKE $1', [
        `${edit.prefix}%`
      ]);
      if (found.rows.length !== 1) {
        console.warn(`  ! Bỏ qua ${edit.prefix}: tìm thấy ${found.rows.length} khóa`);
        continue;
      }
      const row = found.rows[0];
      if (!row.title.startsWith(edit.titleStartsWith)) {
        console.warn(`  ! Bỏ qua ${edit.prefix}: tiêu đề đã đổi thành "${row.title}"`);
        continue;
      }

      const after = {
        title: edit.title ?? row.title,
        description: row.description,
        subject_id: edit.subject ? (subjectIds.get(edit.subject) ?? row.subject_id) : row.subject_id
      };
      if (after.title === row.title && after.subject_id === row.subject_id) {
        console.log(`  = ${edit.prefix} đã chuẩn, bỏ qua`);
        continue;
      }

      await client.query('UPDATE courses SET title = $2, subject_id = $3, updated_at = now() WHERE course_id = $1', [
        row.course_id,
        after.title,
        after.subject_id
      ]);
      changes.push({
        course_id: row.course_id,
        before: {
          title: row.title,
          description: row.description,
          subject_id: row.subject_id,
          updated_at: row.updated_at.toISOString()
        },
        after
      });
      console.log(`  ~ ${edit.prefix}  "${row.title}"${after.title !== row.title ? `  ➜  "${after.title}"` : ''}${edit.subject ? `  [môn: ${edit.subject}]` : ''}`);
    }

    if (!apply) {
      await client.query('ROLLBACK');
      console.log(`\nCHẠY THỬ: sẽ sửa ${changes.length} khóa. Chưa ghi gì. Thêm --apply để ghi thật.`);
      return;
    }

    await client.query('COMMIT');
    const dir = path.resolve(__dirname, '../backups/catalog');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `changes-group-c-${appliedAt.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify({ applied_at: appliedAt, created_subject_ids: [], changes }, null, 2), 'utf-8');
    console.log(`\nĐã ghi ${changes.length} khóa. Nhật ký hoàn tác: ${file}`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

if (require.main === module) {
  run(process.argv.includes('--apply')).catch((err) => {
    console.error('Thất bại, đã hoàn tác giao dịch:', err instanceof Error ? err.message : err);
    process.exitCode = 1;
  });
}
