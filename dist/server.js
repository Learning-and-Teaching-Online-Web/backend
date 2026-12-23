"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
const app_1 = __importDefault(require("./app"));
const env_1 = require("./config/env");
const escrowExpiration_job_1 = require("./jobs/escrowExpiration.job");
const advisorReindex_job_1 = require("./jobs/advisorReindex.job");
const jwt_util_1 = require("./utils/jwt.util");
const lessonSummary_service_1 = require("./services/lessonSummary.service");
// Dừng khởi động nếu thiếu JWT_ACCESS_SECRET / JWT_REFRESH_SECRET.
(0, jwt_util_1.assertJwtSecretsConfigured)();
app_1.default.listen(env_1.env.port, () => {
    console.log(`Server running at ${env_1.env.port}`);
    (0, escrowExpiration_job_1.startEscrowExpirationJob)();
    (0, advisorReindex_job_1.startAdvisorReindexJob)();
    (0, lessonSummary_service_1.recoverInterruptedLessonSummaries)()
        .then((count) => {
        if (count > 0)
            console.log(`[LessonSummary] Đã đánh dấu ${count} bài tóm tắt bị gián đoạn là failed để gia sư tạo lại.`);
    })
        .catch((err) => console.error('[LessonSummary] Không thể khôi phục bài tóm tắt bị gián đoạn:', err));
});
