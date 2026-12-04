import type { AdvisorIntentName, AdvisorQuickReply, AdvisorSlotKey, AdvisorSlots } from '../types/advisor.types';
import { formatVndLabel } from './advisorTools.service';
import type { SubjectFacet } from './advisorRetriever.service';

/**
 * Chọn đúng 1 câu hỏi làm rõ quan trọng nhất kèm vài nút trả lời nhanh [BE-ADV-07].
 * Nút trả lời nhanh sinh từ dữ liệu thật (môn đang có khóa, khoảng giá thực tế), không bịa.
 */

export const MAX_CLARIFY_QUICK_REPLIES = 4;

export interface PriceBand {
  /** Nhãn hiển thị trên nút. */
  label: string;
  /** Câu sẽ gửi đi khi người dùng bấm nút. */
  message: string;
}

export interface ClarifyContext {
  intent: AdvisorIntentName;
  slots: AdvisorSlots;
  /** Thông tin còn thiếu do bước "hiểu câu hỏi" gợi ý. */
  missingSlots: readonly AdvisorSlotKey[];
  /** Môn đang có khóa published (từ DB). */
  facets?: readonly SubjectFacet[];
  /** Khoảng giá thực tế (từ DB). */
  priceBands?: readonly PriceBand[];
}

export interface Clarification {
  slot: AdvisorSlotKey;
  /** Đúng 1 câu hỏi. */
  question: string;
  quick_replies: AdvisorQuickReply[];
}

/** Thứ tự ưu tiên hỏi: học offline hỏi khối lớp trước (bảng giá & yêu cầu mở lớp phụ thuộc khối lớp). */
const OFFLINE_PRIORITY: readonly AdvisorSlotKey[] = ['grade_level', 'subject', 'sessions_per_week', 'province', 'district'];
const COURSE_PRIORITY: readonly AdvisorSlotKey[] = ['subject', 'grade_level', 'goal', 'max_price', 'learning_mode'];

const QUESTIONS: Partial<Record<AdvisorSlotKey, string>> = {
  subject: 'Bạn muốn học môn nào?',
  grade_level: 'Học viên đang học lớp mấy?',
  goal: 'Mục tiêu học của bạn là gì?',
  max_price: 'Ngân sách của bạn khoảng bao nhiêu?',
  learning_mode: 'Bạn muốn học theo hình thức nào: online có giáo viên, video tự học hay gia sư dạy tại nhà?',
  sessions_per_week: 'Bạn muốn học mấy buổi mỗi tuần?',
  province: 'Bạn ở tỉnh hoặc thành phố nào?',
  district: 'Bạn ở quận hoặc huyện nào?'
};

const GOAL_REPLIES: readonly AdvisorQuickReply[] = [
  { label: 'Ôn thi vào lớp 10', message: 'Mình muốn ôn thi vào lớp 10' },
  { label: 'Củng cố kiến thức trên lớp', message: 'Mình muốn củng cố kiến thức trên lớp' },
  { label: 'Luyện thi đại học', message: 'Mình muốn luyện thi đại học' },
  { label: 'Học giao tiếp', message: 'Mình muốn học giao tiếp' }
];

const MODE_REPLIES: readonly AdvisorQuickReply[] = [
  { label: 'Online có giáo viên', message: 'Mình muốn học online có giáo viên' },
  { label: 'Video tự học', message: 'Mình muốn tự học qua video' },
  { label: 'Gia sư dạy tại nhà', message: 'Mình muốn gia sư dạy tại nhà' }
];

const SESSION_REPLIES: readonly AdvisorQuickReply[] = [
  { label: '2 buổi/tuần', message: 'Mình muốn học 2 buổi mỗi tuần' },
  { label: '3 buổi/tuần', message: 'Mình muốn học 3 buổi mỗi tuần' },
  { label: '4 buổi/tuần', message: 'Mình muốn học 4 buổi mỗi tuần' }
];

function isUnset(slots: AdvisorSlots, key: AdvisorSlotKey): boolean {
  if (key === 'learning_mode') return slots.learning_mode === 'any';
  if (key === 'max_price') return slots.max_price === undefined && slots.min_price === undefined;
  return slots[key] === undefined;
}

/** Slot được nhắc trong missing_slots (min_price cũng tính là hỏi ngân sách). */
function isReportedMissing(key: AdvisorSlotKey, missing: readonly AdvisorSlotKey[]): boolean {
  return missing.includes(key) || (key === 'max_price' && missing.includes('min_price'));
}

/** Nút trả lời nhanh theo các môn đang có khóa published (dữ liệu thật). */
export function subjectQuickReplies(facets: readonly SubjectFacet[]): AdvisorQuickReply[] {
  return facets.slice(0, MAX_CLARIFY_QUICK_REPLIES).map((facet) => ({
    label: facet.subject,
    message: `Mình muốn học ${facet.subject}`
  }));
}

function buildQuickReplies(
  slot: AdvisorSlotKey,
  facets: readonly SubjectFacet[],
  priceBands: readonly PriceBand[]
): AdvisorQuickReply[] {
  switch (slot) {
    case 'subject':
      return subjectQuickReplies(facets);
    case 'max_price':
      return priceBands.slice(0, MAX_CLARIFY_QUICK_REPLIES).map((band) => ({ label: band.label, message: band.message }));
    case 'goal':
      return [...GOAL_REPLIES];
    case 'learning_mode':
      return [...MODE_REPLIES];
    case 'sessions_per_week':
      return [...SESSION_REPLIES];
    default:
      return [];
  }
}

/**
 * Chọn 1 câu hỏi quan trọng nhất còn thiếu. Trả về null khi mọi thông tin chính đã đủ (không cần hỏi thêm).
 * Ưu tiên thông tin mà bước "hiểu câu hỏi" báo thiếu; nếu không có thì lấy thông tin chưa biết đầu tiên theo thứ tự ưu tiên.
 */
export function pickClarification(context: ClarifyContext): Clarification | null {
  const offline = context.slots.learning_mode === 'offline' || context.intent === 'offline_guide';
  const priority = offline ? OFFLINE_PRIORITY : COURSE_PRIORITY;
  const unset = priority.filter((key) => isUnset(context.slots, key));
  if (unset.length === 0) return null;

  const slot = unset.find((key) => isReportedMissing(key, context.missingSlots)) ?? unset[0];
  const question = QUESTIONS[slot];
  if (!question) return null;

  return {
    slot,
    question,
    quick_replies: buildQuickReplies(slot, context.facets ?? [], context.priceBands ?? [])
  };
}

function roundToStep(value: number, step: number): number {
  return Math.max(step, Math.round(value / step) * step);
}

/**
 * Chia khoảng giá thật của các khóa có phí thành 3 mức để làm nút trả lời nhanh về ngân sách.
 * Không đủ dữ liệu hoặc khoảng giá quá hẹp ➜ [] (không gợi ý).
 */
export function buildPriceBands(range: { min: number; max: number } | null): PriceBand[] {
  if (!range || !(range.max > range.min)) return [];
  const step = range.max >= 1_000_000 ? 100_000 : 50_000;
  const low = roundToStep(range.min + (range.max - range.min) / 3, step);
  const high = roundToStep(range.min + ((range.max - range.min) * 2) / 3, step);
  if (!(high > low)) return [];

  return [
    { label: `Dưới ${formatVndLabel(low)}`, message: `Ngân sách của mình dưới ${formatVndLabel(low)}` },
    {
      label: `${formatVndLabel(low)} – ${formatVndLabel(high)}`,
      message: `Ngân sách của mình từ ${formatVndLabel(low)} đến ${formatVndLabel(high)}`
    },
    { label: `Trên ${formatVndLabel(high)}`, message: `Ngân sách của mình trên ${formatVndLabel(high)}` }
  ];
}
