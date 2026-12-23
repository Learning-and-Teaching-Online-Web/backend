"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.ADVISOR_REINDEX_FIRST_RUN_DELAY_MS = void 0;
exports.runAdvisorReindexOnce = runAdvisorReindexOnce;
exports.startAdvisorReindexJob = startAdvisorReindexJob;
const env_1 = require("../config/env");
const advisorIndexer_service_1 = require("../services/advisorIndexer.service");
/** Chờ một lúc sau khi server khởi động rồi mới chạy lần đầu, tránh tranh tài nguyên lúc khởi động. */
exports.ADVISOR_REINDEX_FIRST_RUN_DELAY_MS = 60_000;
let isRunning = false;
/** Chạy 1 lượt đối soát; bỏ qua nếu lượt trước chưa xong. Không bao giờ ném lỗi. */
async function runAdvisorReindexOnce() {
    if (isRunning)
        return;
    isRunning = true;
    try {
        const summary = await (0, advisorIndexer_service_1.reconcileAdvisorIndex)();
        console.log(`[advisorReindex] khóa học ${summary.courses}, gia sư ${summary.tutors}, embed ${summary.embedded}, ` +
            `xóa ${summary.deleted}, lỗi ${summary.failed}`);
    }
    catch (error) {
        console.error('[advisorReindex] reconcile failed:', error);
    }
    finally {
        isRunning = false;
    }
}
/**
 * Job nền đối soát chỉ mục tư vấn theo chu kỳ ADVISOR_REINDEX_INTERVAL_MINUTES (0 = tắt).
 * Bắt các trường hợp markDirty bị sót (server khởi động lại, embedding lỗi tạm thời...).
 */
function startAdvisorReindexJob() {
    const intervalMinutes = env_1.env.advisorReindexIntervalMinutes;
    if (!(intervalMinutes > 0)) {
        console.log('[advisorReindex] Job tắt (ADVISOR_REINDEX_INTERVAL_MINUTES = 0).');
        return;
    }
    const firstRun = setTimeout(() => void runAdvisorReindexOnce(), exports.ADVISOR_REINDEX_FIRST_RUN_DELAY_MS);
    firstRun.unref?.();
    const timer = setInterval(() => void runAdvisorReindexOnce(), intervalMinutes * 60 * 1000);
    timer.unref?.();
}
