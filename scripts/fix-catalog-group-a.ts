/**
 * Đợt 1: chuẩn hóa 13 khóa công khai (nhóm A) để chatbox tư vấn có dữ liệu sạch.
 *
 * Chỉ UPDATE title / description / subject_id (+ updated_at). KHÔNG đổi giá, loại, số buổi, lịch,
 * trạng thái. Có thể thêm môn "Lý luận chính trị" nếu chưa có (ghi id vào nhật ký để hoàn tác).
 * Mặc định là chạy thử (dry-run); thêm --apply để ghi thật.
 * Mỗi lần --apply sinh nhật ký backups/catalog/changes-group-a-<thời điểm>.json cho restore-catalog.ts.
 *
 * Chạy thử : npx tsx scripts/fix-catalog-group-a.ts
 * Ghi thật : npx tsx scripts/fix-catalog-group-a.ts --apply
 */
import { Pool, PoolClient } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

const SUBJECT_PROGRAMMING = 'Lập trình & Web';
const SUBJECT_POLITICS = 'Lý luận chính trị';

interface CourseEdit {
  /** 8 ký tự đầu của course_id */
  prefix: string;
  /** Tiêu đề hiện tại; lệch nghĩa là có người đã sửa ➜ bỏ qua để không ghi đè */
  expectTitle: string;
  title?: string;
  description: string;
  subject?: string;
}

export const GROUP_A_EDITS: CourseEdit[] = [
  {
    prefix: '070da603',
    expectTitle: 'Khóa học lập trình React video',
    description:
      'Khóa học video dành cho người mới bắt đầu lập trình với React. Bạn xem bài giảng theo tốc độ của riêng mình, không cần đặt lịch.'
  },
  {
    prefix: 'e00a53dd',
    expectTitle: 'Triet hoc MacLeNin 3',
    title: 'Triết học Mác – Lênin (phần 3)',
    subject: SUBJECT_POLITICS,
    description:
      'Lớp học trực tuyến ôn tập học phần Triết học Mác – Lênin dành cho sinh viên đại học, cao đẳng. Giảng viên hệ thống kiến thức trọng tâm và hướng dẫn cách làm bài thi.'
  },
  {
    prefix: 'fdbcb1ec',
    expectTitle: 'ReactJS Cơ Bản',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Học ReactJS dành cho người mới bắt đầu: component, props, state và cách dựng giao diện web từng bước. Phù hợp với bạn đã biết HTML, CSS và JavaScript cơ bản.'
  },
  {
    prefix: '4af79fb2',
    expectTitle: 'ReactJS Nâng Cao',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Hooks, Context, Redux Toolkit và tối ưu hiệu năng cho ứng dụng React. Yêu cầu đã nắm ReactJS cơ bản và muốn làm dự án thực tế.'
  },
  {
    prefix: '23007bd3',
    expectTitle: 'Thiết Kế Database',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Thiết kế cơ sở dữ liệu: chuẩn hóa dữ liệu, vẽ sơ đồ ERD và tối ưu Database. Tập trung vào tư duy thiết kế trước khi viết truy vấn.'
  },
  {
    prefix: '53ee5c3e',
    expectTitle: 'NodeJS REST API',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Xây dựng REST API với NodeJS, Express và Prisma. Dành cho bạn muốn học lập trình backend và tự làm được API cho ứng dụng web.'
  },
  {
    prefix: '953a1921',
    expectTitle: 'Java Spring Boot',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Phát triển Backend bằng Java Spring Boot. Phù hợp với bạn đã biết Java và muốn làm ứng dụng web phía máy chủ.'
  },
  {
    prefix: '53fa6f66',
    expectTitle: 'Python',
    title: 'Python cơ bản cho người mới',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Khóa học Python miễn phí cho người mới bắt đầu lập trình: cú pháp, biến, vòng lặp và hàm. Không cần kiến thức nền.'
  },
  {
    prefix: '1101d28b',
    expectTitle: 'Java',
    title: 'Java cơ bản',
    subject: SUBJECT_PROGRAMMING,
    description: 'Khóa học dạy Java cơ bản cho người mới bắt đầu, học theo nhóm nhỏ cùng gia sư.'
  },
  {
    prefix: 'caeb4975',
    expectTitle: 'Khóa Học JS Siêu Cấp (Thi Test)',
    title: 'JavaScript nâng cao',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Khóa học JavaScript nâng cao miễn phí, dạy kèm 1-1 cho bạn đã biết lập trình và muốn đào sâu ngôn ngữ.'
  },
  {
    prefix: 'a8825a6b',
    expectTitle: 'fullstack_phongtest',
    title: 'Fullstack Web cho người mới bắt đầu',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Học lập trình web fullstack từ nền tảng. Cần biết kiến thức lập trình căn bản; học kèm 1-1 cùng gia sư.'
  },
  {
    prefix: '2b0598e8',
    expectTitle: 'Khóa học video C++',
    description:
      'Khóa học video C++ dành cho người mất gốc, học từ nền tảng theo tốc độ của riêng bạn qua các buổi giảng ghi hình.'
  },
  {
    prefix: 'd4f043e3',
    expectTitle: 'Khóa Học Database 4',
    title: 'SQL thực hành và tối ưu truy vấn',
    subject: SUBJECT_PROGRAMMING,
    description:
      'Thực hành viết truy vấn SQL và tối ưu truy vấn trên cơ sở dữ liệu quan hệ. Phù hợp với bạn đã biết khái niệm cơ sở dữ liệu cơ bản.'
  }
];

interface ChangeRecord {
  course_id: string;
  before: { title: string; description: string | null; subject_id: string | null; updated_at: string };
  after: { title: string; description: string | null; subject_id: string | null };
}

interface ChangeLog {
  applied_at: string;
  created_subject_ids: string[];
  changes: ChangeRecord[];
}

async function findSubjectId(client: PoolClient, name: string): Promise<string | null> {
  const res = await client.query<{ subject_id: string }>('SELECT subject_id FROM subjects WHERE name = $1', [name]);
  return res.rows[0]?.subject_id ?? null;
}

async function run(apply: boolean): Promise<void> {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Không thấy DATABASE_URL / DIRECT_URL trong .env');

  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  const log: ChangeLog = { applied_at: new Date().toISOString(), created_subject_ids: [], changes: [] };

  try {
    await client.query('BEGIN');

    const subjectIds = new Map<string, string>();
    for (const name of [SUBJECT_PROGRAMMING, SUBJECT_POLITICS]) {
      let id = await findSubjectId(client, name);
      if (!id && name === SUBJECT_POLITICS) {
        const created = await client.query<{ subject_id: string }>(
          `INSERT INTO subjects (name, code, is_active) VALUES ($1, 'POLI', true) RETURNING subject_id`,
          [name]
        );
        id = created.rows[0].subject_id;
        log.created_subject_ids.push(id);
        console.log(`  + Thêm môn "${name}" (${id})`);
      }
      if (!id) throw new Error(`Thiếu môn "${name}" trong bảng subjects`);
      subjectIds.set(name, id);
    }

    for (const edit of GROUP_A_EDITS) {
      const found = await client.query<{
        course_id: string;
        title: string;
        description: string | null;
        subject_id: string | null;
        updated_at: Date;
      }>(
        `SELECT course_id, title, description, subject_id, updated_at FROM courses WHERE course_id::text LIKE $1`,
        [`${edit.prefix}%`]
      );
      if (found.rows.length !== 1) {
        console.warn(`  ! Bỏ qua ${edit.prefix}: tìm thấy ${found.rows.length} khóa`);
        continue;
      }
      const row = found.rows[0];
      if (row.title !== edit.expectTitle) {
        console.warn(`  ! Bỏ qua ${edit.prefix}: tiêu đề đã đổi thành "${row.title}" (mong đợi "${edit.expectTitle}")`);
        continue;
      }

      const after = {
        title: edit.title ?? row.title,
        description: edit.description,
        subject_id: edit.subject ? (subjectIds.get(edit.subject) ?? row.subject_id) : row.subject_id
      };

      await client.query(
        `UPDATE courses SET title = $2, description = $3, subject_id = $4, updated_at = now() WHERE course_id = $1`,
        [row.course_id, after.title, after.description, after.subject_id]
      );

      log.changes.push({
        course_id: row.course_id,
        before: {
          title: row.title,
          description: row.description,
          subject_id: row.subject_id,
          updated_at: row.updated_at.toISOString()
        },
        after
      });
      console.log(`  ~ ${edit.prefix}  "${row.title}"${after.title !== row.title ? `  ➜  "${after.title}"` : ''}`);
    }

    if (!apply) {
      await client.query('ROLLBACK');
      console.log(`\nCHẠY THỬ: sẽ sửa ${log.changes.length} khóa. Chưa ghi gì. Thêm --apply để ghi thật.`);
      return;
    }

    await client.query('COMMIT');
    const dir = path.resolve(__dirname, '../backups/catalog');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `changes-group-a-${log.applied_at.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(log, null, 2), 'utf-8');
    console.log(`\nĐã ghi ${log.changes.length} khóa. Nhật ký hoàn tác: ${file}`);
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
