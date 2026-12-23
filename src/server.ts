import app from "./app";
import { env } from "./config/env";
import { startEscrowExpirationJob } from "./jobs/escrowExpiration.job";
import { startAdvisorReindexJob } from "./jobs/advisorReindex.job";
import { assertJwtSecretsConfigured } from "./utils/jwt.util";
import { recoverInterruptedLessonSummaries } from "./services/lessonSummary.service";

// Dừng khởi động nếu thiếu JWT_ACCESS_SECRET / JWT_REFRESH_SECRET.
assertJwtSecretsConfigured();

app.listen(env.port, () => {
    console.log(`Server running at ${env.port}`);
    startEscrowExpirationJob();
    startAdvisorReindexJob();
    recoverInterruptedLessonSummaries()
        .then((count) => {
            if (count > 0) console.log(`[LessonSummary] Đã đánh dấu ${count} bài tóm tắt bị gián đoạn là failed để gia sư tạo lại.`);
        })
        .catch((err) => console.error('[LessonSummary] Không thể khôi phục bài tóm tắt bị gián đoạn:', err));
});


