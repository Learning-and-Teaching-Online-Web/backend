/**
 * Nhóm F: điền hồ sơ DEMO cho các gia sư TÀI KHOẢN TEST để chuyên ngành khớp khóa đang dạy,
 * và chuyển chủ sở hữu 3 khóa demo (nhóm E) cho gia sư hợp ngành hơn.
 *
 * - Chỉ sửa 3 gia sư test (Dobow, Nguyen Can, Le Bắp). Thầy Nguyễn Văn Thầy giữ nguyên (CNTT, dạy Java/Python). Hai tài khoản
 *   sinh viên PTIT (mã n22dccn…) là người thật nên KHÔNG đụng.
 * - Chỉ chuyển chủ khóa khi khóa chưa có đặt chỗ nào.
 * - Kiểm tra họ tên hiện tại trước khi ghi; lệch thì bỏ qua.
 * - Mặc định chạy thử; thêm --apply để ghi. Nhật ký: backups/catalog/changes-group-f-<thời điểm>.json
 *
 * Chạy thử : npx tsx scripts/fix-catalog-group-f.ts
 * Ghi thật : npx tsx scripts/fix-catalog-group-f.ts --apply
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const grades = (from: number, to: number): string[] =>
  Array.from({ length: to - from + 1 }, (_, i) => `grade_${from + i}`);

interface TutorEdit {
  tutorId: string;
  expectName: string;
  major: string;
  university: string;
  gradeLevels: string[];
  experienceYears: number;
}

export const TUTOR_EDITS: TutorEdit[] = [
  {
    tutorId: 'f7a5316d-8918-40da-a3dd-0e103a47f4c3',
    expectName: 'Thầy Dobow',
    major: 'Sư phạm Ngữ văn',
    university: 'Trường Đại học Sư phạm TP.HCM',
    gradeLevels: grades(9, 12),
    experienceYears: 4
  },
  {
    tutorId: 'aa3f734e-ec51-4350-83ff-35d0845dcd47',
    expectName: 'Nguyen Can',
    major: 'Sư phạm Vật lý – Hóa học',
    university: 'Trường Đại học Sư phạm TP.HCM',
    gradeLevels: grades(10, 12),
    experienceYears: 3
  },
  {
    tutorId: '20ed507e-998b-4b50-a5bc-d89af7b3976f',
    expectName: 'Le Bắp',
    major: 'Ngôn ngữ Anh',
    university: 'Trường Đại học Khoa học Xã hội và Nhân văn TP.HCM',
    gradeLevels: grades(1, 12),
    experienceYears: 5
  }
];

interface CourseMove {
  title: string;
  fromTutorId: string;
  toTutorId: string;
}

export const COURSE_MOVES: CourseMove[] = [
  { title: 'Tiếng Anh giao tiếp cho người đi làm', fromTutorId: '4f82d6dc-f09a-4027-969e-db3c82753a42', toTutorId: '20ed507e-998b-4b50-a5bc-d89af7b3976f' },
  { title: 'Tiếng Anh cho trẻ em qua bài hát', fromTutorId: 'f7a5316d-8918-40da-a3dd-0e103a47f4c3', toTutorId: '20ed507e-998b-4b50-a5bc-d89af7b3976f' },
  { title: 'Hóa 10 nền tảng', fromTutorId: '3f0ed148-5d2c-4e7c-9088-8000ae0f239b', toTutorId: 'aa3f734e-ec51-4350-83ff-35d0845dcd47' }
];

interface TutorState {
  major: string | null;
  university: string | null;
  grade_levels: string[];
  experience_years: number;
  updated_at: string;
}

interface TutorChange {
  tutor_id: string;
  before: TutorState;
  after: Omit<TutorState, 'updated_at'>;
}

interface CourseOwnerChange {
  course_id: string;
  before_tutor_id: string;
  after_tutor_id: string;
}

interface ChangeLog {
  applied_at: string;
  created_subject_ids: string[];
  changes: never[];
  tutor_changes: TutorChange[];
  course_owner_changes: CourseOwnerChange[];
}

async function run(apply: boolean): Promise<void> {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Không thấy DATABASE_URL / DIRECT_URL trong .env');

  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  const log: ChangeLog = {
    applied_at: new Date().toISOString(),
    created_subject_ids: [],
    changes: [],
    tutor_changes: [],
    course_owner_changes: []
  };

  try {
    await client.query('BEGIN');

    for (const edit of TUTOR_EDITS) {
      const res = await client.query<{
        full_name: string | null;
        major: string | null;
        university: string | null;
        grade_levels: string[] | null;
        experience_years: number | null;
        updated_at: Date;
      }>(
        `SELECT full_name, major, university, grade_levels::text[] AS grade_levels, experience_years, updated_at
         FROM tutor_profiles WHERE tutor_id = $1`,
        [edit.tutorId]
      );
      const row = res.rows[0];
      if (!row || row.full_name !== edit.expectName) {
        console.warn(`  ! Bỏ qua gia sư ${edit.tutorId.slice(0, 8)}: tên hiện tại "${row?.full_name}" khác "${edit.expectName}"`);
        continue;
      }

      await client.query(
        `UPDATE tutor_profiles
         SET major = $2, university = $3, grade_levels = $4::text[]::"GradeLevel"[], experience_years = $5, updated_at = now()
         WHERE tutor_id = $1`,
        [edit.tutorId, edit.major, edit.university, edit.gradeLevels, edit.experienceYears]
      );
      log.tutor_changes.push({
        tutor_id: edit.tutorId,
        before: {
          major: row.major,
          university: row.university,
          grade_levels: row.grade_levels ?? [],
          experience_years: row.experience_years ?? 0,
          updated_at: row.updated_at.toISOString()
        },
        after: {
          major: edit.major,
          university: edit.university,
          grade_levels: edit.gradeLevels,
          experience_years: edit.experienceYears
        }
      });
      console.log(`  ~ gia sư ${edit.expectName}: ${row.major ?? '(trống)'} ➜ ${edit.major}`);
    }

    for (const move of COURSE_MOVES) {
      const res = await client.query<{ course_id: string; n: string }>(
        `SELECT c.course_id, (SELECT count(*) FROM bookings b WHERE b.course_id = c.course_id) AS n
         FROM courses c WHERE c.title = $1 AND c.tutor_id = $2`,
        [move.title, move.fromTutorId]
      );
      if (res.rows.length !== 1) {
        console.warn(`  ! Bỏ qua khóa "${move.title}": tìm thấy ${res.rows.length} khóa của gia sư cũ`);
        continue;
      }
      if (Number(res.rows[0].n) > 0) {
        console.warn(`  ! Bỏ qua khóa "${move.title}": đã có đặt chỗ`);
        continue;
      }
      await client.query('UPDATE courses SET tutor_id = $2, updated_at = now() WHERE course_id = $1', [
        res.rows[0].course_id,
        move.toTutorId
      ]);
      log.course_owner_changes.push({
        course_id: res.rows[0].course_id,
        before_tutor_id: move.fromTutorId,
        after_tutor_id: move.toTutorId
      });
      console.log(`  ~ khóa "${move.title}": ${move.fromTutorId.slice(0, 8)} ➜ ${move.toTutorId.slice(0, 8)}`);
    }

    if (!apply) {
      await client.query('ROLLBACK');
      console.log(
        `\nCHẠY THỬ: sẽ sửa ${log.tutor_changes.length} hồ sơ gia sư, chuyển ${log.course_owner_changes.length} khóa. Thêm --apply để ghi thật.`
      );
      return;
    }

    await client.query('COMMIT');
    const dir = path.resolve(__dirname, '../backups/catalog');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `changes-group-f-${log.applied_at.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(log, null, 2), 'utf-8');
    console.log(`\nĐã ghi. Nhật ký hoàn tác: ${file}`);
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
