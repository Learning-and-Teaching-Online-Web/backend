import type { Prisma } from '@prisma/client';
import type { AdvisorCourseType, AdvisorIndexChunk } from '../types/advisor.types';
import { hashContent } from '../utils/advisorText';

/**
 * Dựng văn bản công khai để lập chỉ mục ngữ nghĩa cho Khóa học / Gia sư [BE-ADV-03].
 *
 * Nguyên tắc an toàn (Quy tắc #4, #6, #7, #12):
 *  - CHỈ đọc các trường trong danh sách trắng bên dưới. Giá, trạng thái, còn chỗ, rating KHÔNG vào chỉ mục.
 *  - Không bao giờ đọc ai_summary, transcript, video_url, file_url, SĐT, địa chỉ, CCCD, ngày sinh.
 *  - Mô tả do gia sư viết là DỮ LIỆU: được làm sạch (bỏ link, email, số điện thoại, thẻ HTML) và giới hạn độ dài.
 *  - Khóa học/gia sư không còn công khai ➜ trả mảng rỗng để Indexer xóa khỏi chỉ mục.
 */

export const MAX_CHUNK_CHARS = 800;
export const MAX_COURSE_CHUNKS = 3;

const MAX_TITLE_CHARS = 120;
const MAX_SHORT_FIELD_CHARS = 60;
const MAX_DESCRIPTION_CHARS = 900;
const MAX_LESSONS_CHARS = 500;
const MAX_LESSON_TITLE_CHARS = 80;
const MAX_TUTOR_COURSES = 8;

// ---------------------------------------------------------------------------
// Danh sách trắng trường dữ liệu khi truy vấn Prisma (Indexer dùng trực tiếp)
// ---------------------------------------------------------------------------

export const COURSE_INDEX_SELECT = {
  course_id: true,
  title: true,
  description: true,
  level: true,
  type: true,
  status: true,
  total_sessions: true,
  duration_minutes: true,
  max_students: true,
  subject_relation: { select: { name: true } },
  tutor: {
    select: {
      major: true,
      university: true,
      current_role: true,
      experience_years: true,
      verified_status: true,
      user: { select: { status: true } }
    }
  },
  lessons: {
    where: { approval_status: 'approved' },
    select: { title: true, order_index: true },
    orderBy: { order_index: 'asc' }
  }
} satisfies Prisma.CourseSelect;

export const TUTOR_INDEX_SELECT = {
  tutor_id: true,
  major: true,
  university: true,
  current_role: true,
  experience_years: true,
  teaching_mode: true,
  grade_levels: true,
  verified_status: true,
  user: { select: { status: true } },
  courses: {
    where: { status: 'published' },
    select: { title: true, status: true, subject_relation: { select: { name: true } } }
  }
} satisfies Prisma.TutorProfileSelect;

export type CourseIndexPayload = Prisma.CourseGetPayload<{ select: typeof COURSE_INDEX_SELECT }>;
export type TutorIndexPayload = Prisma.TutorProfileGetPayload<{ select: typeof TUTOR_INDEX_SELECT }>;

// ---------------------------------------------------------------------------
// Kiểu dữ liệu đầu vào (cố ý rộng hơn payload để test và tái sử dụng dễ dàng)
// ---------------------------------------------------------------------------

type Nullable<T> = T | null | undefined;

export interface CourseIndexSource {
  course_id: string;
  title: string;
  description?: Nullable<string>;
  level?: Nullable<string>;
  type: AdvisorCourseType;
  status?: Nullable<string>;
  total_sessions?: Nullable<number>;
  duration_minutes?: Nullable<number>;
  max_students?: Nullable<number>;
  subject_relation?: Nullable<{ name?: Nullable<string> }>;
  tutor?: Nullable<{
    major?: Nullable<string>;
    university?: Nullable<string>;
    current_role?: Nullable<string>;
    experience_years?: Nullable<number>;
    verified_status?: Nullable<string>;
    user?: Nullable<{ status?: Nullable<string> }>;
  }>;
  lessons?: Nullable<ReadonlyArray<{ title?: Nullable<string>; order_index?: Nullable<number> }>>;
}

export interface TutorIndexSource {
  tutor_id: string;
  major?: Nullable<string>;
  university?: Nullable<string>;
  current_role?: Nullable<string>;
  experience_years?: Nullable<number>;
  teaching_mode?: Nullable<string>;
  grade_levels?: Nullable<ReadonlyArray<string>>;
  verified_status?: Nullable<string>;
  user?: Nullable<{ status?: Nullable<string> }>;
  courses?: Nullable<
    ReadonlyArray<{
      title?: Nullable<string>;
      status?: Nullable<string>;
      subject_relation?: Nullable<{ name?: Nullable<string> }>;
    }>
  >;
}

// ---------------------------------------------------------------------------
// Làm sạch & cắt văn bản
// ---------------------------------------------------------------------------

const URL_PATTERN = /(?:https?:\/\/|www\.)\S+/gi;
const EMAIL_PATTERN = /[\w.+-]+@[\w-]+(?:\.[\w-]+)+/g;
// Số điện thoại Việt Nam: 0xxxxxxxxx, +84xxxxxxxxx, có thể ngăn cách bằng dấu cách, chấm, gạch ngang.
const PHONE_PATTERN = /(?:\+?84|0)(?:[\s.-]?\d){8,10}/g;
const HTML_TAG_PATTERN = /<[^>]*>/g;
// Ký tự điều khiển (trừ xuống dòng/tab sẽ được gộp khoảng trắng sau đó).
// eslint-disable-next-line no-control-regex
const CONTROL_CHAR_PATTERN = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F]/g;

/** Cắt chuỗi tại ranh giới từ, không vượt quá maxChars. */
export function truncateAtWord(text: string, maxChars: number): string {
  if (text.length <= maxChars) {
    return text;
  }
  const cut = text.lastIndexOf(' ', maxChars);
  const end = cut >= maxChars * 0.5 ? cut : maxChars;
  return text.slice(0, end).trim();
}

/**
 * Làm sạch văn bản do người dùng/gia sư viết trước khi đưa vào chỉ mục:
 * bỏ thẻ HTML, link, email, số điện thoại, ký tự điều khiển; gộp khoảng trắng; giới hạn độ dài.
 */
export function sanitizeIndexText(value: Nullable<string>, maxChars: number): string {
  if (typeof value !== 'string') {
    return '';
  }
  const cleaned = value
    .replace(CONTROL_CHAR_PATTERN, ' ')
    .replace(HTML_TAG_PATTERN, ' ')
    .replace(URL_PATTERN, ' ')
    .replace(EMAIL_PATTERN, ' ')
    .replace(PHONE_PATTERN, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return truncateAtWord(cleaned, maxChars);
}

/** Chia văn bản thành các đoạn ≤ budget ký tự, ưu tiên cắt ở dấu cách. */
function splitByBudget(text: string, budget: number): string[] {
  const pieces: string[] = [];
  let rest = text.trim();
  while (rest.length > 0) {
    if (rest.length <= budget) {
      pieces.push(rest);
      break;
    }
    const cut = rest.lastIndexOf(' ', budget);
    const end = cut >= budget * 0.5 ? cut : budget;
    pieces.push(rest.slice(0, end).trim());
    rest = rest.slice(end).trim();
  }
  return pieces;
}

function toChunk(
  entityType: AdvisorIndexChunk['entity_type'],
  entityKey: string,
  chunkIndex: number,
  content: string
): AdvisorIndexChunk {
  return {
    entity_type: entityType,
    entity_key: entityKey,
    chunk_index: chunkIndex,
    content,
    content_hash: hashContent(content)
  };
}

// ---------------------------------------------------------------------------
// Điều kiện công khai
// ---------------------------------------------------------------------------

/** Khóa published của gia sư approved và tài khoản active (Quy tắc #1). */
export function isCourseIndexable(course: CourseIndexSource): boolean {
  return (
    course.status === 'published' &&
    course.tutor?.verified_status === 'approved' &&
    course.tutor?.user?.status === 'active'
  );
}

/** Gia sư approved và tài khoản active. */
export function isTutorIndexable(tutor: TutorIndexSource): boolean {
  return tutor.verified_status === 'approved' && tutor.user?.status === 'active';
}

// ---------------------------------------------------------------------------
// Khóa học
// ---------------------------------------------------------------------------

const COURSE_TYPE_LABELS: Record<AdvisorCourseType, string> = {
  online: 'Online live (học trực tuyến có giáo viên theo lịch cố định)',
  video: 'Video tự học (xem bài giảng quay sẵn, học theo thời gian rảnh)',
  offline: 'Offline (gia sư dạy trực tiếp tại nhà hoặc trung tâm)'
};

function describeTutorForCourse(tutor: NonNullable<CourseIndexSource['tutor']>): string {
  const role = sanitizeIndexText(tutor.current_role, MAX_SHORT_FIELD_CHARS);
  const major = sanitizeIndexText(tutor.major, MAX_SHORT_FIELD_CHARS);
  const university = sanitizeIndexText(tutor.university, MAX_SHORT_FIELD_CHARS);
  const years = typeof tutor.experience_years === 'number' && tutor.experience_years > 0 ? tutor.experience_years : 0;

  const parts = [
    role,
    major ? `ngành ${major}` : '',
    university ? `trường ${university}` : '',
    years > 0 ? `${years} năm kinh nghiệm giảng dạy` : ''
  ].filter(Boolean);

  return parts.length > 0 ? `Gia sư: ${parts.join(', ')}.` : '';
}

function describeSchedule(course: CourseIndexSource, lessonCount: number): string {
  if (course.type === 'video') {
    return lessonCount > 0 ? `Gồm ${lessonCount} bài học video.` : '';
  }

  const parts: string[] = [];
  if (typeof course.total_sessions === 'number' && course.total_sessions > 0) {
    parts.push(`gồm ${course.total_sessions} buổi`);
  }
  if (typeof course.duration_minutes === 'number' && course.duration_minutes > 0) {
    parts.push(`mỗi buổi ${course.duration_minutes} phút`);
  }
  if (typeof course.max_students === 'number' && course.max_students > 0) {
    parts.push(course.max_students === 1 ? 'học 1 kèm 1' : `học nhóm tối đa ${course.max_students} học viên`);
  }
  return parts.length > 0 ? `Lớp ${parts.join(', ')}.` : '';
}

function describeLessons(course: CourseIndexSource): { text: string; count: number } {
  const titles = [...(course.lessons ?? [])]
    .sort((a, b) => (a.order_index ?? 0) - (b.order_index ?? 0))
    .map((lesson) => sanitizeIndexText(lesson.title, MAX_LESSON_TITLE_CHARS))
    .filter(Boolean);

  if (titles.length === 0) {
    return { text: '', count: 0 };
  }
  return { text: truncateAtWord(`Nội dung các bài học: ${titles.join('; ')}.`, MAX_LESSONS_CHARS), count: titles.length };
}

/**
 * Dựng 1–3 chunk (≤ 800 ký tự mỗi chunk) cho một khóa học công khai.
 * Khóa không công khai ➜ [] (Indexer sẽ xóa khỏi chỉ mục).
 */
export function buildCourseDocs(course: CourseIndexSource): AdvisorIndexChunk[] {
  if (!isCourseIndexable(course)) {
    return [];
  }

  const title = sanitizeIndexText(course.title, MAX_TITLE_CHARS);
  if (!title) {
    return [];
  }

  const subject = sanitizeIndexText(course.subject_relation?.name, MAX_SHORT_FIELD_CHARS);
  const level = sanitizeIndexText(course.level, MAX_SHORT_FIELD_CHARS);
  const lessons = describeLessons(course);

  const header = [
    `Khóa học: ${title}.`,
    subject ? `Môn: ${subject}.` : '',
    level ? `Trình độ: ${level}.` : '',
    `Hình thức: ${COURSE_TYPE_LABELS[course.type] ?? COURSE_TYPE_LABELS.online}.`,
    describeSchedule(course, lessons.count),
    course.tutor ? describeTutorForCourse(course.tutor) : ''
  ]
    .filter(Boolean)
    .join(' ');

  const description = sanitizeIndexText(course.description, MAX_DESCRIPTION_CHARS);
  const rest = [description, lessons.text].filter(Boolean).join(' ');

  const chunks: string[] = [];
  const continuationPrefix = `Khóa học: ${title}. `;

  // Chunk 0: tiêu đề + thông tin chính, nếu còn chỗ thì thêm phần đầu của mô tả.
  const firstBudget = MAX_CHUNK_CHARS - header.length - 1;
  let remaining = rest;
  if (remaining && firstBudget >= 80) {
    const [firstPiece, ...others] = splitByBudget(remaining, firstBudget);
    chunks.push(`${header} ${firstPiece}`);
    remaining = others.join(' ');
  } else {
    chunks.push(truncateAtWord(header, MAX_CHUNK_CHARS));
  }

  // Chunk 1, 2: phần còn lại, mỗi chunk đều mở đầu bằng tên khóa học để vẫn đủ ngữ cảnh khi tìm kiếm.
  if (remaining) {
    const budget = MAX_CHUNK_CHARS - continuationPrefix.length;
    for (const piece of splitByBudget(remaining, budget)) {
      if (chunks.length >= MAX_COURSE_CHUNKS) break;
      chunks.push(`${continuationPrefix}${piece}`);
    }
  }

  return chunks.map((content, index) => toChunk('course', course.course_id, index, content));
}

// ---------------------------------------------------------------------------
// Gia sư
// ---------------------------------------------------------------------------

const TEACHING_MODE_LABELS: Record<string, string> = {
  online: 'dạy online qua video call',
  offline: 'dạy trực tiếp tại nhà (offline)',
  both: 'dạy cả online và offline tại nhà'
};

function formatGradeLevels(gradeLevels: ReadonlyArray<string>): string {
  const grades = gradeLevels
    .map((value) => Number(/(\d{1,2})/.exec(value)?.[1]))
    .filter((grade) => Number.isInteger(grade) && grade >= 1 && grade <= 12);
  const unique = [...new Set(grades)].sort((a, b) => a - b);
  return unique.length > 0 ? `Lớp ${unique.join(', ')}` : '';
}

/**
 * Dựng 1 chunk (≤ 800 ký tự) mô tả chuyên môn công khai của gia sư.
 * Không có SĐT, địa chỉ, CCCD, ngày sinh, tên thật. Gia sư không công khai ➜ [].
 */
export function buildTutorDocs(tutor: TutorIndexSource): AdvisorIndexChunk[] {
  if (!isTutorIndexable(tutor)) {
    return [];
  }

  const role = sanitizeIndexText(tutor.current_role, MAX_SHORT_FIELD_CHARS);
  const major = sanitizeIndexText(tutor.major, MAX_SHORT_FIELD_CHARS);
  const university = sanitizeIndexText(tutor.university, MAX_SHORT_FIELD_CHARS);
  const years = typeof tutor.experience_years === 'number' && tutor.experience_years > 0 ? tutor.experience_years : 0;
  const grades = formatGradeLevels(tutor.grade_levels ?? []);
  const mode = tutor.teaching_mode ? TEACHING_MODE_LABELS[tutor.teaching_mode] : undefined;

  const publishedCourses = (tutor.courses ?? []).filter((course) => course.status === 'published');
  const subjects = [
    ...new Set(
      publishedCourses
        .map((course) => sanitizeIndexText(course.subject_relation?.name, MAX_SHORT_FIELD_CHARS))
        .filter(Boolean)
    )
  ];
  const courseTitles = publishedCourses
    .map((course) => sanitizeIndexText(course.title, MAX_LESSON_TITLE_CHARS))
    .filter(Boolean)
    .slice(0, MAX_TUTOR_COURSES);

  const profileParts = [
    role ? `Gia sư ${role}` : '',
    major ? `ngành ${major}` : '',
    university ? `trường ${university}` : ''
  ].filter(Boolean);

  const sentences = [
    profileParts.length > 0 ? `${profileParts.join(', ')}.` : '',
    years > 0 ? `Kinh nghiệm giảng dạy ${years} năm.` : '',
    grades ? `Nhận dạy khối: ${grades}.` : '',
    mode ? `Hình thức: ${mode}.` : '',
    subjects.length > 0 ? `Các môn đang dạy: ${subjects.join(', ')}.` : '',
    courseTitles.length > 0 ? `Khóa học tiêu biểu: ${courseTitles.join('; ')}.` : ''
  ].filter(Boolean);

  // Cần ít nhất một thông tin chuyên môn thật; chỉ có hình thức dạy thì không đáng để lập chỉ mục.
  const hasSubstance = Boolean(profileParts.length > 0 || grades || subjects.length > 0 || courseTitles.length > 0);
  if (!hasSubstance) {
    return [];
  }

  const content = truncateAtWord(sentences.join(' '), MAX_CHUNK_CHARS);
  return [toChunk('tutor', tutor.tutor_id, 0, content)];
}

// Kiểm tra lúc biên dịch: kết quả Prisma theo *_INDEX_SELECT phải khớp kiểu đầu vào của bộ dựng văn bản.
export function toCourseIndexSource(payload: CourseIndexPayload): CourseIndexSource {
  return payload;
}

export function toTutorIndexSource(payload: TutorIndexPayload): TutorIndexSource {
  return payload;
}
