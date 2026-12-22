import type { CourseLesson } from '@prisma/client';
import {
  courseRepository,
  sanitizeCourseLessonsForListing,
  type LessonProgressDetailRecord
} from '../repositories/course.repository';
import { tutorRepository } from '../repositories/tutor.repository';
import { prisma } from '../config/prisma';
import { markDirty } from './advisorIndexer.service';
import { lessonSummaryService } from './lessonSummary.service';
import { requireNonEmptyText, validateFiniteNumber } from '../utils/inputValidation.util';
import {
  DayOfWeek,
  GenerateSessionsInput,
  SessionRecord
} from '../types/course.types';
import {
  CourseServiceError,
  type LessonAiSummaryData,
  type LessonSummaryDetailResponse,
  type LessonSummaryTimestamp,
  type LessonVisibilityOptions,
  type LocalTempMediaFile,
  type TriggerSummarizeResponse,
  type UpdateLessonSummaryPayload
} from '../types/lessonSummary.types';

export { CourseServiceError };

export interface UploadedLessonMedia {
  path: string;
  mimetype: string;
  originalname?: string;
}

export interface LessonMutationInput {
  title?: string;
  description?: string;
  video_url?: string;
  order_index?: number | string;
  auto_summarize?: boolean | string;
  duration_seconds?: number | string;
}

function parseBooleanFlag(value: unknown): boolean {
  if (typeof value === 'boolean') return value;
  if (typeof value === 'string') {
    const normalized = value.trim().toLowerCase();
    return normalized === 'true' || normalized === '1' || normalized === 'yes';
  }
  return false;
}

function toTempMediaFile(uploadedFile?: UploadedLessonMedia): LocalTempMediaFile | undefined {
  if (!uploadedFile?.path) return undefined;
  return {
    filePath: uploadedFile.path,
    mimeType: uploadedFile.mimetype || 'video/mp4',
    displayName: uploadedFile.originalname,
    cleanupTempFile: true
  };
}

function dispatchBackgroundLessonSummary(params: {
  lessonId: string;
  title?: string;
  videoUrl?: string;
  tempFile?: LocalTempMediaFile;
  durationSeconds?: number;
}): void {
  void lessonSummaryService
    .processLessonSummary(params)
    .catch((err: unknown) => {
      console.error('[courseService] Background lesson summarization failed:', err);
    });
}

function toPublicLessonView(lesson: CourseLesson) {
  return sanitizeCourseLessonsForListing([lesson], {
    includeUnapproved: true,
    canViewApprovedVideoUrl: true,
    canViewUnapprovedVideoUrl: true
  })[0];
}

export function filterApprovedLessons<T extends { approval_status?: string | null }>(
  lessons: ReadonlyArray<T>
): T[] {
  return lessons.filter((lesson) => (lesson.approval_status ?? 'approved') === 'approved');
}

/**
 * Đảm bảo khóa học Video đang ở trạng thái `published` luôn có ít nhất 1 bài giảng được Admin duyệt.
 * Nếu không còn bài nào `approved`, tự động đưa khóa học về `draft`.
 */
export async function syncVideoCoursePublishEligibility(
  courseId: string
): Promise<{ revertedToDraft: boolean }> {
  const course = await prisma.course.findUnique({
    where: { course_id: courseId },
    select: { type: true, status: true }
  });

  if (course?.type === 'video' && course.status === 'published') {
    const approvedCount = await courseRepository.countApprovedLessons(courseId);
    if (approvedCount === 0) {
      await prisma.course.update({
        where: { course_id: courseId },
        data: { status: 'draft', updated_at: new Date() }
      });
      markDirty('course', courseId);
      return { revertedToDraft: true };
    }
  }

  return { revertedToDraft: false };
}

function normalizeManualSummaryPayload(
  payload: UpdateLessonSummaryPayload,
  existingSummary: LessonAiSummaryData | null
): {
  ai_summary?: LessonAiSummaryData;
  transcript?: string | null;
} {
  const sourceSummary = payload.ai_summary ?? {
    overview: payload.overview,
    key_points: payload.key_points,
    keywords: payload.keywords,
    timestamps: payload.timestamps
  };

  const hasSummaryFields =
    payload.ai_summary !== undefined ||
    payload.overview !== undefined ||
    payload.key_points !== undefined ||
    payload.keywords !== undefined ||
    payload.timestamps !== undefined;

  const hasTranscript = payload.transcript !== undefined;

  if (!hasSummaryFields && !hasTranscript) {
    throw new CourseServiceError(400, 'Cần cung cấp nội dung ai_summary hoặc transcript để cập nhật.');
  }

  let nextSummary: LessonAiSummaryData | undefined;
  if (hasSummaryFields) {
    const overview = (sourceSummary.overview ?? existingSummary?.overview ?? '').trim();
    if (!overview) {
      throw new CourseServiceError(400, 'Nội dung tóm tắt tổng quan (overview) không được để trống.');
    }

    const cleanStrings = (arr: unknown, fallback: string[]): string[] => {
      if (arr === undefined) return fallback;
      if (!Array.isArray(arr)) {
        throw new CourseServiceError(400, 'Danh sách ý chính / từ khóa phải là một mảng chuỗi.');
      }
      return arr
        .map((item) => (typeof item === 'string' ? item.trim() : ''))
        .filter(Boolean);
    };

    let timestamps: LessonSummaryTimestamp[] = existingSummary?.timestamps ?? [];
    if (sourceSummary.timestamps !== undefined) {
      if (!Array.isArray(sourceSummary.timestamps)) {
        throw new CourseServiceError(400, 'Danh sách mốc thời gian (timestamps) không hợp lệ.');
      }
      timestamps = sourceSummary.timestamps
        .filter((item) => Boolean(item && typeof item.title === 'string' && item.title.trim()))
        .map((item) => ({
          time: typeof item.time === 'string' && item.time.trim() ? item.time.trim() : '00:00',
          title: item.title.trim(),
          detail: typeof item.detail === 'string' ? item.detail.trim() : ''
        }));
    }

    nextSummary = {
      overview,
      key_points: cleanStrings(sourceSummary.key_points, existingSummary?.key_points ?? []),
      keywords: cleanStrings(sourceSummary.keywords, existingSummary?.keywords ?? []),
      timestamps
    };
  }

  return {
    ...(nextSummary !== undefined ? { ai_summary: nextSummary } : {}),
    ...(hasTranscript
      ? {
          transcript:
            payload.transcript === null ? null : String(payload.transcript).trim() || null
        }
      : {})
  };
}

export function normalizeDayOfWeek(day: DayOfWeek | string | number): number | null {
  if (typeof day === 'number') {
    if (day >= 0 && day <= 6) return day;
    if (day === 7) return 0;
    return null;
  }
  const str = String(day).trim().toLowerCase();
  switch (str) {
    case '0':
    case 'sun':
    case 'sunday':
    case 'cn':
    case 'chủ nhật':
    case 'chu nhat':
      return 0;
    case '1':
    case 'mon':
    case 'monday':
    case 't2':
    case 'thứ 2':
    case 'thu 2':
    case 'thứ hai':
    case 'thu hai':
      return 1;
    case '2':
    case 'tue':
    case 'tuesday':
    case 't3':
    case 'thứ 3':
    case 'thu 3':
    case 'thứ ba':
    case 'thu ba':
      return 2;
    case '3':
    case 'wed':
    case 'wednesday':
    case 't4':
    case 'thứ 4':
    case 'thu 4':
    case 'thứ tư':
    case 'thu tu':
      return 3;
    case '4':
    case 'thu':
    case 'thursday':
    case 't5':
    case 'thứ 5':
    case 'thu 5':
    case 'thứ năm':
    case 'thu nam':
      return 4;
    case '5':
    case 'fri':
    case 'friday':
    case 't6':
    case 'thứ 6':
    case 'thu 6':
    case 'thứ sáu':
    case 'thu sau':
      return 5;
    case '6':
    case 'sat':
    case 'saturday':
    case 't7':
    case 'thứ 7':
    case 'thu 7':
    case 'thứ bảy':
    case 'thu bay':
      return 6;
    case '7':
      return 0;
    default:
      return null;
  }
}

export function generateSessions(input: GenerateSessionsInput): SessionRecord[];
export function generateSessions(
  startDate: Date | string,
  schedules: (DayOfWeek | string | number)[],
  totalSessions: number,
  durationMinutes?: number,
  scheduleTime?: string,
  maxStudents?: number,
  courseId?: string
): SessionRecord[];
export function generateSessions(
  inputOrStartDate: GenerateSessionsInput | Date | string,
  schedulesArg?: (DayOfWeek | string | number)[],
  totalSessionsArg?: number,
  durationMinutesArg?: number,
  scheduleTimeArg?: string,
  maxStudentsArg?: number,
  courseIdArg?: string
): SessionRecord[] {
  let startDateRaw: Date | string | undefined;
  let totalSessions: number | undefined;
  let schedulesRaw: (DayOfWeek | string | number)[] | undefined;
  let durationMinutes = 60;
  let scheduleTime: string | undefined;
  let maxStudents = 1;
  let courseId: string | undefined;

  if (
    typeof inputOrStartDate === 'object' &&
    inputOrStartDate !== null &&
    !(inputOrStartDate instanceof Date)
  ) {
    const input = inputOrStartDate as GenerateSessionsInput;
    startDateRaw = input.start_date;
    totalSessions = input.total_sessions;
    schedulesRaw = input.schedules;
    durationMinutes = input.duration_minutes ?? 60;
    scheduleTime = input.schedule_time;
    maxStudents = input.max_students ?? 1;
    courseId = input.course_id;
  } else {
    startDateRaw = inputOrStartDate as Date | string;
    schedulesRaw = schedulesArg;
    totalSessions = totalSessionsArg;
    durationMinutes = durationMinutesArg ?? 60;
    scheduleTime = scheduleTimeArg;
    maxStudents = maxStudentsArg ?? 1;
    courseId = courseIdArg;
  }

  // 1. Validate total_sessions
  if (
    totalSessions === undefined ||
    totalSessions === null ||
    typeof totalSessions !== 'number' ||
    isNaN(totalSessions) ||
    totalSessions <= 0
  ) {
    throw new Error('Khóa học phải có tổng số buổi (total_sessions) lớn hơn 0');
  }

  // 2. Validate schedules
  if (!Array.isArray(schedulesRaw) || schedulesRaw.length === 0) {
    throw new Error('Danh sách các thứ trong tuần (schedules) không được để trống');
  }

  const normalizedDays = new Set<number>();
  for (const day of schedulesRaw) {
    const normalized = normalizeDayOfWeek(day);
    if (normalized !== null) {
      normalizedDays.add(normalized);
    }
  }

  if (normalizedDays.size === 0) {
    throw new Error('Không tìm thấy thứ trong tuần hợp lệ trong danh sách schedules');
  }

  // 3. Validate start_date
  if (!startDateRaw) {
    throw new Error('Ngày bắt đầu khóa học (start_date) là bắt buộc');
  }

  let startYear: number;
  let startMonth: number;
  let startDay: number;
  let startHour = 0;
  let startMinute = 0;

  if (typeof startDateRaw === 'string') {
    const trimmed = startDateRaw.trim();
    const dateOnlyMatch = /^(\d{4})-(\d{2})-(\d{2})$/.exec(trimmed);
    if (dateOnlyMatch) {
      startYear = parseInt(dateOnlyMatch[1], 10);
      startMonth = parseInt(dateOnlyMatch[2], 10) - 1;
      startDay = parseInt(dateOnlyMatch[3], 10);
    } else {
      const parsed = new Date(trimmed);
      if (isNaN(parsed.getTime())) {
        throw new Error('Ngày bắt đầu khóa học (start_date) không hợp lệ');
      }
      startYear = parsed.getFullYear();
      startMonth = parsed.getMonth();
      startDay = parsed.getDate();
      startHour = parsed.getHours();
      startMinute = parsed.getMinutes();
    }
  } else if (startDateRaw instanceof Date) {
    if (isNaN(startDateRaw.getTime())) {
      throw new Error('Ngày bắt đầu khóa học (start_date) không hợp lệ');
    }
    startYear = startDateRaw.getFullYear();
    startMonth = startDateRaw.getMonth();
    startDay = startDateRaw.getDate();
    startHour = startDateRaw.getHours();
    startMinute = startDateRaw.getMinutes();
  } else {
    throw new Error('Ngày bắt đầu khóa học (start_date) không hợp lệ');
  }

  // Parse schedule_time if provided
  if (scheduleTime && typeof scheduleTime === 'string') {
    const parts = scheduleTime.trim().split(':');
    if (parts.length >= 2) {
      const h = parseInt(parts[0], 10);
      const m = parseInt(parts[1], 10);
      if (!isNaN(h) && !isNaN(m)) {
        startHour = h;
        startMinute = m;
      }
    }
  }

  if (durationMinutes <= 0) {
    throw new Error('Thời lượng buổi học (duration_minutes) phải lớn hơn 0');
  }

  const currentDate = new Date(startYear, startMonth, startDay, startHour, startMinute, 0, 0);

  const sessions: SessionRecord[] = [];
  const maxIterations = 365 * 5;
  let iterations = 0;

  while (sessions.length < totalSessions && iterations < maxIterations) {
    iterations++;
    const currentDayOfWeek = currentDate.getDay();

    if (normalizedDays.has(currentDayOfWeek)) {
      const sessionStart = new Date(currentDate);
      const sessionEnd = new Date(sessionStart.getTime() + durationMinutes * 60 * 1000);

      sessions.push({
        session_number: sessions.length + 1,
        start_time: sessionStart,
        end_time: sessionEnd,
        booked_count: 0,
        max_slot: maxStudents,
        status: 'upcoming',
        ...(courseId ? { course_id: courseId } : {})
      });
    }

    currentDate.setDate(currentDate.getDate() + 1);
  }

  if (sessions.length < totalSessions) {
    throw new Error('Không thể sinh đủ số buổi học trong khoảng thời gian cho phép');
  }

  return sessions;
}

async function getOrCreateSubjectId(subjectName: string): Promise<string> {
  const name = subjectName.trim();
  let subject = await prisma.subject.findUnique({
    where: { name }
  });
  if (!subject) {
    subject = await prisma.subject.create({
      data: { name }
    });
  }
  return subject.subject_id;
}

function formatScheduleDateTime(date: Date): string {
  const dd = String(date.getDate()).padStart(2, '0');
  const mm = String(date.getMonth() + 1).padStart(2, '0');
  const yyyy = date.getFullYear();
  const hh = String(date.getHours()).padStart(2, '0');
  const mi = String(date.getMinutes()).padStart(2, '0');
  return `${hh}:${mi} ngày ${dd}/${mm}/${yyyy}`;
}

export function findScheduleOverlap(
  candidateSlots: ReadonlyArray<{ start_time: Date | string; end_time: Date | string }>,
  existingSchedules: ReadonlyArray<{
    start_time: Date | string;
    end_time: Date | string;
    status?: string | null;
    course?: { title?: string | null } | null;
    course_title?: string | null;
  }>
): {
  courseTitle: string;
  candidateStart: Date;
  candidateEnd: Date;
  existingStart: Date;
  existingEnd: Date;
} | null {
  for (const cand of candidateSlots) {
    const candStart = new Date(cand.start_time);
    const candEnd = new Date(cand.end_time);
    if (isNaN(candStart.getTime()) || isNaN(candEnd.getTime())) continue;

    for (const exist of existingSchedules) {
      if (exist.status === 'cancelled') continue;
      const existStart = new Date(exist.start_time);
      const existEnd = new Date(exist.end_time);
      if (isNaN(existStart.getTime()) || isNaN(existEnd.getTime())) continue;

      if (existStart.getTime() < candEnd.getTime() && existEnd.getTime() > candStart.getTime()) {
        return {
          courseTitle: exist.course?.title || exist.course_title || 'Khóa học khác',
          candidateStart: candStart,
          candidateEnd: candEnd,
          existingStart: existStart,
          existingEnd: existEnd
        };
      }
    }
  }
  return null;
}

const insertGeneratedCourseSchedules = async (
  courseId: string,
  generated: SessionRecord[]
) => {
  if (!Array.isArray(generated) || generated.length === 0) {
    return;
  }

  const schedulesPayload = generated.map((s) => ({
    course_id: courseId,
    session_number: s.session_number,
    title: `Buổi ${s.session_number}`,
    room_id: `room_${courseId}_s${s.session_number}`,
    start_time: s.start_time,
    end_time: s.end_time,
    max_slot: s.max_slot,
    booked_count: 0,
    status: 'upcoming'
  }));

  await courseRepository.createManySchedules(schedulesPayload);
};

export const courseService = {
  // Create a new course
  async createCourse(userId: string, courseData: any) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Gia sư chưa thiết lập hồ sơ. Vui lòng tạo hồ sơ gia sư trước.');
    }

    const {
      title,
      subject,
      description,
      price,
      type,
      start_date,
      duration_minutes,
      max_students,
      total_sessions,
      level,
      thumbnail_url
    } = courseData;

    // Validations
    if (!title || !subject || price === undefined) {
      throw new Error('Tiêu đề, môn học và giá tiền không được để trống');
    }
    const cleanTitle = requireNonEmptyText(title, 'Tiêu đề khóa học', { minLength: 2, maxLength: 200 });
    const cleanSubject = requireNonEmptyText(subject, 'Môn học', { minLength: 1, maxLength: 100 });
    const numericPrice = validateFiniteNumber(price, 'Giá tiền', { min: 0, max: 100_000_000 });
    const effectiveType = type || 'online';
    if (!['online', 'video', 'offline'].includes(effectiveType)) {
      throw new Error('Loại khóa học không hợp lệ (chỉ chấp nhận online, video hoặc offline)');
    }
    const numericDuration =
      duration_minutes !== undefined && duration_minutes !== null && duration_minutes !== ''
        ? validateFiniteNumber(duration_minutes, 'Thời lượng buổi học (phút)', { min: 15, max: 480, integer: true })
        : 60;
    const numericMaxStudents =
      max_students !== undefined && max_students !== null && max_students !== ''
        ? validateFiniteNumber(max_students, 'Số học viên tối đa', { min: 1, max: 500, integer: true })
        : 1;
    const numericTotalSessions =
      total_sessions !== undefined && total_sessions !== null && total_sessions !== ''
        ? validateFiniteNumber(total_sessions, 'Tổng số buổi học', { min: 1, max: 200, integer: true })
        : 1;
    if (effectiveType === 'video' && courseData.status === 'published') {
      throw new Error(
        'Khóa học Video mới cần thêm ít nhất 1 bài giảng được Admin phê duyệt trước khi xuất bản công khai.'
      );
    }

    const subjectId = await getOrCreateSubjectId(cleanSubject);

    const payload = {
      tutor_id: tutor.tutor_id,
      title: cleanTitle,
      subject_id: subjectId,
      description: typeof description === 'string' ? description.trim() : description,
      price: numericPrice,
      type: effectiveType,
      status: effectiveType === 'video' ? 'draft' : courseData.status || undefined,
      start_date: start_date ? new Date(start_date) : null,
      duration_minutes: numericDuration,
      max_students: numericMaxStudents,
      total_sessions: numericTotalSessions,
      level,
      thumbnail_url
    };

    const courseDays = courseData.course_days || courseData.courseDays;
    let preGeneratedSessions: SessionRecord[] = [];

    if (
      payload.type === 'online' &&
      payload.start_date &&
      Array.isArray(courseDays) &&
      courseDays.length > 0 &&
      payload.total_sessions > 0
    ) {
      preGeneratedSessions = generateSessions({
        start_date: payload.start_date,
        schedules: courseDays,
        total_sessions: payload.total_sessions,
        duration_minutes: payload.duration_minutes || 60,
        schedule_time: courseData.schedule_time || courseData.start_time,
        max_students: payload.max_students || 1
      });

      const existingSchedules = await courseRepository.findSchedulesByTutor(tutor.tutor_id);
      const conflict = findScheduleOverlap(preGeneratedSessions, existingSchedules);
      if (conflict) {
        throw new CourseServiceError(
          409,
          `Lịch dạy bị trùng vào lúc ${formatScheduleDateTime(conflict.candidateStart)} với khóa học "${conflict.courseTitle}"`
        );
      }
    }

    const createdCourse = await courseRepository.insert(payload);

    if (Array.isArray(courseDays)) {
      await courseRepository.syncCourseDays(createdCourse.course_id, courseDays);
    }

    if (preGeneratedSessions.length > 0) {
      await insertGeneratedCourseSchedules(createdCourse.course_id, preGeneratedSessions);
    }

    markDirty('course', createdCourse.course_id);
    return await courseRepository.findById(createdCourse.course_id);
  },

  // Update a course details
  async updateCourse(userId: string, courseId: string, courseData: any) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }

    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new Error('Không tìm thấy khóa học');
    }

    if (course.tutor_id !== tutor.tutor_id) {
      throw new Error('Bạn không có quyền chỉnh sửa khóa học này');
    }

    // Filter fields to update
    const updatePayload: any = {};
    const allowedFields = [
      'title', 'description', 'price', 'type', 'start_date',
      'duration_minutes', 'max_students', 'total_sessions',
      'level', 'status', 'thumbnail_url'
    ];

    if (courseData.subject !== undefined) {
      updatePayload.subject_id = await getOrCreateSubjectId(courseData.subject);
    }

    allowedFields.forEach(field => {
      if (courseData[field] !== undefined) {
        if (field === 'title') {
          updatePayload[field] = requireNonEmptyText(courseData[field], 'Tiêu đề khóa học', { minLength: 2, maxLength: 200 });
        } else if (field === 'price') {
          updatePayload[field] = validateFiniteNumber(courseData[field], 'Giá tiền', { min: 0, max: 100_000_000 });
        } else if (field === 'type') {
          if (!['online', 'video', 'offline'].includes(courseData[field])) {
            throw new Error('Loại khóa học không hợp lệ (chỉ chấp nhận online, video hoặc offline)');
          }
          updatePayload[field] = courseData[field];
        } else if (field === 'start_date') {
          updatePayload[field] = courseData[field] ? new Date(courseData[field]) : null;
        } else if (field === 'duration_minutes') {
          updatePayload[field] = courseData[field]
            ? validateFiniteNumber(courseData[field], 'Thời lượng buổi học (phút)', { min: 15, max: 480, integer: true })
            : null;
        } else if (field === 'max_students') {
          updatePayload[field] = courseData[field]
            ? validateFiniteNumber(courseData[field], 'Số học viên tối đa', { min: 1, max: 500, integer: true })
            : null;
        } else if (field === 'total_sessions') {
          updatePayload[field] = courseData[field]
            ? validateFiniteNumber(courseData[field], 'Tổng số buổi học', { min: 1, max: 200, integer: true })
            : null;
        } else {
          updatePayload[field] = courseData[field];
        }
      }
    });

    const effectiveTypePreCheck = updatePayload.type ?? course.type;
    if (effectiveTypePreCheck === 'video' && updatePayload.status === 'published') {
      const approvedCount = await courseRepository.countApprovedLessons(courseId);
      if (approvedCount === 0) {
        throw new Error(
          'Khóa học Video phải có ít nhất 1 bài giảng được Admin phê duyệt mới có thể xuất bản công khai.'
        );
      }
    }

    const courseDays = courseData.course_days || courseData.courseDays;
    const effectiveType = updatePayload.type ?? course.type;
    const effectiveStartDate = updatePayload.start_date ?? course.start_date;
    const effectiveTotalSessions = updatePayload.total_sessions ?? course.total_sessions;
    const effectiveDuration = updatePayload.duration_minutes ?? course.duration_minutes;
    const effectiveMaxStudents = updatePayload.max_students ?? course.max_students;
    const scheduleTime = courseData.schedule_time || courseData.start_time;

    let regeneratedSessions: SessionRecord[] = [];
    const shouldRegenerateSchedules =
      course.status !== 'published' &&
      effectiveType === 'online' &&
      Boolean(effectiveStartDate) &&
      Array.isArray(courseDays) &&
      courseDays.length > 0 &&
      Number(effectiveTotalSessions) > 0 &&
      Boolean(scheduleTime);

    if (shouldRegenerateSchedules) {
      regeneratedSessions = generateSessions({
        course_id: courseId,
        start_date: effectiveStartDate,
        schedules: courseDays,
        total_sessions: Number(effectiveTotalSessions),
        duration_minutes: Number(effectiveDuration) || 60,
        schedule_time: scheduleTime,
        max_students: Number(effectiveMaxStudents) || 1
      });

      const existingSchedules = await courseRepository.findSchedulesByTutor(tutor.tutor_id, courseId);
      const conflict = findScheduleOverlap(regeneratedSessions, existingSchedules);
      if (conflict) {
        throw new CourseServiceError(
          409,
          `Lịch dạy bị trùng vào lúc ${formatScheduleDateTime(conflict.candidateStart)} với khóa học "${conflict.courseTitle}"`
        );
      }
    }

    const updated = await courseRepository.update(courseId, updatePayload);

    if (courseDays !== undefined && Array.isArray(courseDays)) {
      await courseRepository.syncCourseDays(courseId, courseDays);
    }

    if (shouldRegenerateSchedules) {
      await courseRepository.deleteCourseSchedules(courseId);
      await insertGeneratedCourseSchedules(courseId, regeneratedSessions);
    }

    markDirty('course', courseId);
    return await courseRepository.findById(courseId);
  },

  // Soft delete / archive a course
  async deleteCourse(userId: string, courseId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }

    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new Error('Không tìm thấy khóa học');
    }

    if (course.tutor_id !== tutor.tutor_id) {
      throw new Error('Bạn không có quyền xóa khóa học này');
    }

    const deletedCourse = await courseRepository.delete(courseId);
    markDirty('course', courseId);
    return deletedCourse;
  },

  // Add a schedule slot to a course
  async addSchedule(userId: string, courseId: string, scheduleData: any) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }

    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new Error('Không tìm thấy khóa học');
    }

    if (course.tutor_id !== tutor.tutor_id) {
      throw new Error('Bạn không có quyền quản lý lịch học cho khóa học này');
    }

    const { start_time, end_time, is_recurring, day_of_week, recurrence_end, max_slot } = scheduleData;

    // Time validation
    const start = new Date(start_time).getTime();
    const end = new Date(end_time).getTime();

    if (isNaN(start) || isNaN(end)) {
      throw new Error('Thời gian học bắt đầu hoặc kết thúc không hợp lệ');
    }
    if (start <= Date.now()) {
      throw new Error('Thời gian bắt đầu học phải ở trong tương lai');
    }
    if (end <= start) {
      throw new Error('Thời gian kết thúc phải lớn hơn thời gian bắt đầu');
    }

    // Check duration matches course duration
    const diffMinutes = Math.round((end - start) / 60000);
    if (diffMinutes !== course.duration_minutes) {
      throw new Error(`Thời lượng lịch học (${diffMinutes} phút) phải khớp với thời lượng của khóa học (${course.duration_minutes} phút)`);
    }

    // Check overlap with all existing active schedules of this tutor using exact [start_time, end_time) intervals
    const existingSchedules = await courseRepository.findSchedulesByTutor(tutor.tutor_id);
    const newStartDate = new Date(start_time);
    const newEndDate = new Date(end_time);

    const conflict = findScheduleOverlap(
      [{ start_time: newStartDate, end_time: newEndDate }],
      existingSchedules
    );
    if (conflict) {
      throw new CourseServiceError(
        409,
        `Khung giờ ${formatScheduleDateTime(newStartDate)} đã bị trùng với khóa học: "${conflict.courseTitle}"`
      );
    }

    const payload = {
      course_id: courseId,
      start_time: new Date(start_time),
      end_time: new Date(end_time),
      max_slot: max_slot || course.max_students || 1,
      booked_count: 0
    };

    return await courseRepository.addSchedule(payload);
  },

  // Delete all schedules of a course
  async deleteCourseSchedules(userId: string, courseId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) throw new Error('Hồ sơ gia sư không tồn tại');

    const course = await courseRepository.findById(courseId);
    if (!course) throw new Error('Không tìm thấy khóa học');
    
    if (course.tutor_id !== tutor.tutor_id) {
      throw new Error('Bạn không có quyền quản lý lịch của khóa học này');
    }

    if (course.status === 'published') {
      throw new Error('Không thể xóa lịch của khóa học đã xuất bản');
    }

    return await courseRepository.deleteCourseSchedules(courseId);
  },

  async verifyTutorCourseOwnership(userId: string, courseId: string) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new CourseServiceError(403, 'Hồ sơ gia sư không tồn tại');
    }

    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new CourseServiceError(404, 'Không tìm thấy khóa học');
    }
    if (course.tutor_id !== tutor.tutor_id) {
      throw new CourseServiceError(403, 'Bạn không có quyền quản lý bài học cho khóa học này');
    }

    return { tutor, course };
  },

  async verifyLessonBelongsToCourse(courseId: string, lessonId: string): Promise<CourseLesson> {
    const lesson = await courseRepository.findLessonById(lessonId);
    if (!lesson || lesson.course_id !== courseId) {
      throw new CourseServiceError(404, 'Không tìm thấy bài giảng thuộc khóa học này');
    }
    return lesson;
  },

  /**
   * Kiểm tra quyền truy cập nội dung học/tóm tắt AI cho học sinh, gia sư chủ khóa, admin, hoặc khóa miễn phí [BE-SUM-02].
   */
  async verifyCourseAccessForUser(
    userId: string,
    userRole: string | undefined,
    courseId: string
  ): Promise<{ course_id: string; tutor_id: string; price: number }> {
    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new CourseServiceError(404, 'Không tìm thấy khóa học này');
    }

    if (userRole === 'admin') {
      return course;
    }

    if (userRole === 'tutor') {
      const tutor = await tutorRepository.findByUserId(userId);
      if (tutor && tutor.tutor_id === course.tutor_id) {
        return course;
      }
    }

    if (Number(course.price) <= 0) {
      return course;
    }

    const hasPaidAccess = await courseRepository.hasStudentCourseAccess(userId, courseId);
    if (!hasPaidAccess) {
      throw new CourseServiceError(
        403,
        'Bạn cần đăng ký và thanh toán khóa học này để xem tóm tắt bài học hoặc làm bài tập theo bài.'
      );
    }

    return course;
  },

  // CourseLesson methods
  async addLesson(
    userId: string,
    courseId: string,
    lessonData: LessonMutationInput,
    uploadedFile?: UploadedLessonMedia
  ) {
    const { course } = await this.verifyTutorCourseOwnership(userId, courseId);

    const title = typeof lessonData.title === 'string' ? lessonData.title.trim() : '';
    const videoUrl = typeof lessonData.video_url === 'string' ? lessonData.video_url.trim() : '';
    if (!title || !videoUrl) {
      throw new CourseServiceError(400, 'Tiêu đề bài học và đường dẫn video là bắt buộc');
    }

    const tempFile = toTempMediaFile(uploadedFile);
    const shouldAutoSummarize = parseBooleanFlag(lessonData.auto_summarize) || Boolean(tempFile);
    const durationSeconds =
      lessonData.duration_seconds !== undefined && Number.isFinite(Number(lessonData.duration_seconds))
        ? Number(lessonData.duration_seconds)
        : undefined;

    const approvalStatus = course.type === 'video' ? 'pending' : 'approved';

    const created = await courseRepository.addLesson({
      course_id: courseId,
      title,
      description:
        typeof lessonData.description === 'string' ? lessonData.description.trim() : undefined,
      video_url: videoUrl,
      order_index: lessonData.order_index ? Number(lessonData.order_index) : undefined,
      approval_status: approvalStatus,
      summary_status: shouldAutoSummarize ? 'processing' : 'none',
      summary_error: null
    });

    if (shouldAutoSummarize) {
      dispatchBackgroundLessonSummary({
        lessonId: created.lesson_id,
        title: created.title,
        videoUrl: created.video_url,
        tempFile,
        durationSeconds
      });
    }

    markDirty('course', courseId);
    return toPublicLessonView(created);
  },

  async updateLesson(
    userId: string,
    courseId: string,
    lessonId: string,
    lessonData: LessonMutationInput,
    uploadedFile?: UploadedLessonMedia
  ) {
    const { course } = await this.verifyTutorCourseOwnership(userId, courseId);
    const existingLesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);

    const tempFile = toTempMediaFile(uploadedFile);
    const shouldAutoSummarize = parseBooleanFlag(lessonData.auto_summarize) || Boolean(tempFile);
    const durationSeconds =
      lessonData.duration_seconds !== undefined && Number.isFinite(Number(lessonData.duration_seconds))
        ? Number(lessonData.duration_seconds)
        : undefined;

    const nextVideoUrl =
      lessonData.video_url !== undefined ? String(lessonData.video_url).trim() : undefined;
    if (nextVideoUrl !== undefined && !nextVideoUrl) {
      throw new CourseServiceError(400, 'Đường dẫn video bài học không được để trống');
    }

    const videoUrlChanged =
      nextVideoUrl !== undefined && nextVideoUrl !== (existingLesson.video_url || '');
    const needsReapproval =
      course.type === 'video' &&
      (videoUrlChanged || Boolean(tempFile) || existingLesson.approval_status === 'rejected');
    const shouldResetOldSummary = (videoUrlChanged || Boolean(tempFile)) && !shouldAutoSummarize;

    const updated = await courseRepository.updateLesson(lessonId, {
      ...(lessonData.title !== undefined ? { title: String(lessonData.title).trim() } : {}),
      ...(lessonData.description !== undefined
        ? { description: String(lessonData.description).trim() }
        : {}),
      ...(nextVideoUrl !== undefined ? { video_url: nextVideoUrl } : {}),
      ...(lessonData.order_index !== undefined
        ? { order_index: Number(lessonData.order_index) }
        : {}),
      ...(needsReapproval
        ? {
            approval_status: 'pending',
            rejection_reason: null,
            reviewed_by: null,
            reviewed_at: null
          }
        : {}),
      ...(shouldAutoSummarize
        ? { summary_status: 'processing', summary_error: null }
        : shouldResetOldSummary
          ? {
              summary_status: 'none',
              ai_summary: null,
              transcript: null,
              summary_error: null,
              summary_model: null,
              summary_updated_at: null
            }
          : {})
    });

    if (needsReapproval) {
      await syncVideoCoursePublishEligibility(courseId);
    }

    if (shouldAutoSummarize) {
      dispatchBackgroundLessonSummary({
        lessonId: updated.lesson_id,
        title: updated.title || existingLesson.title,
        videoUrl: updated.video_url || existingLesson.video_url,
        tempFile,
        durationSeconds
      });
    }

    markDirty('course', courseId);
    return toPublicLessonView(updated);
  },

  async deleteLesson(userId: string, courseId: string, lessonId: string) {
    await this.verifyTutorCourseOwnership(userId, courseId);
    await this.verifyLessonBelongsToCourse(courseId, lessonId);

    const deletedLesson = await courseRepository.deleteLesson(lessonId);
    await syncVideoCoursePublishEligibility(courseId);
    markDirty('course', courseId);
    return deletedLesson;
  },

  /**
   * [BE-SUM-02] Gia sư kích hoạt hoặc tạo lại tóm tắt AI chạy nền cho bài học.
   */
  async triggerLessonSummary(
    userId: string,
    courseId: string,
    lessonId: string,
    options?: {
      videoUrl?: string;
      durationSeconds?: number;
      uploadedFile?: UploadedLessonMedia;
    }
  ): Promise<TriggerSummarizeResponse> {
    await this.verifyTutorCourseOwnership(userId, courseId);
    const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);

    const resolvedVideoUrl = options?.videoUrl?.trim() || lesson.video_url?.trim() || '';
    const tempFile = toTempMediaFile(options?.uploadedFile);
    if (!resolvedVideoUrl && !tempFile) {
      throw new CourseServiceError(400, 'Bài học chưa có đường dẫn video hoặc tệp media để tóm tắt.');
    }

    await courseRepository.updateLessonSummary(lessonId, {
      summary_status: 'processing',
      summary_error: null
    });

    dispatchBackgroundLessonSummary({
      lessonId,
      title: lesson.title,
      videoUrl: resolvedVideoUrl || undefined,
      tempFile,
      durationSeconds: options?.durationSeconds
    });

    return {
      lesson_id: lessonId,
      course_id: courseId,
      summary_status: 'processing'
    };
  },

  /**
   * [BE-SUM-02] Gia sư chỉnh sửa nội dung ai_summary / transcript cho bài giảng.
   */
  async updateLessonSummary(
    userId: string,
    courseId: string,
    lessonId: string,
    payload: UpdateLessonSummaryPayload
  ): Promise<LessonSummaryDetailResponse> {
    await this.verifyTutorCourseOwnership(userId, courseId);
    const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);

    const existingSummary = (lesson.ai_summary as LessonAiSummaryData | null) ?? null;
    const normalized = normalizeManualSummaryPayload(payload, existingSummary);
    const updatedAt = new Date();

    const updated = await courseRepository.updateLessonSummary(lessonId, {
      ...(normalized.ai_summary !== undefined ? { ai_summary: normalized.ai_summary } : {}),
      ...(normalized.transcript !== undefined ? { transcript: normalized.transcript } : {}),
      summary_status: 'completed',
      summary_error: null,
      summary_updated_at: updatedAt
    });

    const parsedSummary = (updated.ai_summary as LessonAiSummaryData | null) ?? null;
    return {
      lesson_id: updated.lesson_id,
      course_id: updated.course_id,
      title: updated.title,
      summary_status: updated.summary_status,
      has_ai_summary: Boolean(parsedSummary),
      ai_summary: parsedSummary,
      transcript: updated.transcript ?? null,
      summary_error: updated.summary_error ?? null,
      summary_model: updated.summary_model ?? null,
      summary_updated_at: updated.summary_updated_at ?? null
    };
  },

  /**
   * [BE-SUM-02] Lấy chi tiết tóm tắt AI & transcript cho người có quyền hợp lệ.
   */
  async getLessonSummary(
    userId: string,
    userRole: string | undefined,
    courseId: string,
    lessonId: string
  ): Promise<LessonSummaryDetailResponse> {
    const course = await this.verifyCourseAccessForUser(userId, userRole, courseId);
    const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);

    let isModeratorOrOwner = userRole === 'admin';
    if (!isModeratorOrOwner && userRole === 'tutor') {
      const tutor = await tutorRepository.findByUserId(userId);
      isModeratorOrOwner = Boolean(tutor && tutor.tutor_id === course.tutor_id);
    }

    if (!isModeratorOrOwner && lesson.approval_status && lesson.approval_status !== 'approved') {
      throw new CourseServiceError(
        403,
        'Bài giảng video này chưa được Admin phê duyệt hoặc đang chờ cập nhật.'
      );
    }

    const parsedSummary = (lesson.ai_summary as LessonAiSummaryData | null) ?? null;
    return {
      lesson_id: lesson.lesson_id,
      course_id: lesson.course_id,
      title: lesson.title,
      summary_status: lesson.summary_status,
      has_ai_summary: Boolean(parsedSummary),
      ai_summary: parsedSummary,
      transcript: lesson.transcript ?? null,
      summary_error: lesson.summary_error ?? null,
      summary_model: lesson.summary_model ?? null,
      summary_updated_at: lesson.summary_updated_at ?? null
    };
  },

  async getCourseLessonProgress(userId: string, courseId: string) {
    const course = await courseRepository.findById(courseId);
    if (!course) {
      throw new CourseServiceError(404, 'Không tìm thấy khóa học này');
    }

    const rawLessons: Array<{ lesson_id: string; approval_status?: string | null }> = Array.isArray(
      course.lessons
    )
      ? course.lessons
      : [];
    const lessons = filterApprovedLessons(rawLessons);
    const student = await courseRepository.findStudentProfileByUserId(userId);
    if (!student) {
      return {
        ...computeVideoCourseProgressSummary(lessons, new Set()),
        lesson_progress_map: {} as Record<string, LessonProgressDetailRecord>
      };
    }

    const details = await courseRepository.getLessonProgressDetailsForCourse(
      student.student_id,
      courseId
    );
    const progressMap: Record<string, LessonProgressDetailRecord> = {};
    const completedIds: string[] = [];

    for (const row of details) {
      progressMap[row.lesson_id] = row;
      if (row.is_completed) {
        completedIds.push(row.lesson_id);
      }
    }

    return {
      ...computeVideoCourseProgressSummary(lessons, new Set(completedIds)),
      lesson_progress_map: progressMap
    };
  },

  async recordLessonWatchProgress(
    userId: string,
    userRole: string | undefined,
    courseId: string,
    lessonId: string,
    payload: { watchedSeconds: number; durationSeconds: number }
  ) {
    await this.verifyCourseAccessForUser(userId, userRole, courseId);
    const lesson = await this.verifyLessonBelongsToCourse(courseId, lessonId);

    if (lesson.approval_status && lesson.approval_status !== 'approved') {
      throw new CourseServiceError(
        403,
        'Bài giảng video này chưa được Admin phê duyệt nên chưa thể lưu tiến độ.'
      );
    }

    const student = await courseRepository.findStudentProfileByUserId(userId);
    if (!student) {
      throw new CourseServiceError(403, 'Chỉ tài khoản học viên mới có thể lưu tiến độ bài học');
    }

    const existing = await courseRepository.findLessonProgressByStudentAndLesson(
      student.student_id,
      lessonId
    );
    const metrics = computeLessonWatchProgressMetrics({
      currentWatchedSeconds: existing?.watched_seconds ?? 0,
      currentDurationSeconds: existing?.video_duration_seconds ?? 0,
      currentProgressPercent: existing?.video_progress_percent ?? 0,
      currentVideoQualified: existing?.video_qualified ?? false,
      reportedWatchedSeconds: payload.watchedSeconds,
      reportedDurationSeconds: payload.durationSeconds,
      quizPassed: existing?.quiz_passed ?? false
    });

    const saved = await courseRepository.upsertLessonWatchProgress(student.student_id, lessonId, {
      watched_seconds: metrics.watched_seconds,
      video_duration_seconds: metrics.video_duration_seconds,
      video_progress_percent: metrics.video_progress_percent,
      video_qualified: metrics.video_qualified,
      is_completed: metrics.is_completed,
      completed_at: metrics.is_completed ? (existing?.completed_at ?? new Date()) : null
    });

    const progressSummary = await this.getCourseLessonProgress(userId, courseId);
    return {
      lesson_progress: saved,
      ...progressSummary
    };
  },

  async updateLessonProgress(
    _userId: string,
    _userRole: string | undefined,
    _courseId: string,
    _lessonId: string,
    _isCompleted: boolean
  ) {
    throw new CourseServiceError(
      400,
      'Hệ thống không còn hỗ trợ đánh dấu hoàn thành thủ công. Học viên cần xem tối thiểu 80% thời lượng video và làm bài Quiz đạt điểm tối thiểu.'
    );
  },

  // List all courses with filtering
  async listCourses(query: any) {
    const filters = {
      type: query.type,
      subject: query.subject,
      level: query.level,
      min_price: query.min_price ? Number(query.min_price) : undefined,
      max_price: query.max_price ? Number(query.max_price) : undefined,
      tutor_id: query.tutor_id,
      status: 'published',
      is_public_api: true,
      search: query.search,
      page: Number(query.page) || 1,
      limit: Number(query.limit) || 10
    };

    const { data, count } = await courseRepository.findAll(filters);
    return { data, total: count, page: filters.page, limit: filters.limit };
  },

  // List courses for a specific tutor
  async listMyCourses(userId: string, query: any) {
    const tutor = await tutorRepository.findByUserId(userId);
    if (!tutor) {
      throw new Error('Hồ sơ gia sư không tồn tại');
    }

    const filters = {
      type: query.type,
      subject: query.subject,
      level: query.level,
      min_price: query.min_price ? Number(query.min_price) : undefined,
      max_price: query.max_price ? Number(query.max_price) : undefined,
      tutor_id: tutor.tutor_id,
      status: query.status,
      exclude_archived: !query.status,
      search: query.search,
      page: Number(query.page) || 1,
      limit: Math.min(Math.max(Number(query.limit) || 100, 1), 200)
    };

    const { data, count } = await courseRepository.findAll(filters);

    return { data, total: count, page: filters.page, limit: filters.limit };
  },

  // Get detailed course by id (áp dụng ẩn bài chưa duyệt & che video_url theo quyền người xem)
  async getCourseDetail(
    courseId: string,
    viewer?: { userId?: string; role?: string }
  ) {
    const course = await courseRepository.findById(courseId);
    if (!course) return null;

    let isModeratorOrOwner = viewer?.role === 'admin';
    if (!isModeratorOrOwner && viewer?.userId && viewer?.role === 'tutor') {
      const tutor = await tutorRepository.findByUserId(viewer.userId);
      isModeratorOrOwner = Boolean(tutor && tutor.tutor_id === course.tutor_id);
    }

    let visibilityOptions: LessonVisibilityOptions;
    if (isModeratorOrOwner) {
      visibilityOptions = {
        includeUnapproved: true,
        canViewApprovedVideoUrl: true,
        canViewUnapprovedVideoUrl: true
      };
    } else {
      const isFreeCourse = Number(course.price) <= 0;
      const hasPaidAccess = viewer?.userId
        ? await courseRepository.hasStudentCourseAccess(viewer.userId, courseId)
        : false;

      if (isFreeCourse || hasPaidAccess) {
        visibilityOptions = {
          includeUnapproved: true,
          canViewApprovedVideoUrl: true,
          canViewUnapprovedVideoUrl: false
        };
      } else {
        visibilityOptions = {
          includeUnapproved: false,
          canViewApprovedVideoUrl: false,
          canViewUnapprovedVideoUrl: false
        };
      }
    }

    return {
      ...course,
      lessons: sanitizeCourseLessonsForListing(course.lessons, visibilityOptions)
    };
  },

  // Generate teaching sessions
  generateSessions(
    inputOrStartDate: GenerateSessionsInput | Date | string,
    schedulesArg?: (DayOfWeek | string | number)[],
    totalSessionsArg?: number,
    durationMinutesArg?: number,
    scheduleTimeArg?: string,
    maxStudentsArg?: number,
    courseIdArg?: string
  ): SessionRecord[] {
    if (typeof inputOrStartDate === 'object' && !(inputOrStartDate instanceof Date)) {
      return generateSessions(inputOrStartDate);
    }
    return generateSessions(
      inputOrStartDate,
      schedulesArg ?? [],
      totalSessionsArg ?? 0,
      durationMinutesArg,
      scheduleTimeArg,
      maxStudentsArg,
      courseIdArg
    );
  },

  // Calculate course progress
  async calculateCourseProgress(courseId: string, studentId?: string): Promise<number> {
    return calculateCourseProgress(courseId, studentId);
  }
};

/**
 * Tính phần trăm tiến độ học thật của học sinh trong khóa học
 * Công thức: (buổi đã học / tổng số buổi) * 100
 * @param courseId ID của khóa học
 * @param studentId ID của học sinh (tùy chọn)
 * @returns Tỷ lệ phần trăm tiến độ hoàn thành (0 - 100)
 */
export const LESSON_VIDEO_QUALIFY_PERCENT = 80;

export function computeLessonWatchProgressMetrics(params: {
  currentWatchedSeconds: number;
  currentDurationSeconds: number;
  currentProgressPercent: number;
  currentVideoQualified: boolean;
  reportedWatchedSeconds: number;
  reportedDurationSeconds: number;
  quizPassed: boolean;
}): {
  watched_seconds: number;
  video_duration_seconds: number;
  video_progress_percent: number;
  video_qualified: boolean;
  is_completed: boolean;
} {
  const safeCurrentWatched = Number.isFinite(params.currentWatchedSeconds)
    ? Math.max(0, Math.floor(params.currentWatchedSeconds))
    : 0;
  const safeCurrentDuration = Number.isFinite(params.currentDurationSeconds)
    ? Math.max(0, Math.floor(params.currentDurationSeconds))
    : 0;
  const safeReportedWatched = Number.isFinite(params.reportedWatchedSeconds)
    ? Math.max(0, Math.floor(params.reportedWatchedSeconds))
    : 0;
  const safeReportedDuration = Number.isFinite(params.reportedDurationSeconds)
    ? Math.max(0, Math.floor(params.reportedDurationSeconds))
    : 0;

  const durationSeconds = Math.max(safeCurrentDuration, safeReportedDuration);
  const rawWatched = Math.max(safeCurrentWatched, safeReportedWatched);
  const watchedSeconds = durationSeconds > 0 ? Math.min(durationSeconds, rawWatched) : rawWatched;

  const computedPercent =
    durationSeconds > 0
      ? Math.min(100, Math.round((watchedSeconds / durationSeconds) * 10000) / 100)
      : 0;
  const priorPercent = Number.isFinite(params.currentProgressPercent)
    ? Math.max(0, Number(params.currentProgressPercent))
    : 0;

  const videoProgressPercent = params.currentVideoQualified
    ? Math.max(LESSON_VIDEO_QUALIFY_PERCENT, priorPercent, computedPercent)
    : Math.max(priorPercent, computedPercent);

  const videoQualified = Boolean(
    params.currentVideoQualified ||
      (durationSeconds > 0 && videoProgressPercent >= LESSON_VIDEO_QUALIFY_PERCENT)
  );

  return {
    watched_seconds: watchedSeconds,
    video_duration_seconds: durationSeconds,
    video_progress_percent: videoProgressPercent,
    video_qualified: videoQualified,
    is_completed: Boolean(videoQualified && params.quizPassed)
  };
}

export function computeVideoCourseProgressSummary(
  lessons: ReadonlyArray<{ lesson_id: string }>,
  completedLessonIds: ReadonlySet<string>
): {
  completed_lesson_ids: string[];
  total_lessons: number;
  completed_lessons: number;
  progress: number;
} {
  const completedInCourse = lessons
    .filter((lesson) => completedLessonIds.has(lesson.lesson_id))
    .map((lesson) => lesson.lesson_id);
  const totalLessons = lessons.length;
  const completedLessons = completedInCourse.length;
  const progress =
    totalLessons > 0 ? Math.round((completedLessons / totalLessons) * 10000) / 100 : 0;

  return {
    completed_lesson_ids: completedInCourse,
    total_lessons: totalLessons,
    completed_lessons: completedLessons,
    progress
  };
}

export async function calculateCourseProgress(
  courseId: string,
  studentId?: string
): Promise<number> {
  if (!courseId) return 0;

  // 1. Nếu có studentId và prisma.booking hỗ trợ findFirst, kiểm tra đơn đăng ký hợp lệ
  if (studentId && (prisma as any)?.booking?.findFirst) {
    const booking = await (prisma as any).booking.findFirst({
      where: {
        course_id: courseId,
        student_id: studentId,
        status: { in: ['confirmed', 'completed'] }
      }
    });

    if (!booking) {
      return 0; // Học sinh chưa đăng ký hoặc booking chưa hợp lệ
    }
  }

  // 2. Lấy danh sách các buổi học của khóa học từ course_schedules
  const sessions = await (prisma as any).courseSchedule.findMany({
    where: { course_id: courseId }
  });

  const totalSessions = Array.isArray(sessions) ? sessions.length : 0;

  // 3. Xử lý trường hợp khóa học 0 buổi (tránh lỗi chia cho 0 -> NaN)
  if (totalSessions === 0) {
    return 0;
  }

  // 4. Đếm số buổi đã học (status = 'completed')
  const completedSessions = sessions.filter(
    (s: any) => s.status === 'completed'
  ).length;

  if (completedSessions === 0) {
    return 0;
  }

  // 5. Tính theo công thức (buổi đã học / tổng số buổi) * 100
  const progress = (completedSessions / totalSessions) * 100;

  return Math.round(progress * 100) / 100;
}
