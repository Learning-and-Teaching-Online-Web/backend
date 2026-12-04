/**
 * Đợt 2 (nhóm E): thêm 10 khóa học DEMO đã publish để chatbox tư vấn có dữ liệu đa dạng
 * (Toán, Tiếng Anh, Lý, Hóa, Văn, Tin học; online live + video).
 *
 * - Khóa online: có course_days + toàn bộ buổi học trong course_schedules (bắt đầu 14/12/2026, giờ VN).
 * - Khóa video: có 3 bài giảng. video_url dùng TẠM một link YouTube đã có sẵn trong DB (không phải nội dung thật).
 * - Chạy lại nhiều lần an toàn: khóa nào đã có (cùng gia sư + tiêu đề) thì bỏ qua.
 * - Mặc định là chạy thử; thêm --apply để ghi. Nhật ký: backups/catalog/changes-group-e-<thời điểm>.json
 *   ➜ hoàn tác bằng restore-catalog.ts (chỉ xóa khóa chưa ai đặt chỗ).
 *
 * Chạy thử : npx tsx scripts/fix-catalog-group-e.ts
 * Ghi thật : npx tsx scripts/fix-catalog-group-e.ts --apply
 */
import { Pool } from 'pg';
import * as fs from 'fs';
import * as path from 'path';
import * as dotenv from 'dotenv';

dotenv.config({ path: path.resolve(__dirname, '../.env') });

type Day = 'mon' | 'tue' | 'wed' | 'thu' | 'fri' | 'sat' | 'sun';
const DAY_INDEX: Record<Day, number> = { sun: 0, mon: 1, tue: 2, wed: 3, thu: 4, fri: 5, sat: 6 };
const VN_OFFSET_HOURS = 7;
const START_DATE = '2026-12-14'; // thứ Hai, sau ngày chạy script
const PLACEHOLDER_VIDEO_URL = 'https://www.youtube.com/watch?v=70j3UJO-_uY';

interface DemoCourse {
  title: string;
  description: string;
  subject: string;
  tutorId: string;
  level: 'Beginner' | 'Intermediate' | 'Advanced';
  price: number;
  thumbSeed: number;
  online?: { days: Day[]; time: string; sessions: number; minutes: number; maxStudents: number };
  lessons?: string[];
}

const T = {
  nguyenLe: '0d7ce975-1eca-4751-b2c9-8f0bd26ce8ae',
  thayThay: '4f82d6dc-f09a-4027-969e-db3c82753a42',
  leBap: '20ed507e-998b-4b50-a5bc-d89af7b3976f',
  dobow: 'f7a5316d-8918-40da-a3dd-0e103a47f4c3',
  nguyenCan: 'aa3f734e-ec51-4350-83ff-35d0845dcd47',
  ptit: '3f0ed148-5d2c-4e7c-9088-8000ae0f239b'
};

export const DEMO_COURSES: DemoCourse[] = [
  {
    title: 'Toán 9 luyện thi vào lớp 10',
    description:
      'Lớp học trực tuyến nhóm nhỏ cho học sinh lớp 9 chuẩn bị thi vào lớp 10: ôn lại kiến thức đại số, hình học trọng tâm, luyện đề theo cấu trúc thi và sửa lỗi sai từng bạn. Phù hợp với học sinh bị hổng kiến thức và cần ôn lại từ nền tảng.',
    subject: 'Toán học',
    tutorId: T.nguyenLe,
    level: 'Intermediate',
    price: 1800000,
    thumbSeed: 21,
    online: { days: ['mon', 'wed', 'fri'], time: '19:00', sessions: 15, minutes: 90, maxStudents: 8 }
  },
  {
    title: 'Toán 6 lấy lại căn bản',
    description:
      'Khóa video giúp học sinh lớp 6 mất gốc lấy lại nền tảng Toán: số tự nhiên, phân số, số thập phân và hình học cơ bản. Học theo tốc độ riêng, xem lại bao nhiêu lần tùy ý.',
    subject: 'Toán học',
    tutorId: T.nguyenLe,
    level: 'Beginner',
    price: 400000,
    thumbSeed: 22,
    lessons: ['Bài 1: Số tự nhiên và các phép tính', 'Bài 2: Phân số và số thập phân', 'Bài 3: Hình học cơ bản']
  },
  {
    title: 'Toán 12 luyện thi THPT Quốc gia',
    description:
      'Lớp luyện thi Toán THPT Quốc gia theo chuyên đề: hàm số, mũ – logarit, tích phân, hình học không gian và số phức. Mỗi tuần có đề luyện bấm giờ và chữa chi tiết, hướng đến mục tiêu từ 8 điểm trở lên.',
    subject: 'Toán học',
    tutorId: T.nguyenLe,
    level: 'Advanced',
    price: 3200000,
    thumbSeed: 23,
    online: { days: ['tue', 'thu'], time: '19:30', sessions: 24, minutes: 90, maxStudents: 10 }
  },
  {
    title: 'Tiếng Anh giao tiếp cho người đi làm',
    description:
      'Lớp tiếng Anh giao tiếp buổi tối dành cho người đi làm bận rộn: họp, email, thuyết trình ngắn và giao tiếp với đồng nghiệp nước ngoài. Học nhóm nhỏ, tập trung nói nhiều hơn học lý thuyết.',
    subject: 'Tiếng Anh',
    tutorId: T.thayThay,
    level: 'Intermediate',
    price: 2400000,
    thumbSeed: 24,
    online: { days: ['tue', 'thu'], time: '20:00', sessions: 20, minutes: 60, maxStudents: 6 }
  },
  {
    title: 'IELTS 6.5 trong 3 tháng',
    description:
      'Lộ trình luyện IELTS 3 tháng với mục tiêu 6.5: luyện đủ 4 kỹ năng Nghe, Nói, Đọc, Viết, có bài thi thử và nhận xét bài viết từng tuần. Dành cho bạn đã có vốn tiếng Anh nền tảng.',
    subject: 'Tiếng Anh',
    tutorId: T.leBap,
    level: 'Advanced',
    price: 5500000,
    thumbSeed: 25,
    online: { days: ['mon', 'wed', 'fri'], time: '19:30', sessions: 30, minutes: 90, maxStudents: 6 }
  },
  {
    title: 'Tiếng Anh cho trẻ em qua bài hát',
    description:
      'Khóa video giúp trẻ em làm quen tiếng Anh qua bài hát và trò chơi: từ vựng theo chủ đề, mẫu câu đơn giản và phát âm chuẩn. Phù hợp với bé còn ngại giao tiếp, học cùng ba mẹ tại nhà.',
    subject: 'Tiếng Anh',
    tutorId: T.dobow,
    level: 'Beginner',
    price: 350000,
    thumbSeed: 26,
    lessons: ['Bài 1: Chào hỏi và giới thiệu bản thân', 'Bài 2: Màu sắc và con vật', 'Bài 3: Gia đình của em']
  },
  {
    title: 'Vật lý 12 chuyên đề điện xoay chiều',
    description:
      'Chuyên đề điện xoay chiều cho học sinh lớp 12: mạch RLC, cộng hưởng, công suất và máy biến áp. Có phương pháp giải nhanh và bài tập trắc nghiệm theo mức độ từ cơ bản đến vận dụng cao.',
    subject: 'Vật lý',
    tutorId: T.nguyenCan,
    level: 'Advanced',
    price: 1500000,
    thumbSeed: 27,
    online: { days: ['sat'], time: '09:00', sessions: 12, minutes: 90, maxStudents: 8 }
  },
  {
    title: 'Hóa 10 nền tảng',
    description:
      'Khóa video Hóa học lớp 10 từ đầu: cấu tạo nguyên tử, bảng tuần hoàn, liên kết hóa học và phản ứng oxi hóa – khử. Giải thích dễ hiểu kèm bài tập mẫu cho học sinh mới bắt đầu.',
    subject: 'Hóa học',
    tutorId: T.ptit,
    level: 'Beginner',
    price: 600000,
    thumbSeed: 28,
    lessons: ['Bài 1: Cấu tạo nguyên tử', 'Bài 2: Bảng tuần hoàn các nguyên tố', 'Bài 3: Liên kết hóa học']
  },
  {
    title: 'Ngữ văn 12 viết nghị luận',
    description:
      'Lớp luyện viết nghị luận xã hội và nghị luận văn học cho học sinh lớp 12: cách lập dàn ý, mở bài – kết bài, dẫn chứng và diễn đạt. Có chấm chữa bài viết từng bạn sau mỗi buổi.',
    subject: 'Văn học',
    tutorId: T.dobow,
    level: 'Intermediate',
    price: 1600000,
    thumbSeed: 29,
    online: { days: ['wed', 'sun'], time: '19:00', sessions: 12, minutes: 90, maxStudents: 8 }
  },
  {
    title: 'Tin học văn phòng Word, Excel',
    description:
      'Khóa video tin học văn phòng cho người mới: soạn thảo văn bản Word, bảng tính Excel, hàm cơ bản và trình bày báo cáo. Phù hợp với sinh viên và người đi làm cần thành thạo công cụ văn phòng.',
    subject: 'Tin học',
    tutorId: T.ptit,
    level: 'Beginner',
    price: 250000,
    thumbSeed: 30,
    lessons: ['Bài 1: Soạn thảo văn bản với Word', 'Bài 2: Bảng tính Excel cơ bản', 'Bài 3: Các hàm thường dùng trong Excel']
  }
];

interface Session {
  number: number;
  start: Date;
  end: Date;
}

/** Sinh các buổi học theo giờ Việt Nam, bắt đầu từ START_DATE. */
export function generateSessions(days: Day[], time: string, sessions: number, minutes: number): Session[] {
  const [hour, minute] = time.split(':').map(Number);
  const [y, m, d] = START_DATE.split('-').map(Number);
  const wanted = new Set(days.map((day) => DAY_INDEX[day]));
  const result: Session[] = [];

  for (let offset = 0; result.length < sessions && offset < 400; offset += 1) {
    const dayStartUtc = Date.UTC(y, m - 1, d + offset, hour - VN_OFFSET_HOURS, minute);
    const vnWeekday = new Date(dayStartUtc + VN_OFFSET_HOURS * 3600_000).getUTCDay();
    if (!wanted.has(vnWeekday)) continue;
    result.push({
      number: result.length + 1,
      start: new Date(dayStartUtc),
      end: new Date(dayStartUtc + minutes * 60_000)
    });
  }
  return result;
}

interface ChangeLog {
  applied_at: string;
  created_subject_ids: string[];
  created_course_ids: string[];
  changes: never[];
}

async function run(apply: boolean): Promise<void> {
  const connectionString = process.env.DIRECT_URL || process.env.DATABASE_URL;
  if (!connectionString) throw new Error('Không thấy DATABASE_URL / DIRECT_URL trong .env');

  const pool = new Pool({ connectionString });
  const client = await pool.connect();
  const log: ChangeLog = {
    applied_at: new Date().toISOString(),
    created_subject_ids: [],
    created_course_ids: [],
    changes: []
  };

  try {
    await client.query('BEGIN');

    for (const course of DEMO_COURSES) {
      const subject = await client.query<{ subject_id: string }>('SELECT subject_id FROM subjects WHERE name = $1', [
        course.subject
      ]);
      if (subject.rows.length !== 1) throw new Error(`Không thấy môn "${course.subject}"`);

      const tutor = await client.query<{ verified_status: string }>(
        'SELECT verified_status FROM tutor_profiles WHERE tutor_id = $1',
        [course.tutorId]
      );
      if (tutor.rows[0]?.verified_status !== 'approved') {
        throw new Error(`Gia sư ${course.tutorId} không tồn tại hoặc chưa được duyệt`);
      }

      const exists = await client.query('SELECT 1 FROM courses WHERE tutor_id = $1 AND title = $2', [
        course.tutorId,
        course.title
      ]);
      if (exists.rows.length > 0) {
        console.log(`  = Đã có, bỏ qua: ${course.title}`);
        continue;
      }

      const online = course.online;
      const created = await client.query<{ course_id: string }>(
        `INSERT INTO courses
           (tutor_id, subject_id, title, description, level, type, status, thumbnail_url,
            price, start_date, schedule_time, duration_minutes, max_students, total_sessions)
         VALUES ($1,$2,$3,$4,$5,$6,'published',$7,$8,$9,$10,$11,$12,$13)
         RETURNING course_id`,
        [
          course.tutorId,
          subject.rows[0].subject_id,
          course.title,
          course.description,
          course.level,
          online ? 'online' : 'video',
          `https://picsum.photos/600/400?${course.thumbSeed}`,
          course.price,
          online ? START_DATE : null,
          online ? online.time : null,
          online ? online.minutes : 60,
          online ? online.maxStudents : 100,
          online ? online.sessions : (course.lessons?.length ?? 1)
        ]
      );
      const courseId = created.rows[0].course_id;
      log.created_course_ids.push(courseId);

      if (online) {
        for (const day of online.days) {
          await client.query('INSERT INTO course_days (course_id, day_of_week) VALUES ($1, $2)', [courseId, day]);
        }
        for (const s of generateSessions(online.days, online.time, online.sessions, online.minutes)) {
          await client.query(
            `INSERT INTO course_schedules
               (course_id, session_number, title, room_id, start_time, end_time, max_slot, booked_count)
             VALUES ($1,$2,$3,$4,$5,$6,$7,0)`,
            [courseId, s.number, `Buổi ${s.number}`, `room_${courseId}_s${s.number}`, s.start, s.end, online.maxStudents]
          );
        }
      } else {
        let order = 1;
        for (const lessonTitle of course.lessons ?? []) {
          await client.query(
            'INSERT INTO course_lessons (course_id, title, video_url, order_index) VALUES ($1,$2,$3,$4)',
            [courseId, lessonTitle, PLACEHOLDER_VIDEO_URL, order]
          );
          order += 1;
        }
      }

      console.log(
        `  + ${(online ? 'online' : 'video').padEnd(6)} ${course.price.toLocaleString('vi-VN').padStart(10)}đ  ${course.title}`
      );
    }

    if (!apply) {
      await client.query('ROLLBACK');
      console.log(`\nCHẠY THỬ: sẽ thêm ${log.created_course_ids.length} khóa. Chưa ghi gì. Thêm --apply để ghi thật.`);
      return;
    }

    await client.query('COMMIT');
    const dir = path.resolve(__dirname, '../backups/catalog');
    fs.mkdirSync(dir, { recursive: true });
    const file = path.join(dir, `changes-group-e-${log.applied_at.replace(/[:.]/g, '-')}.json`);
    fs.writeFileSync(file, JSON.stringify(log, null, 2), 'utf-8');
    console.log(`\nĐã thêm ${log.created_course_ids.length} khóa. Nhật ký hoàn tác: ${file}`);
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
