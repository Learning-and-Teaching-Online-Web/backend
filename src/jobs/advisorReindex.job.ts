import { env } from '../config/env';
import { reconcileAdvisorIndex } from '../services/advisorIndexer.service';

/** Chờ một lúc sau khi server khởi động rồi mới chạy lần đầu, tránh tranh tài nguyên lúc khởi động. */
export const ADVISOR_REINDEX_FIRST_RUN_DELAY_MS = 60_000;

let isRunning = false;

/** Chạy 1 lượt đối soát; bỏ qua nếu lượt trước chưa xong. Không bao giờ ném lỗi. */
export async function runAdvisorReindexOnce(): Promise<void> {
  if (isRunning) return;
  isRunning = true;
  try {
    const summary = await reconcileAdvisorIndex();
    console.log(
      `[advisorReindex] khóa học ${summary.courses}, gia sư ${summary.tutors}, embed ${summary.embedded}, ` +
        `xóa ${summary.deleted}, lỗi ${summary.failed}`
    );
  } catch (error) {
    console.error('[advisorReindex] reconcile failed:', error);
  } finally {
    isRunning = false;
  }
}

/**
 * Job nền đối soát chỉ mục tư vấn theo chu kỳ ADVISOR_REINDEX_INTERVAL_MINUTES (0 = tắt).
 * Bắt các trường hợp markDirty bị sót (server khởi động lại, embedding lỗi tạm thời...).
 */
export function startAdvisorReindexJob(): void {
  const intervalMinutes = env.advisorReindexIntervalMinutes;
  if (!(intervalMinutes > 0)) {
    console.log('[advisorReindex] Job tắt (ADVISOR_REINDEX_INTERVAL_MINUTES = 0).');
    return;
  }

  const firstRun = setTimeout(() => void runAdvisorReindexOnce(), ADVISOR_REINDEX_FIRST_RUN_DELAY_MS);
  firstRun.unref?.();

  const timer = setInterval(() => void runAdvisorReindexOnce(), intervalMinutes * 60 * 1000);
  timer.unref?.();
}
