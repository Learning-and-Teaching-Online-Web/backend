"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.aiService = exports.EMBEDDING_BATCH_SIZE = exports.LESSON_SUMMARY_SCHEMA = exports.QUIZ_RESPONSE_SCHEMA = exports.GEMINI_ADVISOR_TIMEOUT_MS = exports.GEMINI_REQUEST_TIMEOUT_MS = exports.DEFAULT_GEMINI_FALLBACK_MODELS = void 0;
exports.shouldUseNvidiaForQuiz = shouldUseNvidiaForQuiz;
exports.shouldUseNvidiaForAdvisor = shouldUseNvidiaForAdvisor;
exports.getActiveQuizModelName = getActiveQuizModelName;
exports.getConfiguredGeminiApiKeys = getConfiguredGeminiApiKeys;
exports.hasAnyGeminiApiKey = hasAnyGeminiApiKey;
exports.getOrderedCandidateApiKeys = getOrderedCandidateApiKeys;
exports.markGeminiKeySuccess = markGeminiKeySuccess;
exports.markGeminiKeyFailure = markGeminiKeyFailure;
exports.getGeminiClient = getGeminiClient;
exports.resetGeminiClientCache = resetGeminiClientCache;
exports.stripJsonMarkdownFence = stripJsonMarkdownFence;
exports.parseQuizAiResponse = parseQuizAiResponse;
exports.buildCandidateModels = buildCandidateModels;
exports.classifyGeminiError = classifyGeminiError;
exports.isGeminiKeyFailoverError = isGeminiKeyFailoverError;
exports.formatGeminiErrorMessage = formatGeminiErrorMessage;
exports.embedTexts = embedTexts;
const genai_1 = require("@google/genai");
const env_1 = require("../config/env");
const vector_util_1 = require("../utils/vector.util");
const nvidiaAi_service_1 = require("./nvidiaAi.service");
/** Danh sách model dự phòng theo thứ tự ưu tiên nếu model chính bị 503 / 404 / trả rỗng. */
exports.DEFAULT_GEMINI_FALLBACK_MODELS = [
    'gemini-3.8-flash',
    'gemini-3.5-flash-lite',
    'gemini-3.1-flash-lite'
];
const DEFAULT_RETRY_DELAY_MS = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST) ? 0 : 1500;
const QUOTA_COOLDOWN_MS = 60_000;
/** Thời gian chờ tối đa cho mỗi lần gọi Gemini generateContent (quiz, tóm tắt media...). */
exports.GEMINI_REQUEST_TIMEOUT_MS = 120_000;
/** Thời gian chờ tối đa cho mỗi lần gọi Gemini của Chatbox tư vấn (người dùng đang chờ trả lời). */
exports.GEMINI_ADVISOR_TIMEOUT_MS = 20_000;
const AUTH_ERROR_COOLDOWN_MS = 30 * 60_000;
const geminiClientCache = new Map();
const geminiKeyCooldownUntil = new Map();
let activeGeminiApiKey = '';
/**
 * Schema chuẩn dùng để ép Gemini trả về JSON đề thi trắc nghiệm có cấu trúc cố định.
 */
exports.QUIZ_RESPONSE_SCHEMA = {
    type: genai_1.Type.OBJECT,
    properties: {
        title: {
            type: genai_1.Type.STRING,
            description: 'Tiêu đề ngắn gọn của bài kiểm tra trắc nghiệm'
        },
        questions: {
            type: genai_1.Type.ARRAY,
            description: 'Danh sách câu hỏi trắc nghiệm',
            items: {
                type: genai_1.Type.OBJECT,
                properties: {
                    question_text: {
                        type: genai_1.Type.STRING,
                        description: 'Nội dung câu hỏi rõ ràng bằng tiếng Việt'
                    },
                    explanation: {
                        type: genai_1.Type.STRING,
                        description: 'Giải thích ngắn gọn vì sao đáp án đúng là chính xác dựa trên bài giảng'
                    },
                    source_lesson_id: {
                        type: genai_1.Type.STRING,
                        nullable: true,
                        description: 'UUID lesson_id của bài giảng video chứa kiến thức của câu hỏi này (lấy chính xác từ danh sách bài giảng được cung cấp)'
                    },
                    source_timestamp_seconds: {
                        type: genai_1.Type.INTEGER,
                        nullable: true,
                        description: 'Mốc thời gian tính bằng giây (số nguyên >= 0) trong video bài giảng nơi kiến thức này được giảng'
                    },
                    options: {
                        type: genai_1.Type.ARRAY,
                        description: 'Danh sách đúng 4 phương án trả lời (chỉ có 1 phương án is_correct = true)',
                        items: {
                            type: genai_1.Type.OBJECT,
                            properties: {
                                content: {
                                    type: genai_1.Type.STRING,
                                    description: 'Nội dung phương án trả lời'
                                },
                                is_correct: {
                                    type: genai_1.Type.BOOLEAN,
                                    description: 'true nếu là đáp án đúng, false nếu là đáp án sai'
                                }
                            },
                            required: ['content', 'is_correct']
                        }
                    }
                },
                required: ['question_text', 'explanation', 'options']
            }
        }
    },
    required: ['title', 'questions']
};
/**
 * Schema chuẩn dùng để ép Gemini trả về JSON tóm tắt bài học và transcript từ video/audio [BE-SUM-01].
 */
exports.LESSON_SUMMARY_SCHEMA = {
    type: genai_1.Type.OBJECT,
    properties: {
        overview: {
            type: genai_1.Type.STRING,
            description: 'Đoạn tóm tắt tổng quan nội dung trọng tâm của buổi học bằng tiếng Việt (3-5 câu rõ ràng)'
        },
        key_points: {
            type: genai_1.Type.ARRAY,
            description: 'Danh sách các ý chính, công thức, khái niệm hoặc kỹ năng quan trọng trong bài giảng',
            items: {
                type: genai_1.Type.STRING
            }
        },
        keywords: {
            type: genai_1.Type.ARRAY,
            description: 'Từ khóa chuyên môn trọng tâm xuất hiện trong bài học (3-10 từ khóa)',
            items: {
                type: genai_1.Type.STRING
            }
        },
        timestamps: {
            type: genai_1.Type.ARRAY,
            description: 'Các mốc thời gian nội dung chính trong video theo thứ tự thời gian',
            items: {
                type: genai_1.Type.OBJECT,
                properties: {
                    time: {
                        type: genai_1.Type.STRING,
                        description: 'Mốc thời gian bắt đầu (VD: "00:00", "05:30", "14:20")'
                    },
                    title: {
                        type: genai_1.Type.STRING,
                        description: 'Tên phần hoặc chủ đề tại mốc thời gian đó'
                    },
                    detail: {
                        type: genai_1.Type.STRING,
                        description: 'Tóm tắt ngắn gọn nội dung được giảng tại mốc thời gian đó'
                    }
                },
                required: ['time', 'title', 'detail']
            }
        },
        transcript: {
            type: genai_1.Type.STRING,
            description: 'Văn bản lời giảng được trích xuất/diễn giải rõ ràng từ video hoặc audio theo mạch nội dung'
        }
    },
    required: ['overview', 'key_points', 'keywords', 'timestamps', 'transcript']
};
/**
 * Khởi tạo lazy Gemini client từ GEMINI_API_KEY trong biến môi trường.
 */
const NVIDIA_QUIZ_SYSTEM_INSTRUCTION = [
    'Bạn là chuyên gia giáo dục và thiết kế đề thi trắc nghiệm chuẩn sư phạm.',
    'CHỈ trả về duy nhất một JSON object hợp lệ (không kèm markdown fence hay chữ thừa ngoài JSON) theo đúng cấu trúc sau:',
    '{',
    '  "title": "Tiêu đề ngắn gọn của bài kiểm tra",',
    '  "questions": [',
    '    {',
    '      "question_text": "Nội dung câu hỏi bằng tiếng Việt",',
    '      "explanation": "Giải thích ngắn gọn vì sao đáp án đúng là chính xác dựa trên bài giảng",',
    '      "source_lesson_id": "UUID lesson_id của bài giảng video chứa kiến thức (hoặc null nếu không có bài giảng)",',
    '      "source_timestamp_seconds": 225,',
    '      "options": [',
    '        { "content": "Phương án A", "is_correct": true },',
    '        { "content": "Phương án B", "is_correct": false },',
    '        { "content": "Phương án C", "is_correct": false },',
    '        { "content": "Phương án D", "is_correct": false }',
    '      ]',
    '    }',
    '  ]',
    '}',
    'Mỗi câu PHẢI có đúng 4 options và CHỈ 1 option có is_correct = true.'
].join('\n');
function shouldUseNvidiaForQuiz() {
    return (env_1.env.quizAiProvider || '').trim().toLowerCase() === 'nvidia' && Boolean((env_1.env.nvidiaApiKey || '').trim());
}
function shouldUseNvidiaForAdvisor() {
    return (env_1.env.advisorAiProvider || '').trim().toLowerCase() === 'nvidia' && Boolean((env_1.env.nvidiaApiKey || '').trim());
}
function getActiveQuizModelName() {
    return shouldUseNvidiaForQuiz() ? env_1.env.nvidiaQuizModel : env_1.env.geminiModel;
}
function getConfiguredGeminiApiKeys() {
    const candidates = [];
    const primary = typeof env_1.env.geminiApiKey === 'string' ? env_1.env.geminiApiKey.trim() : '';
    if (primary) {
        candidates.push(primary);
    }
    const extraKeys = env_1.env.geminiApiKeys;
    if (Array.isArray(extraKeys)) {
        for (const key of extraKeys) {
            const trimmed = typeof key === 'string' ? key.trim() : '';
            if (trimmed) {
                candidates.push(trimmed);
            }
        }
    }
    return Array.from(new Set(candidates));
}
function hasAnyGeminiApiKey() {
    return getConfiguredGeminiApiKeys().length > 0;
}
function maskApiKey(apiKey) {
    if (apiKey.length <= 6)
        return '***';
    return `***${apiKey.slice(-4)}`;
}
function getGeminiClientForKey(apiKey) {
    const existing = geminiClientCache.get(apiKey);
    if (existing) {
        return existing;
    }
    const created = new genai_1.GoogleGenAI({ apiKey });
    geminiClientCache.set(apiKey, created);
    return created;
}
/**
 * Trả về danh sách key khả dụng theo thứ tự ưu tiên Sticky + Cooldown.
 * Nếu mọi key đều đang cooldown, trả về key có thời gian hết cooldown sớm nhất.
 */
function getOrderedCandidateApiKeys(pinnedApiKey) {
    const pinned = typeof pinnedApiKey === 'string' ? pinnedApiKey.trim() : '';
    if (pinned) {
        return [pinned];
    }
    const keys = getConfiguredGeminiApiKeys();
    if (keys.length === 0) {
        throw new Error('GEMINI_API_KEY chưa được cấu hình trong biến môi trường (.env).');
    }
    const activeIdx = activeGeminiApiKey ? keys.indexOf(activeGeminiApiKey) : -1;
    const startIdx = activeIdx >= 0 ? activeIdx : 0;
    const circular = keys.map((_, offset) => keys[(startIdx + offset) % keys.length]);
    const now = Date.now();
    const available = [];
    const cooling = [];
    for (const key of circular) {
        const until = geminiKeyCooldownUntil.get(key) ?? 0;
        if (until <= now) {
            available.push(key);
        }
        else {
            cooling.push({ key, until });
        }
    }
    if (available.length > 0) {
        return available;
    }
    cooling.sort((a, b) => a.until - b.until);
    return cooling.length > 0 ? [cooling[0].key] : [keys[0]];
}
function markGeminiKeySuccess(apiKey) {
    activeGeminiApiKey = apiKey;
    geminiKeyCooldownUntil.delete(apiKey);
}
function markGeminiKeyFailure(apiKey, reason) {
    const cooldownMs = reason === 'auth' ? AUTH_ERROR_COOLDOWN_MS : QUOTA_COOLDOWN_MS;
    const now = Date.now();
    geminiKeyCooldownUntil.set(apiKey, now + cooldownMs);
    const keys = getConfiguredGeminiApiKeys();
    if (keys.length <= 1)
        return;
    const currentIdx = keys.indexOf(apiKey);
    const startIdx = currentIdx >= 0 ? currentIdx : 0;
    let nextKey = '';
    for (let offset = 1; offset < keys.length; offset += 1) {
        const candidate = keys[(startIdx + offset) % keys.length];
        if ((geminiKeyCooldownUntil.get(candidate) ?? 0) <= now) {
            nextKey = candidate;
            break;
        }
    }
    if (!nextKey) {
        nextKey = keys[(startIdx + 1) % keys.length];
    }
    activeGeminiApiKey = nextKey;
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    if (!isTestEnv) {
        const fromIdx = currentIdx >= 0 ? currentIdx + 1 : '?';
        const toIdx = keys.indexOf(nextKey) + 1;
        console.warn(`[aiService] Gemini key #${fromIdx} (${maskApiKey(apiKey)}) gặp lỗi ${reason === 'auth' ? 'xác thực/quyền' : 'hết quota (429)'}, chuyển sang key #${toIdx} (${maskApiKey(nextKey)}).`);
    }
}
function getGeminiClient(pinnedApiKey) {
    const candidateKeys = getOrderedCandidateApiKeys(pinnedApiKey);
    return getGeminiClientForKey(candidateKeys[0]);
}
/**
 * Xóa cache client và trạng thái cooldown key (chủ yếu dùng cho kiểm thử khi thay đổi env).
 */
function resetGeminiClientCache() {
    geminiClientCache.clear();
    geminiKeyCooldownUntil.clear();
    activeGeminiApiKey = '';
}
function buildConfig(options, extra) {
    const config = {
        ...extra
    };
    if (options?.systemInstruction) {
        config.systemInstruction = options.systemInstruction;
    }
    if (typeof options?.temperature === 'number') {
        config.temperature = options.temperature;
    }
    return config;
}
/**
 * Loại bỏ markdown code fence (` ```json ... ``` `) bao quanh chuỗi JSON từ AI.
 */
function stripJsonMarkdownFence(rawText) {
    return rawText
        .trim()
        .replace(/^```(?:json)?\s*/i, '')
        .replace(/\s*```\s*$/i, '')
        .trim();
}
/**
 * Làm sạch chuỗi markdown (ví dụ ```json ... ```) và parse JSON đề thi từ AI một cách an toàn.
 * Ném lỗi có kiểm soát nếu dữ liệu đầu vào rỗng, JSON bị cắt cụt, hoặc thiếu cấu trúc `questions`.
 */
function parseQuizAiResponse(rawText) {
    if (typeof rawText !== 'string' || rawText.trim().length === 0) {
        throw new Error('[parseQuizAiResponse] Dữ liệu đầu vào từ AI rỗng hoặc không hợp lệ');
    }
    // Bước 1: Làm sạch markdown code block wrapper (```json ... ``` hoặc ``` ... ```)
    const cleaned = stripJsonMarkdownFence(rawText);
    // Bước 2: Parse JSON có kiểm soát lỗi
    let parsed;
    try {
        parsed = JSON.parse(cleaned);
    }
    catch (err) {
        const message = err instanceof Error ? err.message : String(err);
        throw new Error(`[parseQuizAiResponse] JSON không hợp lệ từ AI response: ${message}`);
    }
    // Bước 3: Kiểm tra cấu trúc dữ liệu tối thiểu
    if (typeof parsed !== 'object' || parsed === null) {
        throw new Error('[parseQuizAiResponse] Dữ liệu sau khi parse không phải là một JSON object');
    }
    const candidate = parsed;
    if (!Array.isArray(candidate.questions)) {
        throw new Error('[parseQuizAiResponse] Dữ liệu thiếu trường "questions" hoặc sai cấu trúc');
    }
    const normalizedQuestions = candidate.questions.map((q) => {
        const rawLessonId = typeof q?.source_lesson_id === 'string' ? q.source_lesson_id.trim() : '';
        const rawTs = q?.source_timestamp_seconds;
        const parsedTs = typeof rawTs === 'number' && Number.isFinite(rawTs)
            ? Math.max(0, Math.floor(rawTs))
            : typeof rawTs === 'string' && rawTs.trim() !== '' && Number.isFinite(Number(rawTs))
                ? Math.max(0, Math.floor(Number(rawTs)))
                : null;
        return {
            ...q,
            ...(rawLessonId ? { source_lesson_id: rawLessonId } : { source_lesson_id: null }),
            source_timestamp_seconds: parsedTs
        };
    });
    return {
        ...parsed,
        questions: normalizedQuestions
    };
}
/**
 * Xây dựng danh sách model duy nhất (model chính trước, fallback sau).
 */
function buildCandidateModels(primaryModel, customFallbacks) {
    const candidates = [
        primaryModel || env_1.env.geminiModel,
        ...(customFallbacks ?? exports.DEFAULT_GEMINI_FALLBACK_MODELS)
    ];
    const seen = new Set();
    const unique = [];
    for (const model of candidates) {
        const trimmed = typeof model === 'string' ? model.trim() : '';
        if (!trimmed || seen.has(trimmed))
            continue;
        seen.add(trimmed);
        unique.push(trimmed);
    }
    return unique;
}
function parseGeminiApiError(rawMessage) {
    const start = rawMessage.indexOf('{');
    const end = rawMessage.lastIndexOf('}');
    if (start === -1 || end <= start)
        return null;
    try {
        const parsed = JSON.parse(rawMessage.slice(start, end + 1));
        return parsed?.error && typeof parsed.error === 'object' ? parsed.error : null;
    }
    catch {
        return null;
    }
}
function classifyGeminiError(error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const parsed = parseGeminiApiError(rawMessage);
    const code = parsed?.code;
    const status = (parsed?.status || '').toUpperCase();
    const upper = rawMessage.toUpperCase();
    if (code === 404 || status === 'NOT_FOUND' || upper.includes('NOT_FOUND')) {
        return 'not_found';
    }
    // Key sai trả về 400 INVALID_ARGUMENT kèm reason API_KEY_INVALID ➜ là lỗi của key, chuyển sang key dự phòng.
    if (upper.includes('API_KEY_INVALID')) {
        return 'auth_failover';
    }
    if (code === 400 || status === 'INVALID_ARGUMENT') {
        return 'fatal';
    }
    if (code === 401 ||
        code === 403 ||
        status === 'PERMISSION_DENIED' ||
        status === 'UNAUTHENTICATED' ||
        upper.includes('PERMISSION_DENIED') ||
        upper.includes('UNAUTHENTICATED') ||
        upper.includes('API_KEY_INVALID')) {
        return 'auth_failover';
    }
    if (code === 429 ||
        status === 'RESOURCE_EXHAUSTED' ||
        upper.includes('429') ||
        upper.includes('RESOURCE_EXHAUSTED') ||
        upper.includes('QUOTA')) {
        return 'quota_failover';
    }
    if (code === 503 ||
        code === 500 ||
        status === 'UNAVAILABLE' ||
        upper.includes('503') ||
        upper.includes('HIGH DEMAND') ||
        upper.includes('KHÔNG TRẢ VỀ')) {
        return 'transient';
    }
    return 'transient';
}
function isGeminiKeyFailoverError(error) {
    const kind = classifyGeminiError(error);
    return kind === 'quota_failover' || kind === 'auth_failover';
}
/**
 * Chuyển đổi lỗi thô (JSON) từ Gemini SDK sang thông báo tiếng Việt rõ ràng cho UI.
 */
function formatGeminiErrorMessage(error) {
    const rawMessage = error instanceof Error ? error.message : String(error);
    const parsed = parseGeminiApiError(rawMessage);
    const code = parsed?.code;
    const status = (parsed?.status || '').toUpperCase();
    const innerMessage = parsed?.message?.trim() || rawMessage;
    const upper = rawMessage.toUpperCase();
    if (code === 503 || status === 'UNAVAILABLE' || upper.includes('HIGH DEMAND')) {
        return 'Hệ thống AI Google đang quá tải tạm thời (503 UNAVAILABLE). Vui lòng bấm Tạo lại tóm tắt sau ít phút.';
    }
    if (code === 429 || status === 'RESOURCE_EXHAUSTED' || upper.includes('429')) {
        return `Hệ thống AI đang vượt giới hạn lượt gọi/phút (${innerMessage}). Vui lòng đợi 1 phút rồi thử lại.`;
    }
    if (code === 404 || status === 'NOT_FOUND') {
        return `Model AI không khả dụng với API key hiện tại (404 NOT_FOUND): ${innerMessage}`;
    }
    return innerMessage || 'Gọi Gemini AI thất bại.';
}
function buildEmptyResponseDiagnostic(response, expectJson) {
    const base = expectJson
        ? 'Gemini không trả về dữ liệu JSON.'
        : 'Gemini không trả về nội dung phản hồi.';
    const details = [];
    const finishReason = response.candidates?.[0]?.finishReason;
    if (finishReason && finishReason !== 'STOP') {
        details.push(`finishReason: ${String(finishReason)}`);
    }
    const blockReason = response.promptFeedback?.blockReason;
    if (blockReason) {
        details.push(`blockReason: ${String(blockReason)}`);
    }
    return details.length > 0 ? `${base} (${details.join(', ')})` : base;
}
/**
 * Gọi generateContent có giới hạn thời gian: quá `timeoutMs` thì hủy request (abortSignal) và ném lỗi timeout
 * để đi tiếp theo luồng xử lý lỗi sẵn có (lỗi tạm thời ➜ thử lại / chuyển model).
 */
async function generateContentWithTimeout(client, request, timeoutMs) {
    const controller = new AbortController();
    let timer;
    const timeout = new Promise((_, reject) => {
        timer = setTimeout(() => {
            reject(new Error(`Gemini không phản hồi sau ${Math.round(timeoutMs / 1000)} giây (timeout).`));
            controller.abort();
        }, timeoutMs);
    });
    try {
        return await Promise.race([
            client.models.generateContent({
                ...request,
                config: { ...request.config, abortSignal: controller.signal }
            }),
            timeout
        ]);
    }
    finally {
        clearTimeout(timer);
    }
}
async function executeGenerateContentWithFallback(params) {
    const pinnedApiKey = params.options?.pinnedApiKey?.trim();
    const candidateModels = buildCandidateModels(params.options?.model, params.options?.fallbackModels);
    const maxRounds = Math.max(1, params.options?.maxRetriesPerModel ?? 2);
    const retryDelayMs = params.options?.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    const sleep = params.options?.sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const timeoutMs = params.options?.providerScope === 'advisor' ? exports.GEMINI_ADVISOR_TIMEOUT_MS : exports.GEMINI_REQUEST_TIMEOUT_MS;
    let modelsToTry = [...candidateModels];
    let lastError = null;
    for (let round = 0; round < maxRounds; round += 1) {
        if (round > 0 && retryDelayMs > 0) {
            await sleep(retryDelayMs * round);
        }
        const nextRoundModels = [];
        for (const model of modelsToTry) {
            const candidateKeys = getOrderedCandidateApiKeys(pinnedApiKey);
            let shouldRetryModelLater = false;
            for (const apiKey of candidateKeys) {
                const client = getGeminiClientForKey(apiKey);
                try {
                    const response = await generateContentWithTimeout(client, { model, contents: params.contents, config: params.config }, timeoutMs);
                    const rawText = response.text?.trim() || '';
                    if (rawText) {
                        markGeminiKeySuccess(apiKey);
                        return { rawText, modelUsed: model };
                    }
                    const diagnostic = buildEmptyResponseDiagnostic(response, params.expectJson);
                    lastError = new Error(diagnostic);
                    shouldRetryModelLater = true;
                    break;
                }
                catch (error) {
                    lastError = error;
                    const kind = classifyGeminiError(error);
                    if (kind === 'fatal') {
                        throw new Error(formatGeminiErrorMessage(error));
                    }
                    if (kind === 'quota_failover' || kind === 'auth_failover') {
                        markGeminiKeyFailure(apiKey, kind === 'auth_failover' ? 'auth' : 'quota');
                        if (pinnedApiKey) {
                            throw error;
                        }
                        continue;
                    }
                    if (kind === 'transient') {
                        shouldRetryModelLater = true;
                        break;
                    }
                    // not_found: không retry model này nữa, chuyển sang model khác
                    break;
                }
            }
            if (shouldRetryModelLater) {
                nextRoundModels.push(model);
            }
        }
        if (nextRoundModels.length === 0) {
            break;
        }
        modelsToTry = nextRoundModels;
    }
    throw new Error(formatGeminiErrorMessage(lastError));
}
/** Số chuỗi tối đa mỗi lần gọi embedContent. */
exports.EMBEDDING_BATCH_SIZE = 50;
const DEFAULT_EMBED_MAX_ATTEMPTS = 3;
/**
 * Tạo embedding cho nhiều chuỗi theo lô (≤ 50 chuỗi/lô), tự retry khi lỗi tạm thời (503/429...).
 * - Kết quả giữ đúng thứ tự đầu vào.
 * - Kiểm tra số vector và độ dài từng vector đúng `dimension`; sai ➜ ném lỗi, không trả dữ liệu rác.
 * - Mặc định chuẩn hóa L2 từng vector.
 */
async function embedTexts(texts, options = {}) {
    const model = options.model?.trim() || env_1.env.geminiEmbeddingModel;
    const dimension = options.dimension ?? env_1.env.advisorEmbedDim;
    const taskType = options.taskType ?? 'RETRIEVAL_DOCUMENT';
    const batchSize = Math.max(1, Math.min(options.batchSize ?? exports.EMBEDDING_BATCH_SIZE, exports.EMBEDDING_BATCH_SIZE));
    const maxAttempts = Math.max(1, options.maxAttempts ?? DEFAULT_EMBED_MAX_ATTEMPTS);
    const retryDelayMs = options.retryDelayMs ?? DEFAULT_RETRY_DELAY_MS;
    const sleep = options.sleepImpl ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
    const shouldNormalize = options.normalize ?? true;
    if (!Number.isInteger(dimension) || dimension <= 0) {
        throw new Error(`Số chiều embedding không hợp lệ: ${String(dimension)}.`);
    }
    texts.forEach((text, index) => {
        if (typeof text !== 'string' || !text.trim()) {
            throw new Error(`Văn bản cần embed tại vị trí ${index} rỗng hoặc không hợp lệ.`);
        }
    });
    if (texts.length === 0) {
        return { vectors: [], model };
    }
    // Đảm bảo ném lỗi sớm nếu chưa có bất kỳ Gemini API key nào
    getOrderedCandidateApiKeys();
    const vectors = [];
    for (let start = 0; start < texts.length; start += batchSize) {
        const batch = texts.slice(start, start + batchSize);
        let response = null;
        let lastError = null;
        for (let attempt = 1; attempt <= maxAttempts && !response; attempt += 1) {
            if (attempt > 1 && retryDelayMs > 0) {
                await sleep(retryDelayMs * (attempt - 1));
            }
            const candidateKeys = getOrderedCandidateApiKeys();
            for (const apiKey of candidateKeys) {
                const client = getGeminiClientForKey(apiKey);
                try {
                    response = await client.models.embedContent({
                        model,
                        contents: [...batch],
                        config: { taskType, outputDimensionality: dimension }
                    });
                    markGeminiKeySuccess(apiKey);
                    break;
                }
                catch (error) {
                    lastError = error;
                    const kind = classifyGeminiError(error);
                    if (kind === 'quota_failover' || kind === 'auth_failover') {
                        markGeminiKeyFailure(apiKey, kind === 'auth_failover' ? 'auth' : 'quota');
                        continue;
                    }
                    if (kind !== 'transient') {
                        throw new Error(formatGeminiErrorMessage(error));
                    }
                    break;
                }
            }
        }
        if (!response) {
            throw new Error(formatGeminiErrorMessage(lastError));
        }
        const embeddings = response.embeddings ?? [];
        if (embeddings.length !== batch.length) {
            throw new Error(`Embedding API trả ${embeddings.length} vector nhưng gửi ${batch.length} chuỗi (lô bắt đầu từ vị trí ${start}).`);
        }
        embeddings.forEach((item, offset) => {
            const values = item.values;
            if (!Array.isArray(values) || values.length !== dimension) {
                throw new Error(`Vector tại vị trí ${start + offset} có ${Array.isArray(values) ? values.length : 0} chiều, mong đợi ${dimension}.`);
            }
            vectors.push(shouldNormalize ? (0, vector_util_1.normalizeL2)(values) : [...values]);
        });
    }
    return { vectors, model };
}
async function executeWithAdvisorNvidiaFallback(params) {
    const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
    const startedAt = Date.now();
    try {
        const { rawText, modelUsed } = await (0, nvidiaAi_service_1.generateCompletionWithNvidia)({
            systemInstruction: params.systemInstruction,
            prompt: params.prompt,
            temperature: params.temperature,
            maxTokens: 1024,
            responseFormat: params.responseFormat,
            primaryModel: params.options?.model || env_1.env.nvidiaAdvisorModel || env_1.env.nvidiaQuizModel,
            fallbackModels: params.options?.fallbackModels,
            timeoutMs: env_1.env.nvidiaAdvisorTimeoutMs ?? 15000
        });
        const parsed = params.transformNvidia(rawText, modelUsed);
        if (!isTestEnv) {
            console.info(`[aiService] Advisor thành công | provider=nvidia | format=${params.responseFormat} | model=${modelUsed} | ${Date.now() - startedAt}ms`);
        }
        return parsed;
    }
    catch (nvidiaError) {
        if (!hasAnyGeminiApiKey()) {
            throw nvidiaError;
        }
        console.warn(`[aiService] NVIDIA NIM cho advisor (${params.responseFormat}) thất bại, fallback sang Gemini:`, nvidiaError instanceof Error ? nvidiaError.message : String(nvidiaError));
        return await params.runGeminiFallback();
    }
}
exports.aiService = {
    parseQuizAiResponse,
    embedTexts,
    /**
     * Gọi AI sinh văn bản thuần (mặc định Gemini; phạm vi 'advisor' ưu tiên NVIDIA NIM + fallback Gemini).
     */
    async generateText(prompt, options) {
        if (!prompt || !prompt.trim()) {
            throw new Error('Prompt gửi tới Gemini không được để trống.');
        }
        const runGemini = async () => {
            const { rawText } = await executeGenerateContentWithFallback({
                contents: prompt,
                config: buildConfig(options),
                options,
                expectJson: false
            });
            return rawText;
        };
        if (options?.providerScope === 'advisor' && shouldUseNvidiaForAdvisor()) {
            return await executeWithAdvisorNvidiaFallback({
                prompt,
                systemInstruction: options.systemInstruction || '',
                temperature: typeof options.temperature === 'number' ? options.temperature : 0.3,
                responseFormat: 'text',
                options,
                transformNvidia: (rawText) => rawText,
                runGeminiFallback: runGemini
            });
        }
        return await runGemini();
    },
    /**
     * Gọi AI với Structured Outputs JSON (mặc định Gemini; phạm vi 'advisor' ưu tiên NVIDIA NIM + fallback Gemini).
     */
    async generateJson(contents, responseSchema, options) {
        const isEmptyString = typeof contents === 'string' && !contents.trim();
        const isEmptyArray = Array.isArray(contents) && contents.length === 0;
        if (!contents || isEmptyString || isEmptyArray) {
            throw new Error('Nội dung gửi tới Gemini không được để trống.');
        }
        const runGemini = async () => {
            const { rawText, modelUsed } = await executeGenerateContentWithFallback({
                contents,
                config: buildConfig(options, {
                    responseMimeType: 'application/json',
                    responseSchema
                }),
                options,
                expectJson: true
            });
            const cleaned = stripJsonMarkdownFence(rawText);
            const data = JSON.parse(cleaned);
            return { rawText, data, modelUsed };
        };
        if (options?.providerScope === 'advisor' &&
            shouldUseNvidiaForAdvisor() &&
            typeof contents === 'string') {
            return await executeWithAdvisorNvidiaFallback({
                prompt: contents,
                systemInstruction: options.systemInstruction ||
                    'Luôn trả về đúng một JSON object hợp lệ khớp cấu trúc được yêu cầu.',
                temperature: typeof options.temperature === 'number' ? options.temperature : 0,
                responseFormat: 'json_object',
                options,
                transformNvidia: (rawText, modelUsed) => {
                    const cleaned = stripJsonMarkdownFence(rawText);
                    const data = JSON.parse(cleaned);
                    if (typeof data !== 'object' || data === null) {
                        throw new Error('NVIDIA NIM trả về JSON không phải object hợp lệ.');
                    }
                    return { rawText, data, modelUsed };
                },
                runGeminiFallback: runGemini
            });
        }
        return await runGemini();
    },
    /**
     * Upload file media tạm (tối đa 2GB) lên Gemini Files API (lưu tạm tối đa 48h).
     */
    async uploadMediaFile(filePath, mimeType, displayName, apiKey) {
        const client = getGeminiClient(apiKey);
        return await client.files.upload({
            file: filePath,
            config: {
                mimeType,
                ...(displayName ? { displayName } : {})
            }
        });
    },
    /**
     * Đợi file vừa upload lên Gemini Files API chuyển sang trạng thái ACTIVE.
     */
    async waitForMediaFileActive(fileName, options) {
        const client = getGeminiClient(options?.apiKey);
        const maxAttempts = options?.maxAttempts ?? 30;
        const pollIntervalMs = options?.pollIntervalMs ?? 2000;
        const sleep = options?.sleepImpl ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
        let current = await client.files.get({ name: fileName });
        let attempts = 0;
        while (current.state === genai_1.FileState.PROCESSING && attempts < maxAttempts) {
            await sleep(pollIntervalMs);
            current = await client.files.get({ name: fileName });
            attempts += 1;
        }
        if (current.state === genai_1.FileState.FAILED) {
            const errDetail = current.error?.message || 'Gemini không thể xử lý định dạng tệp này.';
            throw new Error(`Xử lý file trên Gemini Files API thất bại: ${errDetail}`);
        }
        if (current.state !== genai_1.FileState.ACTIVE) {
            throw new Error('Quá thời gian chờ file media kích hoạt trên Gemini Files API.');
        }
        return current;
    },
    /**
     * Xóa file tạm khỏi Gemini Files API sau khi xử lý xong.
     */
    async deleteMediaFile(fileName, apiKey) {
        if (!fileName)
            return;
        const client = getGeminiClient(apiKey);
        await client.files.delete({ name: fileName });
    },
    /**
     * Hàm core sinh chuỗi JSON thô cho đề thi trắc nghiệm (phục vụ BE-D07 / BE-D08).
     */
    async generateQuizRawJson(params) {
        const lessonContexts = Array.isArray(params.lessonContexts)
            ? params.lessonContexts.filter((item) => item && item.summaryContext.trim().length > 0)
            : [];
        const topic = params.topic?.trim() || '';
        if (!topic && lessonContexts.length === 0 && !params.lessonSummaryContext?.trim()) {
            throw new Error('Chủ đề bài kiểm tra (topic) không được để trống.');
        }
        const difficulty = params.difficulty || 'medium';
        const numQuestions = Math.min(Math.max(Number(params.numQuestions) || 5, 1), 30);
        const courseContext = params.courseTitle ? ` thuộc khóa học "${params.courseTitle}"` : '';
        let lessonContextBlock = '';
        if (lessonContexts.length > 0) {
            const formattedLessons = lessonContexts
                .map((item, index) => [
                `### BÀI GIẢNG VIDEO ${index + 1} (Thứ tự: ${item.orderIndex})`,
                `- lesson_id: ${item.lessonId}`,
                `- Tiêu đề video: "${item.title}"`,
                item.summaryContext.trim()
            ].join('\n'))
                .join('\n\n====================\n\n');
            lessonContextBlock = [
                '',
                'NGUỒN DỮ LIỆU BÀI GIẢNG VIDEO (BẮT BUỘC BÁM SÁT 100% NỘI DUNG NÀY):',
                '- Chỉ đặt câu hỏi về những kiến thức, khái niệm, ví dụ hoặc đoạn code thực sự được giảng trong các bài giảng video dưới đây. KHÔNG tự bịa câu hỏi lan man ngoài nội dung bài giảng.',
                lessonContexts.length > 1
                    ? `- Có ${lessonContexts.length} bài giảng video được chọn: hãy phân bổ số câu hỏi tương đối đều qua các bài giảng.`
                    : '',
                '- Với MỖI câu hỏi, BẮT BUỘC điền chính xác:',
                '  + `source_lesson_id`: đúng UUID `lesson_id` của video bài giảng chứa kiến thức đó.',
                '  + `source_timestamp_seconds`: số nguyên `Xs` lấy từ thẻ `[mm:ss | Xs]` ngay đầu đoạn văn trong Transcript nơi giảng chính xác kiến thức đó (VD: thấy `[03:45 | 225s]` giảng về toán tử gán thì điền `225`, KHÔNG được lấy bừa `0` hay mốc đầu chương `1200`, `1800`).',
                '',
                formattedLessons
            ]
                .filter(Boolean)
                .join('\n');
        }
        else if (params.lessonSummaryContext?.trim()) {
            lessonContextBlock = [
                '',
                params.lessonTitle ? `Bài giảng video: "${params.lessonTitle}"` : '',
                'Nội dung tóm tắt bài học làm cơ sở ra câu hỏi (bám sát kiến thức trọng tâm bên dưới):',
                params.lessonSummaryContext.trim()
            ]
                .filter(Boolean)
                .join('\n');
        }
        const topicInstruction = topic
            ? ` về chủ đề/trọng tâm "${topic}"${courseContext}`
            : `${courseContext} bám sát toàn bộ nội dung các bài giảng video được cung cấp`;
        const prompt = [
            `Hãy tạo một đề kiểm tra trắc nghiệm gồm đúng ${numQuestions} câu hỏi bằng tiếng Việt${topicInstruction}.`,
            `Độ khó: ${difficulty}.`,
            'Yêu cầu bắt buộc:',
            '- Mỗi câu hỏi có đúng 4 phương án trả lời (A, B, C, D tương ứng 4 phần tử trong options).',
            '- Mỗi câu chỉ có duy nhất 1 phương án đặt is_correct = true, 3 phương án còn lại là false.',
            '- Kiểm tra thật kỹ đáp án có is_correct = true: phải đúng tuyệt đối về kiến thức, ký hiệu code/toán học (không gõ nhầm ký tự) và khớp 100% với nội dung explanation.',
            '- Có explanation giải thích ngắn gọn, dễ hiểu vì sao đáp án đúng là chính xác dựa trên bài giảng.'
        ].join('\n') + (lessonContextBlock ? `\n${lessonContextBlock}` : '');
        const startedAt = Date.now();
        const isTestEnv = process.env.NODE_ENV === 'test' || Boolean(process.env.VITEST);
        if (shouldUseNvidiaForQuiz()) {
            try {
                const { rawText: nvidiaRawText, modelUsed } = await (0, nvidiaAi_service_1.generateQuizJsonWithNvidia)({
                    systemInstruction: NVIDIA_QUIZ_SYSTEM_INSTRUCTION,
                    prompt,
                    temperature: 0.2
                });
                // Xác thực JSON hợp lệ trước khi trả về; nếu sai cấu trúc sẽ fallback sang Gemini
                const parsed = parseQuizAiResponse(nvidiaRawText);
                if (!isTestEnv) {
                    console.info(`[aiService] Sinh trắc nghiệm thành công | provider=nvidia | model=${modelUsed} | questions=${parsed.questions.length} | ${Date.now() - startedAt}ms`);
                }
                return nvidiaRawText;
            }
            catch (nvidiaError) {
                if (!hasAnyGeminiApiKey()) {
                    throw nvidiaError;
                }
                console.warn('[aiService] NVIDIA NIM sinh trắc nghiệm thất bại, tự động fallback sang Gemini:', nvidiaError instanceof Error ? nvidiaError.message : String(nvidiaError));
            }
        }
        const { rawText, modelUsed } = await executeGenerateContentWithFallback({
            contents: prompt,
            config: buildConfig({
                systemInstruction: 'Bạn là chuyên gia giáo dục và thiết kế đề thi trắc nghiệm chuẩn sư phạm. Luôn trả về JSON đúng schema.',
                temperature: 0.2
            }, {
                responseMimeType: 'application/json',
                responseSchema: exports.QUIZ_RESPONSE_SCHEMA
            }),
            expectJson: true
        });
        if (!isTestEnv) {
            console.info(`[aiService] Sinh trắc nghiệm thành công | provider=gemini | model=${modelUsed} | ${Date.now() - startedAt}ms`);
        }
        return rawText;
    }
};
