/**
 * Hoàn tác một lần sửa danh mục dựa trên nhật ký do script fix-catalog-* sinh ra.
 *
 * - Chỉ trả lại khóa mà giá trị HIỆN TẠI vẫn đúng bằng giá trị "sau" mà script đã ghi.
 *   Nếu ai đó đã sửa tiếp thì bỏ qua và báo, để không ghi đè công của người khác.
 * - Xóa môn do script thêm, chỉ khi không còn khóa nào dùng nó.
 * - Mặc định chạy thử; thêm --apply để ghi thật.
 *
 * Chạy: npx tsx scripts/restore-catalog.ts <file-nhật-ký> [--apply]
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

interface ChangeRecord {
  course_id: string;
  before: { title: string; description: string | null; subject_id: string | null; updated_at: string };
  after: { title: string; description: string | null; subject_id: string | null };
}
interface ChangeLog {
  applied_at: string;
  created_subject_ids: string[];
  /** Có ở nhật ký nhóm E (thêm khóa mới). */
  created_course_ids?: string[];
  /** Có ở nhật ký nhóm F (sửa hồ sơ gia sư test, chuyển chủ khóa). */
  tutor_changes?: {
    tutor_id: string;
    before: { major: string | null; university: string | null; grade_levels: string[]; experience_years: number; updated_at: string };
    after: { major: string | null; university: string | null; grade_levels: string[]; experience_years: number };
  }[];
  course_owner_changes?: { course_id: string; before_tutor_id: string; after_tutor_id: string }[];
  changes: ChangeRecord[];
}

async function run(file: string, apply: boolean): Promise<void> {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Không thấy DATABASE_URL / DIRECT_URL trong .env');

  const log = JSON.parse(fs.readFileSync(path.resolve(file), 'utf-8')) as ChangeLog;
  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  let restored = 0;
  let skipped = 0;
  let deletedCourses = 0;

  try {
    await client.query('BEGIN');

    for (const change of log.changes) {
      const res = await client.query<{ title: string; description: string | null; subject_id: string | null }>(
        'SELECT title, description, subject_id FROM courses WHERE course_id = $1',
        [change.course_id]
      );
      const current = res.rows[0];
      const unchangedSinceFix =
        current &&
        current.title === change.after.title &&
        current.description === change.after.description &&
        current.subject_id === change.after.subject_id;

      if (!unchangedSinceFix) {
        skipped += 1;
        console.warn(`  ! Bỏ qua ${change.course_id.slice(0, 8)}: dữ liệu đã bị sửa tiếp sau lần chuẩn hóa`);
        continue;
      }

      await client.query(
        'UPDATE courses SET title = $2, description = $3, subject_id = $4, updated_at = $5 WHERE course_id = $1',
        [change.course_id, change.before.title, change.before.description, change.before.subject_id, change.before.updated_at]
      );
      restored += 1;
      console.log(`  ~ ${change.course_id.slice(0, 8)}  "${change.after.title}"  ➜  "${change.before.title}"`);
    }

    for (const move of log.course_owner_changes ?? []) {
      const res = await client.query<{ tutor_id: string }>('SELECT tutor_id FROM courses WHERE course_id = $1', [move.course_id]);
      if (res.rows[0]?.tutor_id !== move.after_tutor_id) {
        skipped += 1;
        console.warn(`  ! Bỏ qua chủ khóa ${move.course_id.slice(0, 8)}: đã đổi tiếp sau lần chuẩn hóa`);
        continue;
      }
      await client.query('UPDATE courses SET tutor_id = $2, updated_at = now() WHERE course_id = $1', [move.course_id, move.before_tutor_id]);
      restored += 1;
      console.log(`  ~ trả chủ khóa ${move.course_id.slice(0, 8)} về gia sư ${move.before_tutor_id.slice(0, 8)}`);
    }

    for (const change of log.tutor_changes ?? []) {
      const res = await client.query<{ major: string | null; university: string | null; experience_years: number | null; grade_levels: string[] | null }>(
        'SELECT major, university, experience_years, grade_levels::text[] AS grade_levels FROM tutor_profiles WHERE tutor_id = $1',
        [change.tutor_id]
      );
      const cur = res.rows[0];
      const same =
        cur &&
        cur.major === change.after.major &&
        cur.university === change.after.university &&
        (cur.experience_years ?? 0) === change.after.experience_years &&
        JSON.stringify(cur.grade_levels ?? []) === JSON.stringify(change.after.grade_levels);
      if (!same) {
        skipped += 1;
        console.warn(`  ! Bỏ qua hồ sơ gia sư ${change.tutor_id.slice(0, 8)}: đã bị sửa tiếp`);
        continue;
      }
      await client.query(
        'UPDATE tutor_profiles SET major = $2, university = $3, grade_levels = $4::text[]::"GradeLevel"[], experience_years = $5, updated_at = $6 WHERE tutor_id = $1',
        [change.tutor_id, change.before.major, change.before.university, change.before.grade_levels, change.before.experience_years, change.before.updated_at]
      );
      restored += 1;
      console.log(`  ~ trả hồ sơ gia sư ${change.tutor_id.slice(0, 8)}`);
    }

    // Khóa do script thêm: chỉ xóa khi chưa ai đặt chỗ. Lịch, ngày học, bài giảng xóa theo (ON DELETE CASCADE).
    for (const courseId of log.created_course_ids ?? []) {
      const bookings = await client.query<{ n: string }>('SELECT count(*) AS n FROM bookings WHERE course_id = $1', [courseId]);
      if (Number(bookings.rows[0].n) > 0) {
        console.warn(`  ! Giữ lại khóa ${courseId.slice(0, 8)}: đã có ${bookings.rows[0].n} đặt chỗ`);
        continue;
      }
      const removed = await client.query('DELETE FROM courses WHERE course_id = $1', [courseId]);
      if (removed.rowCount) {
        deletedCourses += 1;
        console.log(`  - Xóa khóa do script thêm (${courseId.slice(0, 8)})`);
      }
    }

    for (const subjectId of log.created_subject_ids) {
      const used = await client.query<{ n: string }>('SELECT count(*) AS n FROM courses WHERE subject_id = $1', [subjectId]);
      if (Number(used.rows[0].n) === 0) {
        await client.query('DELETE FROM subjects WHERE subject_id = $1', [subjectId]);
        console.log(`  - Xóa môn do script thêm (${subjectId})`);
      } else {
        console.warn(`  ! Giữ lại môn ${subjectId}: vẫn còn khóa dùng nó`);
      }
    }

    if (!apply) {
      await client.query('ROLLBACK');
      console.log(`\nCHẠY THỬ: sẽ khôi phục ${restored}, xóa ${deletedCourses} khóa mới, bỏ qua ${skipped}. Chưa ghi gì. Thêm --apply để ghi thật.`);
      return;
    }
    await client.query('COMMIT');
    console.log(`\nĐã khôi phục ${restored}, xóa ${deletedCourses} khóa mới, bỏ qua ${skipped}. Chạy lại backfill-advisor-index để cập nhật embedding.`);
  } catch (error) {
    await client.query('ROLLBACK');
    throw error;
  } finally {
    client.release();
    await pool.end();
  }
}

const fileArg = process.argv[2];
if (!fileArg || fileArg.startsWith('--')) {
  console.error('Cách dùng: npx tsx scripts/restore-catalog.ts <file-nhật-ký> [--apply]');
  process.exit(1);
}
run(fileArg, process.argv.includes('--apply')).catch((err) => {
  console.error('Thất bại, đã hoàn tác giao dịch:', err instanceof Error ? err.message : err);
  process.exitCode = 1;
});
