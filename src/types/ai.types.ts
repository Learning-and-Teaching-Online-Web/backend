export type QuizDifficulty = 'easy' | 'medium' | 'hard';

export interface AiQuizOption {
  content: string;
  is_correct: boolean;
}

export interface AiQuizQuestion {
  question_text: string;
  explanation: string;
  source_lesson_id?: string | null;
  source_timestamp_seconds?: number | null;
  options: AiQuizOption[];
}

export interface GeneratedQuizPayload {
  title: string;
  questions: AiQuizQuestion[];
}

export interface LessonQuizPromptContextItem {
  lessonId: string;
  orderIndex: number;
  title: string;
  summaryContext: string;
}

export interface GenerateQuizPromptParams {
  topic?: string;
  difficulty?: QuizDifficulty;
  numQuestions?: number;
  courseTitle?: string;
  lessonTitle?: string;
  lessonSummaryContext?: string;
  lessonContexts?: LessonQuizPromptContextItem[];
}

export interface AiGenerationOptions {
  model?: string;
  fallbackModels?: string[];
  maxRetriesPerModel?: number;
  retryDelayMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  systemInstruction?: string;
  temperature?: number;
  /** Phạm vi gọi AI: 'advisor' cho phép ưu tiên NVIDIA NIM + fallback Gemini; 'default' dùng Gemini. */
  providerScope?: 'default' | 'advisor';
  /** Ghim cố định một Gemini API key (dùng nội bộ cho vòng đời file media trên Gemini Files API). */
  pinnedApiKey?: string;
}

/** Loại tác vụ khi tạo embedding (giúp Gemini tối ưu vector cho tài liệu hay cho câu truy vấn). */
export type EmbeddingTaskType = 'RETRIEVAL_DOCUMENT' | 'RETRIEVAL_QUERY' | 'SEMANTIC_SIMILARITY';

export interface EmbedTextsOptions {
  /** Mặc định 'RETRIEVAL_DOCUMENT'. */
  taskType?: EmbeddingTaskType;
  /** Số chiều vector đầu ra. Mặc định env.advisorEmbedDim (1536). */
  dimension?: number;
  /** Mặc định env.geminiEmbeddingModel. */
  model?: string;
  /** Số chuỗi tối đa mỗi lần gọi API. Mặc định 50. */
  batchSize?: number;
  /** Số lần gọi tối đa cho mỗi lô khi gặp lỗi tạm thời (503/429...). Mặc định 3. */
  maxAttempts?: number;
  retryDelayMs?: number;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Chuẩn hóa L2 mỗi vector (mặc định true, vì vector Gemini ở 1536 chiều có độ dài ≈ 0.69). */
  normalize?: boolean;
}

export interface EmbedTextsResult {
  /** Vector theo đúng thứ tự của mảng texts đầu vào. */
  vectors: number[][];
  /** Model đã dùng, lưu vào catalog_embeddings.embedding_model. */
  model: string;
}
