import { randomUUID } from 'node:crypto';
import type {
  AdvisorActionCard,
  AdvisorCard,
  AdvisorChatResponse,
  AdvisorConfidenceLevel,
  AdvisorHistoryMessage,
  AdvisorIntent,
  AdvisorIntentName,
  AdvisorQuickReply,
  AdvisorSlots
} from '../types/advisor.types';
import {
  collapseWhitespace,
  detectUnrealisticScheduleQuery,
  extractRequestedTutorName,
  hashContent,
  normalizeVietnamese
} from '../utils/advisorText';
import { advisorConfig } from '../config/advisorConfig';
import { getAdvisorPolicyEntries, type AdvisorPolicyEntry, type AdvisorPolicyId } from './advisorPolicy';
import { getPolicySettings, type PolicySettings } from './systemConfig.service';
import { aiService } from './ai.service';
import {
  buildPriceBands,
  pickClarification,
  subjectQuickReplies,
  type Clarification,
  type PriceBand
} from './advisorClarify';
import { collectAmounts, groundingGuard, type AllowedFacts } from './advisorGuard';
import { extractIntent, mergeSlots, normalizeIntent } from './advisorIntent.service';
import {
  ANSWER_SYSTEM_INSTRUCTION,
  MAX_CARDS,
  STARTER_QUICK_REPLIES,
  buildAnswerPrompt,
  buildCandidatesFallback,
  buildCompareFallback,
  buildFacetsSentence,
  buildFollowupReplies,
  buildOfflineFallback,
  buildPolicyFallback,
  describeCourseFact,
  describeTutorFact,
  toCourseCard,
  toRequestFormCard,
  toTutorCard
} from './advisorReply';
import {
  fetchPublicCourseData,
  fetchPublicCoursesByPrice,
  fetchPublicPriceRange,
  loadSubjectFacets,
  retrieve,
  type CourseCandidateData,
  type RetrievalResult,
  type SubjectFacet
} from './advisorRetriever.service';
import {
  buildPurchaseAdvice,
  compareCourses,
  draftClassRequest,
  formatVndBalance,
  formatVndLabel,
  getReferencePrices,
  getRefundAdvice,
  getStudentSnapshot,
  type AdvisorUserRole,
  type ReferencePricesResult,
  type RefundAdvice
} from './advisorTools.service';

/**
 * Bộ điều phối Chatbox AI tư vấn [BE-ADV-07].
 *
 *   Gemini #1 hiểu câu hỏi ➜ gộp thông tin (slots) ➜ chọn nhánh theo ý định:
 *     tìm khóa/gia sư (truy hồi lai) · chính sách · học Offline · so sánh · tình trạng của tôi · mua khóa đã chọn
 *   ➜ chọn cách trả lời theo mức tự tin (rõ ràng / thận trọng / hỏi lại)
 *   ➜ Gemini #2 soạn câu trả lời CHỈ từ dữ liệu thật ➜ groundingGuard ➜ (lỗi/vi phạm: dùng câu mẫu).
 *
 * handleChat không bao giờ ném lỗi: mọi sự cố đều trả về một câu trả lời an toàn.
 */

// ---------------------------------------------------------------------------
// Kiểu dữ liệu vào/ra
// ---------------------------------------------------------------------------

export interface AdvisorChatUser {
  user_id: string;
  role: 'student' | 'tutor' | 'admin';
}

export interface AdvisorHandleInput {
  message: string;
  history?: AdvisorHistoryMessage[];
  slots?: Partial<AdvisorSlots>;
  /** ID các thẻ KHÓA HỌC bot đã hiển thị ở lượt trước, theo đúng thứ tự hiển thị. */
  lastCardIds?: string[];
  sessionId?: string;
  /** Người dùng đã đăng nhập (lấy từ token); khách thì để trống. */
  user?: AdvisorChatUser | null;
}

export type AdvisorResponseMode =
  | 'answer'
  | 'hedge'
  | 'clarify'
  | 'policy'
  | 'offline_guide'
  | 'compare'
  | 'my_status'
  | 'purchase'
  | 'smalltalk'
  | 'refuse'
  | 'empty'
  | 'error';

export interface AdvisorChatMeta {
  intent: AdvisorIntentName;
  mode: AdvisorResponseMode;
  rewritten_queries: string[];
  /** ID các thẻ khóa học / gia sư đã hiển thị. */
  card_ids: string[];
  retrieval_confidence: AdvisorConfidenceLevel | null;
  guard_violations: number;
  cache_hit: boolean;
}

export type AdvisorHandleResult = AdvisorChatResponse & { meta: AdvisorChatMeta };

interface BranchResult {
  mode: AdvisorResponseMode;
  reply: string;
  cards: AdvisorCard[];
  quick_replies: AdvisorQuickReply[];
  confidence: AdvisorConfidenceLevel;
  degraded?: 'lexical_only';
  fallback_used?: boolean;
  retrieval_confidence?: AdvisorConfidenceLevel | null;
  guard_violations?: number;
  /** Thông tin (slots) sau khi nhánh xử lý đã điều chỉnh, VD: siết giá khi người dùng nói "rẻ hơn". */
  slots?: AdvisorSlots;
}

interface ChatContext {
  message: string;
  history: AdvisorHistoryMessage[];
  slots: AdvisorSlots;
  intent: AdvisorIntent;
  lastCardIds: string[];
  user: AdvisorChatUser | null;
  role: AdvisorUserRole;
}

// ---------------------------------------------------------------------------
// Hằng số
// ---------------------------------------------------------------------------

export const MAX_MESSAGE_CHARS = 500;
export const MAX_HISTORY_ITEMS = 8;
export const MAX_LAST_CARD_IDS = 10;
export const CACHE_TTL_MS = 5 * 60 * 1000;
export const CACHE_MAX_ENTRIES = 200;

const MAX_ID_CHARS = 64;
const ANSWER_TEMPERATURE = 0.3;
const SESSION_ID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const REFUND_PATTERN = /\b(hoan tien|hoan lai|huy lop|huy khoa|phat|refund)\b/;
const CACHEABLE_INTENTS: readonly AdvisorIntentName[] = [
  'search_course',
  'refine',
  'find_tutor',
  'policy_faq',
  'offline_guide'
];

const POLICY_TOPIC_REPLIES: readonly AdvisorQuickReply[] = [
  { label: 'Cách mua khóa Online/Video', message: 'Cách mua khóa học online và video như thế nào?' },
  { label: 'Hủy lớp và hoàn tiền', message: 'Hủy lớp học tại nhà thì mất bao nhiêu tiền?' },
  { label: 'Ký quỹ giữ chỗ', message: 'Ký quỹ giữ chỗ học tại nhà hoạt động thế nào?' }
];

// ---------------------------------------------------------------------------
// Bộ nhớ tạm cho câu hỏi của khách trùng nhau
// ---------------------------------------------------------------------------

interface CacheEntry {
  expiresAt: number;
  value: AdvisorHandleResult;
}

const responseCache = new Map<string, CacheEntry>();

/** Chỉ dùng cho test. */
export function clearAdvisorCache(): void {
  responseCache.clear();
}

function sortedSlots(slots: AdvisorSlots): Record<string, unknown> {
  return Object.fromEntries(Object.entries(slots).sort(([a], [b]) => a.localeCompare(b)));
}

/** Chỉ cache câu hỏi của KHÁCH, không nối tiếp lượt trước (không phụ thuộc thẻ/ví/đơn của ai). */
function buildCacheKey(context: ChatContext): string | null {
  if (context.user || context.lastCardIds.length > 0 || context.intent.followup) return null;
  if (!CACHEABLE_INTENTS.includes(context.intent.intent)) return null;
  const queries = context.intent.rewritten_queries.map((query) => normalizeVietnamese(query)).sort();
  if (queries.length === 0) return null;
  const requestedTutorName = extractRequestedTutorName(context.message);
  return hashContent(
    JSON.stringify({
      intent: context.intent.intent,
      slots: sortedSlots(context.slots),
      queries,
      ...(requestedTutorName ? { requestedTutorName: normalizeVietnamese(requestedTutorName) } : {})
    })
  );
}

function readCache(key: string): AdvisorHandleResult | null {
  const entry = responseCache.get(key);
  if (!entry) return null;
  if (entry.expiresAt <= Date.now()) {
    responseCache.delete(key);
    return null;
  }
  return structuredClone(entry.value);
}

function writeCache(key: string, value: AdvisorHandleResult): void {
  responseCache.set(key, { expiresAt: Date.now() + CACHE_TTL_MS, value: structuredClone(value) });
  while (responseCache.size > CACHE_MAX_ENTRIES) {
    const oldest = responseCache.keys().next().value;
    if (oldest === undefined) break;
    responseCache.delete(oldest);
  }
}

// ---------------------------------------------------------------------------
// Làm sạch dữ liệu đầu vào (đều do client gửi nên không tin)
// ---------------------------------------------------------------------------

function sanitizeHistory(history: unknown): AdvisorHistoryMessage[] {
  if (!Array.isArray(history)) return [];
  const items: AdvisorHistoryMessage[] = [];
  for (const item of history) {
    if (typeof item !== 'object' || item === null) continue;
    const { role, content } = item as { role?: unknown; content?: unknown };
    if ((role !== 'user' && role !== 'assistant') || typeof content !== 'string') continue;
    const text = collapseWhitespace(content).slice(0, MAX_MESSAGE_CHARS);
    if (text) items.push({ role, content: text });
  }
  return items.slice(-MAX_HISTORY_ITEMS);
}

function sanitizeCardIds(ids: unknown): string[] {
  if (!Array.isArray(ids)) return [];
  const unique = new Set<string>();
  for (const id of ids) {
    if (typeof id === 'string' && id.length > 0 && id.length <= MAX_ID_CHARS) unique.add(id);
  }
  return [...unique].slice(0, MAX_LAST_CARD_IDS);
}

/** Cho slots do client gửi đi qua bộ chuẩn hóa của Gemini #1 để sai kiểu/giá trị lạ không lọt vào. */
function sanitizeSlots(slots: unknown): Partial<AdvisorSlots> {
  if (typeof slots !== 'object' || slots === null) return {};
  return normalizeIntent({ ...(slots as Record<string, unknown>), intent: 'smalltalk' }).slots;
}

const FREE_PATTERN = /\b(mien phi|free|0 dong|khong ton phi|khong mat phi)\b/;
const VAGUE_GOAL_PATTERN =
  /^(?:tim\s+(?:gia\s+su|khoa\s+hoc)|tu\s+van|hoc\s+tap|muon\s+hoc|tim\s+hieu|khong|none|null)$/;
const SESSION_COUNT_MENTION_PATTERN = /\b(buoi|tuan|tiet)\b/;
const PRICE_REFINE_MENTION_PATTERN = /\b(re|dat|thap|cao|giam|bot|tien|gia|mac|ngan sach|hoc phi)\b/;
/** Tin nhắn có nhắc tới tiền/giá ("500k", "2 triệu", "học phí", "rẻ"...); "gia sư" không tính là "giá". */
const MONEY_MENTION_PATTERN =
  /\b(re|dat|tien|phi|ngan sach|budget|vnd|dong|trieu|nghin)\b|\bgia\b(?!\s+su\b)|\d\s*(?:k|tr|d|cu)\b/;

/** "lớp 9" (bỏ qua "vào/lên lớp 10" vì đó là mục tiêu, không phải lớp hiện tại). */
const GRADE_MENTION_PATTERN = /(?<!\b(?:vao|len)\s)\blop\s*(1[0-2]|[1-9])\b/;
/** "3 buổi/tuần", "3 buổi một tuần", "3 buổi mỗi tuần". */
const SESSIONS_MENTION_PATTERN = /\b(\d{1,2})\s*buoi\s*(?:\/|mot|moi|1|tren)?\s*tuan\b/;

/** Số tiền trong tin nhắn đã bỏ dấu: "500k", "500.000d", "1,5 trieu", "2tr", "300 nghin". */
const PRICE_AMOUNT = String.raw`(\d+(?:[.,]\d+)*)\s*(trieu|tr|cu|nghin|ngan|k|vnd|dong|d)?(?![a-z0-9])`;
const PRICE_RANGE_PATTERN = new RegExp(String.raw`(\btu\s+)?${PRICE_AMOUNT}\s*(?:den|toi|-|~)\s*${PRICE_AMOUNT}`, 'g');
const PRICE_APPROX_PATTERN = new RegExp(String.raw`\b(?:khoang|tam|chung|xap xi|around|about)\s+${PRICE_AMOUNT}`);
const PRICE_MAX_PATTERN = new RegExp(
  String.raw`\b(?:duoi|khong qua|khong vuot qua|toi da|it hon|nho hon|re hon|under|below|less than|max|ngan sach|budget)\s*(?:la\s+|:\s*)?${PRICE_AMOUNT}`
);
const PRICE_MIN_PATTERN = new RegExp(String.raw`\b(?:tren|tu|toi thieu|it nhat|over|above|from)\s+${PRICE_AMOUNT}`);
const PRICE_UNIT_MULTIPLIER: Record<string, number> = { k: 1e3, nghin: 1e3, ngan: 1e3, tr: 1e6, trieu: 1e6, cu: 1e6 };
/** "khoảng X" ➜ khoảng giá X ± 20%. */
const APPROX_PRICE_MARGIN = 0.2;
const PRICE_SEARCH_INTENTS: ReadonlySet<AdvisorIntent['intent']> = new Set(['search_course', 'refine']);

/** Đổi số tiền ra VND; số không có đơn vị nhân phải từ 1.000 trở lên mới tính là tiền (tránh "3 buổi", "lớp 9"). */
function parsePriceAmount(digits: string, unit: string | undefined): number | undefined {
  const multiplier = unit ? PRICE_UNIT_MULTIPLIER[unit] : undefined;
  if (multiplier) {
    const decimal = /^\d+[.,]\d{1,2}$/.test(digits);
    const value = decimal ? Number(digits.replace(',', '.')) : Number(digits.replace(/[.,]/g, ''));
    return Number.isFinite(value) ? Math.round(value * multiplier) : undefined;
  }
  const value = Number(digits.replace(/[.,]/g, ''));
  return Number.isFinite(value) && value >= 1000 ? Math.round(value) : undefined;
}

/** [C4] Tách khoảng giá người dùng nói rõ ("dưới 500k", "từ 200k đến 500k", "khoảng 1 triệu", "trên 2tr"). */
export function extractPriceBounds(normalizedMessage: string): { min_price?: number; max_price?: number } {
  // Duyệt mọi cặp "A - B" (VD bỏ qua "lớp 6-9" để lấy "200k - 500k" phía sau).
  for (const range of normalizedMessage.matchAll(PRICE_RANGE_PATTERN)) {
    const [, from, firstDigits, firstUnit, secondDigits, secondUnit] = range;
    // "từ 200 đến 500 nghìn": số đầu dùng chung đơn vị nhân với số sau.
    const inherited = !firstUnit && secondUnit && PRICE_UNIT_MULTIPLIER[secondUnit] ? secondUnit : firstUnit;
    const low = parsePriceAmount(firstDigits, inherited);
    const high = parsePriceAmount(secondDigits, secondUnit);
    if ((from || firstUnit || secondUnit) && low !== undefined && high !== undefined) {
      return { min_price: Math.min(low, high), max_price: Math.max(low, high) };
    }
  }
  const approx = PRICE_APPROX_PATTERN.exec(normalizedMessage);
  const approxValue = approx ? parsePriceAmount(approx[1], approx[2]) : undefined;
  if (approxValue !== undefined) {
    return {
      min_price: Math.round(approxValue * (1 - APPROX_PRICE_MARGIN)),
      max_price: Math.round(approxValue * (1 + APPROX_PRICE_MARGIN))
    };
  }
  const max = PRICE_MAX_PATTERN.exec(normalizedMessage);
  const maxValue = max ? parsePriceAmount(max[1], max[2]) : undefined;
  if (maxValue !== undefined) return { max_price: maxValue };
  const min = PRICE_MIN_PATTERN.exec(normalizedMessage);
  const minValue = min ? parsePriceAmount(min[1], min[2]) : undefined;
  return minValue !== undefined ? { min_price: minValue } : {};
}

/**
 * AI đôi khi tự điền giá 0, số buổi/tuần hoặc refine_price dù người dùng không nhắc tới.
 * Chặn hậu kiểm theo nội dung tin nhắn gốc để không làm sai bộ lọc tìm kiếm.
 */
export function cleanIntentSlots(intent: AdvisorIntent, message: string): AdvisorIntent {
  const normalizedMessage = normalizeVietnamese(message);
  const slots = { ...intent.slots };
  // AI đôi khi tự thêm khoảng giá dù người dùng không nhắc tới tiền ➜ bỏ (giá của lượt trước vẫn được mergeSlots giữ lại).
  if (!MONEY_MENTION_PATTERN.test(normalizedMessage) && !FREE_PATTERN.test(normalizedMessage)) {
    delete slots.min_price;
    delete slots.max_price;
  }
  if (slots.min_price === 0) delete slots.min_price;
  if (slots.max_price === 0 && !FREE_PATTERN.test(normalizedMessage)) delete slots.max_price;
  // [C4] AI bỏ sót ngân sách người dùng đã nói rõ ➜ tách bằng code (chỉ khi tìm khóa và AI chưa điền giá nào).
  if (
    PRICE_SEARCH_INTENTS.has(intent.intent) &&
    slots.min_price === undefined &&
    slots.max_price === undefined &&
    MONEY_MENTION_PATTERN.test(normalizedMessage)
  ) {
    Object.assign(slots, extractPriceBounds(normalizedMessage));
  }
  if (slots.goal && VAGUE_GOAL_PATTERN.test(normalizeVietnamese(slots.goal))) delete slots.goal;
  if (slots.sessions_per_week !== undefined && !SESSION_COUNT_MENTION_PATTERN.test(normalizedMessage)) {
    delete slots.sessions_per_week;
  }
  // AI đôi khi bỏ sót lớp / số buổi mỗi tuần người dùng đã nói rõ ➜ tách bằng code (qua bộ chuẩn hóa để kiểm tra hợp lệ).
  if (slots.grade_level === undefined || slots.sessions_per_week === undefined) {
    const extracted = normalizeIntent({
      grade_level: GRADE_MENTION_PATTERN.exec(normalizedMessage)?.[1],
      sessions_per_week: SESSIONS_MENTION_PATTERN.exec(normalizedMessage)?.[1]
    }).slots;
    if (slots.grade_level === undefined && extracted.grade_level) slots.grade_level = extracted.grade_level;
    if (slots.sessions_per_week === undefined && extracted.sessions_per_week !== undefined) {
      slots.sessions_per_week = extracted.sessions_per_week;
    }
  }

  let cleanedFollowup = intent.followup;
  if (cleanedFollowup?.kind === 'refine_price' && !PRICE_REFINE_MENTION_PATTERN.test(normalizedMessage)) {
    cleanedFollowup = undefined;
  }

  return {
    ...intent,
    slots,
    ...(cleanedFollowup ? { followup: cleanedFollowup } : { followup: undefined })
  };
}

function resolveRole(user: AdvisorChatUser | null | undefined): AdvisorUserRole {
  return user?.role ?? 'guest';
}

// ---------------------------------------------------------------------------
// Tiện ích dùng chung cho các nhánh
// ---------------------------------------------------------------------------

async function safeFacets(): Promise<SubjectFacet[]> {
  try {
    return await loadSubjectFacets();
  } catch (error) {
    console.error('[advisor] load facets failed:', error);
    return [];
  }
}

async function safePriceBands(): Promise<PriceBand[]> {
  try {
    return buildPriceBands(await fetchPublicPriceRange());
  } catch (error) {
    console.error('[advisor] load price range failed:', error);
    return [];
  }
}

/** Chọn câu hỏi làm rõ; chỉ truy vấn DB lấy môn / khoảng giá khi thật sự cần cho nút trả lời nhanh. */
async function resolveClarification(
  context: ChatContext,
  missingSlots: AdvisorIntent['missing_slots'],
  knownFacets?: SubjectFacet[]
): Promise<{ clarification: Clarification | null; facets: SubjectFacet[] }> {
  const base = { intent: context.intent.intent, slots: context.slots, missingSlots };
  let facets = knownFacets ?? [];
  let clarification = pickClarification({ ...base, facets });
  if (clarification?.slot === 'subject' && !knownFacets) {
    facets = await safeFacets();
    clarification = pickClarification({ ...base, facets });
  }
  if (clarification?.slot === 'max_price') {
    clarification = pickClarification({ ...base, facets, priceBands: await safePriceBands() });
  }
  return { clarification, facets };
}

/** AI #2 (ưu tiên NVIDIA NIM khi bật, fallback Gemini/câu mẫu). */
async function generateAnswer(message: string, facts: Record<string, unknown>): Promise<string | null> {
  try {
    const text = await aiService.generateText(buildAnswerPrompt({ message, facts }), {
      systemInstruction: ANSWER_SYSTEM_INSTRUCTION,
      temperature: ANSWER_TEMPERATURE,
      providerScope: 'advisor'
    });
    const trimmed = text?.trim();
    return trimmed ? trimmed : null;
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error);
    console.warn(`[advisor] AI #2 lỗi, dùng câu trả lời mẫu: ${reason}`);
    return null;
  }
}

interface GroundedReply {
  reply: string;
  fallback_used: boolean;
  violations: number;
}

/** Gemini #2 + groundingGuard; lỗi hoặc vi phạm nhiều ➜ câu mẫu dựng từ dữ liệu. */
async function composeGroundedReply(
  message: string,
  facts: Record<string, unknown>,
  allowed: AllowedFacts,
  fallbackText: string
): Promise<GroundedReply> {
  const raw = await generateAnswer(message, facts);
  if (raw === null) {
    return { reply: fallbackText, fallback_used: true, violations: 0 };
  }
  const guarded = groundingGuard(raw, allowed);
  if (guarded.shouldFallback) {
    console.warn(`[advisor] groundingGuard loại câu trả lời (${guarded.violations} vi phạm), dùng câu mẫu.`);
    return { reply: fallbackText, fallback_used: true, violations: guarded.violations };
  }
  return { reply: guarded.reply, fallback_used: false, violations: guarded.violations };
}

function allowedFromCards(
  cards: readonly AdvisorCard[],
  extraAmounts: readonly number[] = [],
  requestedTutorName?: string | null
): AllowedFacts {
  const ids: string[] = [];
  const urls: string[] = [];
  const amounts: number[] = [...extraAmounts];
  const tutorNames: string[] = [];
  for (const card of cards) {
    urls.push(card.url);
    if (card.kind === 'course') {
      ids.push(card.course_id);
      amounts.push(card.price);
    } else if (card.kind === 'tutor') {
      ids.push(card.tutor_id);
      tutorNames.push(card.full_name);
    }
  }
  return {
    ids,
    urls,
    amounts,
    ...(requestedTutorName ? { requestedTutorName, tutorNames } : {})
  };
}

function userBudgetAmounts(slots: AdvisorSlots): number[] {
  return [slots.min_price, slots.max_price].filter((value): value is number => typeof value === 'number');
}

function appendQuestion(reply: string, clarification: Clarification | null): string {
  return clarification ? `${reply}\n\n${clarification.question}` : reply;
}

function cardIds(cards: readonly AdvisorCard[]): string[] {
  return cards.flatMap((card) => (card.kind === 'course' ? [card.course_id] : card.kind === 'tutor' ? [card.tutor_id] : []));
}

// ---------------------------------------------------------------------------
// Nhánh: câu mở đầu / ngoài phạm vi / rỗng
// ---------------------------------------------------------------------------

function replySmalltalk(): BranchResult {
  return {
    mode: 'smalltalk',
    reply: 'Xin chào! Mình là trợ lý tư vấn khóa học. Bạn muốn tìm khóa học Online, Video hay gia sư dạy tại nhà?',
    cards: [],
    quick_replies: [...STARTER_QUICK_REPLIES],
    confidence: 'LOW'
  };
}

function replyOutOfScope(): BranchResult {
  return {
    mode: 'refuse',
    reply:
      'Xin lỗi, mình chỉ hỗ trợ tư vấn khóa học, gia sư và quy trình đăng ký trên nền tảng nên chưa giúp được yêu cầu này.',
    cards: [],
    quick_replies: [...STARTER_QUICK_REPLIES],
    confidence: 'LOW'
  };
}

function replyEmptyMessage(): BranchResult {
  return {
    mode: 'empty',
    reply: 'Bạn hãy nhập nội dung cần tư vấn nhé, ví dụ: "con mình lớp 9 muốn ôn thi vào 10".',
    cards: [],
    quick_replies: [...STARTER_QUICK_REPLIES],
    confidence: 'LOW'
  };
}

// ---------------------------------------------------------------------------
// Nhánh: tìm khóa học / gia sư
// ---------------------------------------------------------------------------

/**
 * "rẻ hơn": siết ngân sách xuống dưới mức giá thấp nhất trong các thẻ vừa hiển thị
 * (hoặc dưới giá của thẻ người dùng nhắc tới), bỏ qua khóa miễn phí; chỉ đổi giá, các thông tin khác giữ nguyên.
 */
const CHEAPER_REQUEST_PATTERN = /\b(re hon|(?:gia|hoc phi) (?:thap|mem) hon|it tien hon)\b/;

async function applyPriceRefinement(context: ChatContext): Promise<AdvisorSlots> {
  // AI có thể bỏ sót refine_price với câu "rẻ hơn" (VD nút "Tìm khóa rẻ hơn") ➜ nhận diện bằng code.
  const followup =
    context.intent.followup ??
    (CHEAPER_REQUEST_PATTERN.test(normalizeVietnamese(context.message))
      ? { kind: 'refine_price' as const, card_indexes: [] }
      : undefined);
  if (followup?.kind !== 'refine_price' || context.intent.slots.max_price !== undefined) return context.slots;
  if (context.lastCardIds.length === 0) return context.slots;

  try {
    const shown = await fetchPublicCourseData(context.lastCardIds);
    const byId = new Map(shown.map((course) => [course.course_id, course]));
    const referenced = followup.card_indexes
      .map((index) => byId.get(context.lastCardIds[index - 1] ?? ''))
      .filter((course): course is CourseCandidateData => course !== undefined);
    const pool = referenced.length > 0 ? referenced : shown;
    if (pool.length === 0) return context.slots;

    // Khóa miễn phí không thể rẻ hơn nữa nên bỏ qua; chỉ siết khi còn khóa có phí để so.
    const paidPrices = pool.map((course) => course.price).filter((price) => price > 1);
    return paidPrices.length > 0 ? { ...context.slots, max_price: Math.min(...paidPrices) - 1 } : context.slots;
  } catch (error) {
    console.error('[advisor] refine price failed:', error);
    return context.slots;
  }
}

async function handleClarify(
  context: ChatContext,
  retrieval: RetrievalResult,
  hasWeakResults: boolean
): Promise<BranchResult> {
  const { clarification, facets } = await resolveClarification(context, retrieval.missing_slots, retrieval.facets);
  const lead = retrieval.unmatchedRequestedTutorName
    ? `Hiện chưa tìm thấy gia sư nào tên "${retrieval.unmatchedRequestedTutorName}" trên hệ thống.`
    : hasWeakResults
      ? 'Mình chưa chắc đã hiểu đúng nhu cầu của bạn.'
      : 'Hiện mình chưa tìm thấy khóa học nào khớp với mô tả của bạn.';
  const closing = clarification
    ? ''
    : retrieval.unmatchedRequestedTutorName
      ? 'Bạn muốn tìm gia sư theo môn học, khối lớp hay hình thức học nào để mình gợi ý phù hợp nhé?'
      : 'Bạn thử mô tả lại hoặc đổi tiêu chí (môn học, ngân sách, hình thức học) giúp mình nhé.';
  const reply = [lead, buildFacetsSentence(facets), clarification?.question ?? closing].filter(Boolean).join(' ');

  const quickReplies =
    clarification && clarification.quick_replies.length > 0 ? clarification.quick_replies : subjectQuickReplies(facets);
  return {
    mode: 'clarify',
    reply,
    cards: [],
    quick_replies: quickReplies,
    confidence: 'LOW',
    degraded: retrieval.degraded,
    retrieval_confidence: retrieval.confidence,
    slots: context.slots
  };
}

function hasStrongEvidenceForCards(retrieval: RetrievalResult): boolean {
  if (retrieval.confidence === 'HIGH') return retrieval.candidates.length > 0;
  if (retrieval.confidence !== 'MEDIUM' || retrieval.candidates.length === 0) return false;

  const bestSimilarity = Math.max(0, ...retrieval.candidates.map((c) => c.similarity));
  const bestLexical = Math.max(0, ...retrieval.candidates.map((c) => c.lexical_score));
  return (
    bestSimilarity >= advisorConfig.confidence.highSimilarity ||
    bestLexical >= advisorConfig.confidence.lexicalMedium
  );
}

/** Có giới hạn giá nhưng chưa nêu môn / khối lớp / trình độ / mục tiêu, và không phải tìm gia sư. */
function isPriceOnlyRequest(context: ChatContext, slots: AdvisorSlots): boolean {
  if (context.intent.intent === 'find_tutor') return false;
  if (slots.min_price === undefined && slots.max_price === undefined) return false;
  return !slots.subject && !slots.grade_level && !slots.level && !slots.goal;
}

/** [C4] Liệt kê khóa công khai theo khoảng giá (rẻ trước); null khi không có khóa nào hoặc lỗi DB ➜ dùng nhánh hỏi lại như cũ. */
async function handlePriceOnlyListing(context: ChatContext, retrieval: RetrievalResult): Promise<BranchResult | null> {
  let courses: CourseCandidateData[];
  try {
    courses = await fetchPublicCoursesByPrice(context.slots, MAX_CARDS);
  } catch (error) {
    console.error('[advisor] price-only listing failed:', error);
    return null;
  }
  if (courses.length === 0) return null;

  const cards: AdvisorCard[] = courses.map(toCourseCard);
  const facts = {
    mode: 'answer',
    nhu_cau_da_biet: sortedSlots(context.slots),
    khoa_hoc: courses.map((course, index) => describeCourseFact(course, index + 1))
  };
  const grounded = await composeGroundedReply(
    context.message,
    facts,
    allowedFromCards(cards, userBudgetAmounts(context.slots)),
    buildCandidatesFallback(courses, [], false)
  );

  return {
    mode: 'answer',
    reply: grounded.reply,
    cards,
    quick_replies: buildFollowupReplies(courses.length),
    confidence: 'HIGH',
    degraded: retrieval.degraded,
    fallback_used: grounded.fallback_used,
    retrieval_confidence: retrieval.confidence,
    guard_violations: grounded.violations,
    slots: context.slots
  };
}

async function handleCatalogSearch(context: ChatContext): Promise<BranchResult> {
  const slots = await applyPriceRefinement(context);
  const effective: ChatContext = { ...context, slots };
  const requestedTutorName = extractRequestedTutorName(context.message);
  const retrieval = await retrieve({ ...context.intent, slots }, context.message);

  if (retrieval.unmatchedRequestedTutorName) {
    return handleClarify(effective, retrieval, false);
  }

  if (!hasStrongEvidenceForCards(retrieval)) {
    // [C4] Chỉ nêu khoảng giá thì truy hồi ngữ nghĩa không khớp gì ➜ lọc thẳng khóa trong DB theo giá thay vì hỏi lại.
    if (isPriceOnlyRequest(context, slots)) {
      const priced = await handlePriceOnlyListing(effective, retrieval);
      if (priced) return priced;
    }
    return handleClarify(effective, retrieval, retrieval.candidates.length > 0);
  }

  const eligibleCandidates =
    retrieval.confidence === 'MEDIUM'
      ? retrieval.candidates.filter(
          (c) =>
            c.similarity >= advisorConfig.confidence.highSimilarity ||
            c.lexical_score >= advisorConfig.confidence.lexicalMedium
        )
      : retrieval.candidates;

  const courses = eligibleCandidates.flatMap((candidate) => (candidate.kind === 'course' ? [candidate.course] : []));
  const tutors = eligibleCandidates.flatMap((candidate) => (candidate.kind === 'tutor' ? [candidate.tutor] : []));
  const ordered: AdvisorCard[] =
    context.intent.intent === 'find_tutor'
      ? tutors.length > 0
        ? tutors.map(toTutorCard)
        : courses.map(toCourseCard)
      : [...courses.map(toCourseCard), ...tutors.map(toTutorCard)];
  const maxCards =
    retrieval.confidence === 'MEDIUM'
      ? Math.min(MAX_CARDS, advisorConfig.hedgeMaxCards)
      : MAX_CARDS;
  const cards = ordered.slice(0, maxCards);

  if (cards.length === 0) {
    return handleClarify(effective, retrieval, false);
  }

  const shownCourses = courses.filter((course) => cards.some((card) => card.kind === 'course' && card.course_id === course.course_id));
  const shownTutors = tutors.filter((tutor) => cards.some((card) => card.kind === 'tutor' && card.tutor_id === tutor.tutor_id));
  const hedge = retrieval.confidence === 'MEDIUM';

  const facts = {
    mode: hedge ? 'hedge' : 'answer',
    nhu_cau_da_biet: sortedSlots(slots),
    khoa_hoc: shownCourses.map((course, index) => describeCourseFact(course, index + 1)),
    gia_su: shownTutors.map((tutor, index) => describeTutorFact(tutor, index + 1))
  };
  const grounded = await composeGroundedReply(
    context.message,
    facts,
    allowedFromCards(cards, userBudgetAmounts(slots), requestedTutorName),
    buildCandidatesFallback(shownCourses, shownTutors, hedge)
  );

  const { clarification } = hedge
    ? await resolveClarification(effective, retrieval.missing_slots)
    : { clarification: null };
  const quickReplies =
    clarification && clarification.quick_replies.length > 0
      ? clarification.quick_replies
      : buildFollowupReplies(shownCourses.length);

  return {
    mode: hedge ? 'hedge' : 'answer',
    reply: appendQuestion(grounded.reply, clarification),
    cards,
    quick_replies: quickReplies,
    confidence: retrieval.confidence,
    degraded: retrieval.degraded,
    fallback_used: grounded.fallback_used,
    retrieval_confidence: retrieval.confidence,
    guard_violations: grounded.violations,
    slots
  };
}

// ---------------------------------------------------------------------------
// Nhánh: chính sách & học Offline
// ---------------------------------------------------------------------------

function refundTopicAsked(message: string): boolean {
  return REFUND_PATTERN.test(normalizeVietnamese(message));
}

function refundAdviceFor(slots: AdvisorSlots, policy?: PolicySettings): RefundAdvice {
  return getRefundAdvice(slots.learning_mode === 'any' ? undefined : slots.learning_mode, policy);
}

async function handlePolicy(context: ChatContext): Promise<BranchResult> {
  const [retrieval, policy] = await Promise.all([retrieve(context.intent), getPolicySettings()]);
  const entriesById = new Map<AdvisorPolicyId, AdvisorPolicyEntry>(
    getAdvisorPolicyEntries(policy).map((entry) => [entry.id, entry])
  );
  const entries = retrieval.policies.flatMap((hit) => {
    const entry = entriesById.get(hit.policy_id);
    return entry ? [entry] : [];
  });
  const refund = refundTopicAsked(context.message) ? refundAdviceFor(context.slots, policy) : null;

  if (entries.length === 0 && !refund) {
    return {
      mode: 'policy',
      reply: 'Mình chưa tìm thấy quy định phù hợp với câu hỏi này. Bạn chọn một chủ đề bên dưới hoặc hỏi cụ thể hơn nhé.',
      cards: [],
      quick_replies: [...POLICY_TOPIC_REPLIES],
      confidence: 'LOW',
      degraded: retrieval.degraded,
      retrieval_confidence: retrieval.confidence
    };
  }

  const facts = {
    mode: 'policy',
    quy_dinh: entries.map((entry) => ({ tieu_de: entry.title, noi_dung: entry.content })),
    hoan_tien: refund ? refund.message : undefined
  };
  const allowed: AllowedFacts = {
    ids: [],
    urls: [],
    amounts: [...collectAmounts(entries.map((entry) => entry.content)), ...userBudgetAmounts(context.slots)]
  };
  const grounded = await composeGroundedReply(
    context.message,
    facts,
    allowed,
    buildPolicyFallback(entries, refund)
  );

  return {
    mode: 'policy',
    reply: grounded.reply,
    cards: [],
    quick_replies: [...POLICY_TOPIC_REPLIES],
    confidence: retrieval.confidence === 'LOW' && refund ? 'MEDIUM' : retrieval.confidence,
    degraded: retrieval.degraded,
    fallback_used: grounded.fallback_used,
    retrieval_confidence: retrieval.confidence,
    guard_violations: grounded.violations
  };
}

async function safeReferencePrices(slots: AdvisorSlots): Promise<ReferencePricesResult | null> {
  try {
    return await getReferencePrices(slots);
  } catch (error) {
    console.error('[advisor] reference prices failed:', error);
    return null;
  }
}

async function handleOfflineGuide(context: ChatContext): Promise<BranchResult> {
  const scheduleIssue = detectUnrealisticScheduleQuery(context.message);
  if (scheduleIssue) {
    const prices = await safeReferencePrices({ ...context.slots, sessions_per_week: undefined });
    const priceTable = prices && prices.rows.length > 0 ? buildOfflineFallback(undefined, prices) : '';
    const reply = [
      scheduleIssue.message,
      priceTable,
      'Bạn có thể bấm nút bên dưới để mở form Tìm gia sư và chọn lịch học phù hợp nhé.'
    ]
      .filter(Boolean)
      .join('\n\n');

    return {
      mode: 'offline_guide',
      reply,
      cards: [toRequestFormCard()],
      quick_replies: [],
      confidence: 'HIGH'
    };
  }

  // Học Offline đi theo quy trình gửi yêu cầu mở lớp; chỉ giữ khóa loại Offline nếu có, không kèm khóa Online/Video.
  const searchCourses = context.intent.intent !== 'offline_guide';
  const retrieval = searchCourses ? await retrieve(context.intent) : null;

  const policy = await getPolicySettings();
  const courses = (retrieval?.candidates ?? []).flatMap((candidate) =>
    candidate.kind === 'course' && candidate.course.course_type === 'offline' ? [candidate.course] : []
  );
  const flow = getAdvisorPolicyEntries(policy).find((entry) => entry.id === 'offline_flow');
  const prices = await safeReferencePrices(context.slots);
  const draft = draftClassRequest(context.slots);
  const refund = refundTopicAsked(context.message) ? refundAdviceFor({ ...context.slots, learning_mode: 'offline' }, policy) : null;

  const courseCards = courses.slice(0, MAX_CARDS - 1).map(toCourseCard);
  const cards: AdvisorCard[] = [toRequestFormCard(), ...courseCards];

  const priceRows = (prices?.rows ?? []).map((row) => ({
    so_buoi_moi_tuan: row.sessions_per_week,
    gia_su_sinh_vien: row.student_tutor_label,
    giao_vien: row.teacher_tutor_label
  }));
  const facts = {
    mode: 'offline_guide',
    quy_trinh: flow?.content,
    nhom_lop_tra_gia: prices?.grade_group ?? null,
    bang_gia_tham_khao_moi_thang: priceRows,
    nhu_cau_da_biet: sortedSlots(context.slots),
    thong_tin_con_thieu: draft.missing_fields,
    hoan_tien: refund ? refund.message : undefined,
    khoa_hoc_offline: courses.slice(0, MAX_CARDS - 1).map((course, index) => describeCourseFact(course, index + 1))
  };

  const priceAmounts = (prices?.rows ?? []).flatMap((row) => [
    row.student_tutor?.min,
    row.student_tutor?.max,
    row.teacher_tutor?.min,
    row.teacher_tutor?.max
  ]);
  const allowed = allowedFromCards(cards, [
    ...priceAmounts.filter((value): value is number => typeof value === 'number'),
    ...collectAmounts(flow ? [flow.content] : []),
    ...userBudgetAmounts(context.slots)
  ]);

  const grounded = await composeGroundedReply(
    context.message,
    facts,
    allowed,
    [buildOfflineFallback(flow, prices), refund?.message].filter(Boolean).join('\n\n')
  );

  const { clarification } = await resolveClarification(
    { ...context, intent: { ...context.intent, intent: 'offline_guide' } },
    context.intent.missing_slots
  );
  return {
    mode: 'offline_guide',
    reply: appendQuestion(grounded.reply, clarification),
    cards,
    quick_replies: clarification?.quick_replies ?? [],
    confidence: prices && prices.rows.length > 0 ? 'HIGH' : 'MEDIUM',
    degraded: retrieval?.degraded,
    fallback_used: grounded.fallback_used,
    retrieval_confidence: retrieval?.confidence ?? null,
    guard_violations: grounded.violations
  };
}

// ---------------------------------------------------------------------------
// Nhánh: so sánh, tình trạng của tôi, chọn 1 thẻ để mua
// ---------------------------------------------------------------------------

/** Số thứ tự thẻ (bắt đầu từ 1) ➜ ID khóa học trong lượt trước. Không nhắc số nào thì lấy tối đa 3 khóa đầu. */
function resolveComparedIds(context: ChatContext): string[] {
  const indexes = context.intent.followup?.card_indexes ?? [];
  if (indexes.length === 0) return context.lastCardIds.slice(0, MAX_CARDS);
  return indexes.flatMap((index) => {
    const id = context.lastCardIds[index - 1];
    return id ? [id] : [];
  });
}

async function handleCompare(context: ChatContext): Promise<BranchResult> {
  const ids = resolveComparedIds(context);
  const result = await compareCourses(ids, context.lastCardIds);

  if (result.status !== 'ok') {
    return {
      mode: 'compare',
      reply:
        'Mình chỉ so sánh được các khóa học vừa gợi ý ở trên. Bạn hãy tìm khóa học trước, rồi cho mình biết muốn so sánh những khóa nào (ví dụ: "so sánh cái 1 với cái 2") nhé.',
      cards: [],
      quick_replies: [...STARTER_QUICK_REPLIES],
      confidence: 'LOW'
    };
  }

  const cards = result.courses.map(toCourseCard);
  const facts = {
    mode: 'compare',
    khoa_hoc: result.courses.map((course, index) => describeCourseFact(course, index + 1)),
    hoc_phi_thap_nhat: result.courses.find((course) => course.course_id === result.cheapest_course_id)?.title ?? null,
    danh_gia_cao_nhat: result.courses.find((course) => course.course_id === result.highest_rated_course_id)?.title ?? null
  };
  const grounded = await composeGroundedReply(
    context.message,
    facts,
    allowedFromCards(cards, userBudgetAmounts(context.slots)),
    buildCompareFallback(result)
  );

  return {
    mode: 'compare',
    reply: grounded.reply,
    cards,
    quick_replies: buildFollowupReplies(1),
    confidence: 'HIGH',
    fallback_used: grounded.fallback_used,
    guard_violations: grounded.violations
  };
}

function walletActionCard(): AdvisorActionCard {
  return { kind: 'action', action: 'open_wallet', label: 'Xem ví của tôi', url: '/student/dashboard?tab=wallet' };
}

async function handleMyStatus(context: ChatContext): Promise<BranchResult> {
  if (context.role === 'guest') {
    return {
      mode: 'my_status',
      reply: 'Bạn cần đăng nhập bằng tài khoản học viên để mình xem được ví và đơn đăng ký của bạn.',
      cards: [{ kind: 'action', action: 'login', label: 'Đăng nhập', url: '/auth' }],
      quick_replies: [],
      confidence: 'HIGH'
    };
  }
  if (context.role !== 'student' || !context.user) {
    return {
      mode: 'my_status',
      reply: 'Phần tra cứu ví và đơn đăng ký khóa học chỉ dành cho tài khoản học viên.',
      cards: [],
      quick_replies: [],
      confidence: 'HIGH'
    };
  }

  const snapshot = await getStudentSnapshot(context.user.user_id, context.role);
  if (!snapshot) {
    return replyEmptyMessage();
  }

  // Dữ liệu ví/đơn của chính học viên được dựng bằng câu mẫu, không gửi cho Gemini.
  const lines = [`Số dư ví của bạn là ${formatVndBalance(snapshot.wallet_balance)}.`];
  if (snapshot.unpaid_bookings.length > 0) {
    const unpaid = snapshot.unpaid_bookings
      .map((booking) => `"${booking.course_title}" (${formatVndLabel(booking.total_amount)})`)
      .join(', ');
    lines.push(`Bạn có ${snapshot.unpaid_bookings.length} đơn đăng ký chưa thanh toán: ${unpaid}.`);
  } else {
    lines.push('Bạn chưa có đơn đăng ký nào đang chờ thanh toán.');
  }
  lines.push(`Bạn đã đăng ký và thanh toán ${snapshot.owned_course_ids.length} khóa học.`);

  return {
    mode: 'my_status',
    reply: lines.join(' '),
    cards: [walletActionCard()],
    quick_replies: [],
    confidence: 'HIGH'
  };
}

const PURCHASE_AFFORDABILITY_PATTERN =
  /(?:\bdu\s+tien\b|\bmua\s+(?:duoc|khoa|cai)\b|\bthanh\s+toan\s+(?:duoc|khoa|cai)\b|\bdang\s+ky\s+(?:duoc|khoa|cai)\b)/;

function extractCardIndexFallback(message: string): number | undefined {
  const norm = normalizeVietnamese(message);
  if (/\b(?:dau\s+tien|thu\s+nhat)\b/.test(norm)) return 1;
  if (/\bthu\s+hai\b/.test(norm)) return 2;
  if (/\bthu\s+ba\b/.test(norm)) return 3;
  const match = /\b(?:thu|so|cai|khoa)\s*([1-5])\b/.exec(norm);
  return match ? Number(match[1]) : undefined;
}

/** Người dùng chọn 1 thẻ ("cái thứ 2", "mua khóa này") ➜ tư vấn mua theo vai trò và số dư ví. */
async function handlePickCard(context: ChatContext): Promise<BranchResult | null> {
  const index = context.intent.followup?.card_indexes[0] ?? extractCardIndexFallback(context.message) ?? 1;
  const courseId = context.lastCardIds[index - 1];
  if (!courseId) return null;

  const [course] = await fetchPublicCourseData([courseId]);
  if (!course) return null;

  const snapshot = context.user ? await getStudentSnapshot(context.user.user_id, context.role) : null;
  const advice = buildPurchaseAdvice(context.role, course, snapshot);
  const cards: AdvisorCard[] = [toCourseCard(course), ...advice.cards];

  return {
    mode: 'purchase',
    reply: advice.message,
    cards,
    quick_replies: [],
    confidence: 'HIGH'
  };
}

// ---------------------------------------------------------------------------
// Điều phối chính
// ---------------------------------------------------------------------------

const POLICY_QUESTION_PATTERN =
  /\b(chinh sach|quy dinh|hoan tien|hoan lai|ky quy|escrow|huy lop|huy khoa|dieu khoan|quy trinh thanh toan|cach thanh toan)\b/;
const OFFLINE_TUTOR_REQUEST_PATTERN =
  /\b(mo lop|tao lop|yeu cau tim gia su|yeu cau mo lop|gia su tai nha|day kem tai nha|hoc offline|lop offline)\b/;

async function route(context: ChatContext): Promise<BranchResult> {
  const { intent } = context.intent;
  const followupKind = context.intent.followup?.kind;
  const normalizedMsg = normalizeVietnamese(context.message);

  if (intent === 'out_of_scope') return replyOutOfScope();
  if (intent === 'smalltalk') return replySmalltalk();
  if (intent === 'compare' || followupKind === 'compare') return handleCompare(context);

  const isPurchaseFollowup =
    followupKind === 'pick_card' ||
    (context.lastCardIds.length > 0 &&
      intent !== 'policy_faq' &&
      PURCHASE_AFFORDABILITY_PATTERN.test(normalizedMsg));
  if (isPurchaseFollowup) {
    const purchase = await handlePickCard(context);
    if (purchase) return purchase;
  }

  if (intent === 'my_status') return handleMyStatus(context);
  if (
    intent === 'policy_faq' ||
    (intent !== 'offline_guide' &&
      context.slots.learning_mode !== 'offline' &&
      !OFFLINE_TUTOR_REQUEST_PATTERN.test(normalizedMsg) &&
      POLICY_QUESTION_PATTERN.test(normalizedMsg))
  ) {
    return handlePolicy(context);
  }

  if (detectUnrealisticScheduleQuery(context.message)) {
    return handleOfflineGuide(context);
  }

  const offlineSearch = context.slots.learning_mode === 'offline' && (intent === 'search_course' || intent === 'refine');
  const explicitOfflineTutorRequest =
    context.slots.learning_mode !== 'online' &&
    context.slots.learning_mode !== 'video' &&
    !extractRequestedTutorName(context.message) &&
    OFFLINE_TUTOR_REQUEST_PATTERN.test(normalizedMsg);
  if (intent === 'offline_guide' || offlineSearch || explicitOfflineTutorRequest) {
    return handleOfflineGuide(context);
  }

  // search_course, refine, find_tutor và mọi ý định còn lại đều đi theo truy hồi khóa học/gia sư.
  return handleCatalogSearch(context);
}

function toResult(
  branch: BranchResult,
  slots: AdvisorSlots,
  intent: AdvisorIntent,
  sessionId: string,
  cacheHit: boolean
): AdvisorHandleResult {
  const result: AdvisorHandleResult = {
    reply: branch.reply,
    cards: branch.cards,
    quick_replies: branch.quick_replies,
    slots: branch.slots ?? slots,
    confidence: branch.confidence,
    sessionId,
    meta: {
      intent: intent.intent,
      mode: branch.mode,
      rewritten_queries: intent.rewritten_queries,
      card_ids: cardIds(branch.cards),
      retrieval_confidence: branch.retrieval_confidence ?? null,
      guard_violations: branch.guard_violations ?? 0,
      cache_hit: cacheHit
    }
  };
  if (branch.fallback_used) result.fallback_used = true;
  if (branch.degraded) result.degraded = branch.degraded;
  return result;
}

function toErrorResult(sessionId: string, slots: AdvisorSlots): AdvisorHandleResult {
  return {
    reply: 'Hệ thống tư vấn đang bận, bạn vui lòng thử lại sau ít phút nhé.',
    cards: [],
    quick_replies: [...STARTER_QUICK_REPLIES],
    slots,
    confidence: 'LOW',
    sessionId,
    fallback_used: true,
    meta: {
      intent: 'smalltalk',
      mode: 'error',
      rewritten_queries: [],
      card_ids: [],
      retrieval_confidence: null,
      guard_violations: 0,
      cache_hit: false
    }
  };
}

/** Xử lý 1 lượt chat. Không bao giờ ném lỗi. */
export async function handleChat(input: AdvisorHandleInput): Promise<AdvisorHandleResult> {
  const sessionId = input.sessionId && SESSION_ID_PATTERN.test(input.sessionId) ? input.sessionId : randomUUID();
  const previousSlots = sanitizeSlots(input.slots);
  let slots = mergeSlots(previousSlots, undefined);

  try {
    const message = collapseWhitespace(typeof input.message === 'string' ? input.message : '').slice(0, MAX_MESSAGE_CHARS);
    const user = input.user ?? null;

    if (!message) {
      const empty = replyEmptyMessage();
      return toResult(empty, slots, normalizeIntent({ intent: 'smalltalk' }), sessionId, false);
    }

    const history = sanitizeHistory(input.history);
    const lastCardIds = sanitizeCardIds(input.lastCardIds);

    const intent = cleanIntentSlots(await extractIntent(message, history, previousSlots), message);
    // Câu chào / ngoài phạm vi không mang thông tin tìm kiếm: giữ nguyên thông tin của các lượt trước.
    const keepPrevious = intent.intent === 'smalltalk' || intent.intent === 'out_of_scope';
    slots = mergeSlots(previousSlots, keepPrevious ? undefined : intent.slots);
    const context: ChatContext = { message, history, slots, intent, lastCardIds, user, role: resolveRole(user) };

    const cacheKey = buildCacheKey(context);
    if (cacheKey) {
      const cached = readCache(cacheKey);
      if (cached) {
        return { ...cached, sessionId, meta: { ...cached.meta, cache_hit: true } };
      }
    }

    const branch = await route(context);
    const result = toResult(branch, slots, intent, sessionId, false);

    // Chỉ lưu bản trả lời "thật": không lưu câu mẫu khi lỗi tạm thời để lần sau còn được thử lại.
    const cacheable = !branch.fallback_used && ['answer', 'hedge', 'clarify', 'policy', 'offline_guide'].includes(branch.mode);
    if (cacheKey && cacheable) writeCache(cacheKey, result);
    return result;
  } catch (error) {
    console.error('[advisor] handleChat failed:', error);
    return toErrorResult(sessionId, slots);
  }
}

export const advisorService = { handleChat };

export default advisorService;
