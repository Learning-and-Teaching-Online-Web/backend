"use strict";
var __importDefault = (this && this.__importDefault) || function (mod) {
    return (mod && mod.__esModule) ? mod : { "default": mod };
};
Object.defineProperty(exports, "__esModule", { value: true });
exports.env = void 0;
exports.collectGeminiApiKeys = collectGeminiApiKeys;
const dotenv_1 = __importDefault(require("dotenv"));
// DOTENV_CONFIG_PATH=.env.test (npm run dev:test) ➜ dùng DB test; không đặt ➜ .env (DB thật)
dotenv_1.default.config({ path: process.env.DOTENV_CONFIG_PATH || ".env" });
/** Đọc số không âm từ biến môi trường; giá trị rỗng/không hợp lệ ➜ dùng mặc định (0 vẫn hợp lệ). */
function parseNonNegativeNumber(raw, fallback) {
    if (raw === undefined || raw.trim() === "")
        return fallback;
    const value = Number(raw);
    return Number.isFinite(value) && value >= 0 ? value : fallback;
}
/**
 * Thu thập danh sách Gemini API key từ biến môi trường:
 * - `GEMINI_API_KEY` (key chính, vị trí #1)
 * - `GEMINI_API_KEY_2`, `GEMINI_API_KEY_3`, ... (sắp xếp theo số thứ tự tăng dần)
 * Tự động loại bỏ giá trị rỗng và trùng lặp.
 */
function collectGeminiApiKeys(source = process.env) {
    const numberedEntries = Object.entries(source)
        .map(([name, value]) => {
        const match = /^GEMINI_API_KEY_(\d+)$/.exec(name);
        if (!match)
            return null;
        return { index: Number(match[1]), value: (value || "").trim() };
    })
        .filter((entry) => Boolean(entry && entry.value))
        .sort((a, b) => a.index - b.index)
        .map((entry) => entry.value);
    const ordered = [(source.GEMINI_API_KEY || "").trim(), ...numberedEntries].filter(Boolean);
    return Array.from(new Set(ordered));
}
const initialGeminiApiKeys = collectGeminiApiKeys();
exports.env = {
    port: Number(process.env.PORT) || 5000,
    supabaseUrl: process.env.SUPABASE_URL,
    supabaseServiceKey: process.env.SUPABASE_SERVICE_ROLE_KEY,
    supabaseAnonKey: process.env.SUPABASE_ANON_KEY,
    smtpHost: process.env.SMTP_HOST || 'smtp.gmail.com',
    smtpPort: Number(process.env.SMTP_PORT) || 587,
    smtpUser: process.env.SMTP_USER || '',
    smtpPass: process.env.SMTP_PASS || '',
    smtpFrom: process.env.SMTP_FROM || process.env.SMTP_USER || 'no-reply@giasuonline.com',
    frontendUrl: process.env.FRONTEND_URL || 'http://localhost:5173',
    googleClientId: process.env.GOOGLE_CLIENT_ID || '',
    googleClientSecret: process.env.GOOGLE_CLIENT_SECRET || '',
    googleCallbackUrl: process.env.GOOGLE_CALLBACK_URL || 'http://localhost:5000/api/auth/google/callback',
    escrowPaymentDeadlineHours: Number(process.env.ESCROW_PAYMENT_DEADLINE_HOURS) || 48,
    escrowPaymentDeadlineMinutes: process.env.ESCROW_PAYMENT_DEADLINE_MINUTES
        ? Number(process.env.ESCROW_PAYMENT_DEADLINE_MINUTES)
        : (Number(process.env.ESCROW_PAYMENT_DEADLINE_HOURS) || 48) * 60,
    escrowExpirationCheckIntervalMinutes: Number(process.env.ESCROW_EXPIRATION_CHECK_INTERVAL_MINUTES) || 15,
    geminiApiKey: initialGeminiApiKeys[0] || '',
    geminiApiKeys: initialGeminiApiKeys,
    geminiModel: process.env.GEMINI_MODEL || 'gemini-2.5-flash',
    geminiEmbeddingModel: process.env.GEMINI_EMBEDDING_MODEL || 'gemini-embedding-001',
    quizAiProvider: (process.env.QUIZ_AI_PROVIDER || '').trim().toLowerCase() ||
        (process.env.NVIDIA_API_KEY?.trim() ? 'nvidia' : 'gemini'),
    advisorAiProvider: (process.env.ADVISOR_AI_PROVIDER || '').trim().toLowerCase() ||
        (process.env.NVIDIA_API_KEY?.trim() ? 'nvidia' : 'gemini'),
    nvidiaApiKey: process.env.NVIDIA_API_KEY || '',
    nvidiaBaseUrl: (process.env.NVIDIA_BASE_URL || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, ''),
    nvidiaQuizModel: process.env.NVIDIA_QUIZ_MODEL || 'nvidia/nemotron-3.5-lightning-30b-a3b',
    nvidiaAdvisorModel: process.env.NVIDIA_ADVISOR_MODEL ||
        process.env.NVIDIA_QUIZ_MODEL ||
        'nvidia/nemotron-3.5-lightning-30b-a3b',
    nvidiaTimeoutMs: parseNonNegativeNumber(process.env.NVIDIA_TIMEOUT_MS, 45000),
    nvidiaAdvisorTimeoutMs: parseNonNegativeNumber(process.env.NVIDIA_ADVISOR_TIMEOUT_MS, 15000),
    /** Số chiều vector của chỉ mục tư vấn (phải khớp cột vector(1536) trong catalog_embeddings). */
    advisorEmbedDim: Number(process.env.ADVISOR_EMBED_DIM) || 1536,
    /** Chu kỳ (phút) job đối soát chỉ mục tư vấn; mặc định 1440 phút (24 giờ); 0 = tắt job. */
    advisorReindexIntervalMinutes: parseNonNegativeNumber(process.env.ADVISOR_REINDEX_INTERVAL_MINUTES, 1440),
    // ZaloPay v2 Payment Gateway (Sandbox / Production)
    zalopayAppId: Number(process.env.ZALOPAY_APP_ID) || 2554,
    zalopayKey1: (process.env.ZALOPAY_KEY1 || '').trim(),
    zalopayKey2: (process.env.ZALOPAY_KEY2 || '').trim(),
    zalopayEndpoint: (process.env.ZALOPAY_ENDPOINT || 'https://sb-openapi.zalopay.vn/v2').replace(/\/+$/, ''),
    zalopayCallbackUrl: (process.env.ZALOPAY_CALLBACK_URL || '').trim(),
    zalopayRedirectUrl: (process.env.ZALOPAY_REDIRECT_URL || '').trim() ||
        `${(process.env.FRONTEND_URL || 'http://localhost:5173').replace(/\/+$/, '')}/payment/zalopay-return`,
    // Nạp tiền ảo chỉ bật khi đặt rõ ENABLE_MOCK_DEPOSIT=true (mặc định tắt để không lọt lên môi trường thật)
    enableMockDeposit: (process.env.ENABLE_MOCK_DEPOSIT || 'false').trim().toLowerCase() === 'true',
};
