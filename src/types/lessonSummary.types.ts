export type LessonSummaryStatusType = 'none' | 'processing' | 'completed' | 'failed';

export class CourseServiceError extends Error {
  statusCode: number;

  constructor(statusCode: number, message: string) {
    super(message);
    this.name = 'CourseServiceError';
    this.statusCode = statusCode;
  }
}

export type LessonSummarySourceMode =
  | 'youtube_captions'
  | 'youtube_video'
  | 'uploaded_file'
  | 'remote_video_url'
  | 'failed';

export interface LessonSummaryTimestamp {
  time: string;
  title: string;
  detail: string;
}

export interface LessonAiSummaryData {
  overview: string;
  key_points: string[];
  keywords: string[];
  timestamps: LessonSummaryTimestamp[];
}

export interface LessonSummaryGenerationOutput extends LessonAiSummaryData {
  transcript: string;
}

export interface VideoChunkWindow {
  startOffsetSeconds: number;
  endOffsetSeconds: number;
  startOffset: string;
  endOffset: string;
  label: string;
}

export interface LocalTempMediaFile {
  filePath: string;
  mimeType: string;
  displayName?: string;
  /** Xóa file trên ổ đĩa trong finally sau khi xử lý xong (mặc định true với file tạm). */
  cleanupTempFile?: boolean;
}

export interface SummarizeLessonInput {
  lessonId: string;
  title?: string;
  videoUrl?: string;
  tempFile?: LocalTempMediaFile;
  /** Tổng thời lượng video tính bằng giây nếu đã biết trước. */
  durationSeconds?: number;
  /** Độ dài mỗi chunk phân tích video (mặc định 1200s = 20 phút). */
  chunkDurationSeconds?: number;
  /**
   * video_url của bài học tại thời điểm bắt đầu tóm tắt. Kết quả chỉ được lưu nếu bài học vẫn còn
   * video này (gia sư chưa đổi video trong lúc AI đang chạy).
   */
  expectedVideoUrl?: string;
}

export interface YouTubeTranscriptResult {
  videoId: string;
  canonicalUrl: string;
  transcript: string | null;
  durationSeconds: number | null;
  languageCode?: string;
  isUnavailable?: boolean;
  unavailableReason?: string;
}

export interface SummarizeLessonResult {
  lesson_id: string;
  summary_status: 'completed' | 'failed';
  ai_summary: LessonAiSummaryData | null;
  transcript: string | null;
  summary_model: string | null;
  summary_error: string | null;
  summary_updated_at: Date;
  source_mode: LessonSummarySourceMode;
}

export interface LessonSummaryDependencies {
  fetchImpl?: typeof fetch;
  sleepImpl?: (ms: number) => Promise<void>;
  /** Phân giải tên miền (để kiểm tra link video không trỏ vào mạng nội bộ); mặc định dns.lookup. */
  lookupImpl?: (hostname: string) => Promise<Array<{ address: string; family: number }>>;
}

export interface UpdateLessonSummaryPayload {
  ai_summary?: Partial<LessonAiSummaryData>;
  overview?: string;
  key_points?: string[];
  keywords?: string[];
  timestamps?: LessonSummaryTimestamp[];
  transcript?: string | null;
}

export interface LessonSummaryDetailResponse {
  lesson_id: string;
  course_id: string;
  title: string;
  summary_status: LessonSummaryStatusType;
  has_ai_summary: boolean;
  ai_summary: LessonAiSummaryData | null;
  transcript: string | null;
  summary_error: string | null;
  summary_model: string | null;
  summary_updated_at: Date | null;
}

export type LessonApprovalStatusType = 'pending' | 'approved' | 'rejected';

export interface LessonVisibilityOptions {
  /** Có bao gồm các bài chưa được Admin duyệt (`pending`/`rejected`) hay không. */
  includeUnapproved?: boolean;
  /** Có trả `video_url` thật cho bài đã được duyệt hay không (`false` sẽ che thành `null`). */
  canViewApprovedVideoUrl?: boolean;
  /** Có trả `video_url` thật cho bài chưa được duyệt hay không (chỉ Admin & Gia sư chủ khóa). */
  canViewUnapprovedVideoUrl?: boolean;
}

export interface PublicCourseLessonView {
  lesson_id: string;
  course_id: string;
  title: string;
  description: string | null;
  video_url: string | null;
  order_index: number;
  approval_status: LessonApprovalStatusType;
  rejection_reason: string | null;
  reviewed_at: Date | null;
  summary_status: LessonSummaryStatusType;
  has_ai_summary: boolean;
  summary_error: string | null;
  summary_model: string | null;
  summary_updated_at: Date | null;
  created_at: Date;
  updated_at: Date;
}

export interface TriggerSummarizeResponse {
  lesson_id: string;
  course_id: string;
  summary_status: 'processing';
}
