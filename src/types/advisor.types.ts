/**
 * Type dùng chung cho Chatbox AI tư vấn khóa học (Hybrid RAG) [BE-ADV-01].
 * Quy ước: không dùng `any`; mọi dữ liệu từ Gemini phải đi qua normalizeIntent() trước khi dùng.
 */

// ---------------------------------------------------------------------------
// Ý định & thông tin (slots) rút ra từ câu hỏi của người dùng
// ---------------------------------------------------------------------------

export const ADVISOR_INTENT_NAMES = [
  'search_course',
  'find_tutor',
  'offline_guide',
  'policy_faq',
  'my_status',
  'compare',
  'refine',
  'smalltalk',
  'out_of_scope'
] as const;
export type AdvisorIntentName = (typeof ADVISOR_INTENT_NAMES)[number];

export const LEARNING_MODES = ['online', 'video', 'offline', 'any'] as const;
export type LearningMode = (typeof LEARNING_MODES)[number];

export const ADVISOR_GRADE_LEVELS = [
  'grade_1',
  'grade_2',
  'grade_3',
  'grade_4',
  'grade_5',
  'grade_6',
  'grade_7',
  'grade_8',
  'grade_9',
  'grade_10',
  'grade_11',
  'grade_12'
] as const;
/** Khớp enum GradeLevel trong schema.prisma. */
export type AdvisorGradeLevel = (typeof ADVISOR_GRADE_LEVELS)[number];

export const ADVISOR_SLOT_KEYS = [
  'learning_mode',
  'subject',
  'grade_level',
  'level',
  'min_price',
  'max_price',
  'goal',
  'sessions_per_week',
  'district',
  'province'
] as const;
export type AdvisorSlotKey = (typeof ADVISOR_SLOT_KEYS)[number];

/** Các "ô thông tin" bot cần để tư vấn. `learning_mode = 'any'` nghĩa là chưa xác định. */
export interface AdvisorSlots {
  learning_mode: LearningMode;
  subject?: string;
  grade_level?: AdvisorGradeLevel;
  level?: string;
  /** Đơn vị VND. */
  min_price?: number;
  /** Đơn vị VND. */
  max_price?: number;
  goal?: string;
  /** Chỉ nhận 2–5 (số buổi/tuần học offline). */
  sessions_per_week?: number;
  district?: string;
  province?: string;
}

export const ADVISOR_FOLLOWUP_KINDS = ['compare', 'refine_price', 'pick_card', 'change_mode'] as const;
export type AdvisorFollowupKind = (typeof ADVISOR_FOLLOWUP_KINDS)[number];

/** Câu nối tiếp lượt trước ("so sánh cái 1 với cái 2", "rẻ hơn", "cái thứ 2"). */
export interface AdvisorFollowup {
  kind: AdvisorFollowupKind;
  /** Số thứ tự thẻ (bắt đầu từ 1) mà người dùng nhắc tới, tối đa 3 phần tử. */
  card_indexes: number[];
}

/** Kết quả "hiểu câu hỏi" đã được chuẩn hóa. */
export interface AdvisorIntent {
  intent: AdvisorIntentName;
  slots: AdvisorSlots;
  /** 0–3 câu truy vấn viết lại (tiếng Việt, mỗi câu ≤ 200 ký tự) dùng để embed/tìm kiếm. */
  rewritten_queries: string[];
  missing_slots: AdvisorSlotKey[];
  /** 0–1: độ chắc chắn của việc hiểu câu hỏi (khác với mức tự tin của kết quả truy hồi). */
  confidence: number;
  followup?: AdvisorFollowup;
}

// ---------------------------------------------------------------------------
// Hội thoại, thẻ gợi ý & API
// ---------------------------------------------------------------------------

export type AdvisorChatRole = 'user' | 'assistant';

export interface AdvisorHistoryMessage {
  role: AdvisorChatRole;
  content: string;
}

export type AdvisorCourseType = 'online' | 'offline' | 'video';

export interface AdvisorCourseCard {
  kind: 'course';
  course_id: string;
  title: string;
  course_type: AdvisorCourseType;
  price: number;
  is_free: boolean;
  price_label: string;
  tutor_name: string;
  rating: number | null;
  has_seats: boolean;
  url: string;
}

export interface AdvisorTutorCard {
  kind: 'tutor';
  tutor_id: string;
  full_name: string;
  avatar_url: string | null;
  university: string | null;
  major: string | null;
  rating: number | null;
  url: string;
}

export type AdvisorActionType = 'login' | 'open_wallet' | 'open_request_form';

export interface AdvisorActionCard {
  kind: 'action';
  action: AdvisorActionType;
  label: string;
  url: string;
}

export type AdvisorCard = AdvisorCourseCard | AdvisorTutorCard | AdvisorActionCard;

export interface AdvisorQuickReply {
  label: string;
  /** Nội dung gửi đi khi người dùng bấm nút. */
  message: string;
}

export type AdvisorConfidenceLevel = 'HIGH' | 'MEDIUM' | 'LOW';

export interface AdvisorChatRequest {
  message: string;
  history?: AdvisorHistoryMessage[];
  slots?: Partial<AdvisorSlots>;
  lastCardIds?: string[];
  sessionId?: string;
}

export interface AdvisorChatResponse {
  reply: string;
  cards: AdvisorCard[];
  quick_replies: AdvisorQuickReply[];
  slots: AdvisorSlots;
  confidence: AdvisorConfidenceLevel;
  sessionId: string;
  /** true khi Gemini lỗi và bot dùng câu trả lời mẫu. */
  fallback_used?: boolean;
  /** Chế độ hạ cấp của truy hồi (VD: chỉ tìm theo ký tự khi embedding lỗi). */
  degraded?: 'lexical_only';
}

// ---------------------------------------------------------------------------
// Chỉ mục ngữ nghĩa (catalog_embeddings) [BE-ADV-03]
// ---------------------------------------------------------------------------

/** Khớp enum CatalogEntityType trong schema.prisma. */
export type AdvisorIndexEntityType = 'course' | 'tutor' | 'policy' | 'glossary';

/** Một đoạn văn bản công khai sẵn sàng để embed và lưu vào catalog_embeddings. */
export interface AdvisorIndexChunk {
  entity_type: AdvisorIndexEntityType;
  /** UUID (dạng text) của khóa học/gia sư, hoặc slug của policy/glossary. */
  entity_key: string;
  chunk_index: number;
  content: string;
  /** SHA-256 của content: không đổi thì không cần embed lại. */
  content_hash: string;
}
