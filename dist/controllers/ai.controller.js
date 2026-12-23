"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.aiController = exports.ADVISOR_LAST_CARD_IDS_MAX = exports.ADVISOR_HISTORY_MAX = exports.ADVISOR_MESSAGE_MAX_LENGTH = void 0;
exports.validateAdvisorChatBody = validateAdvisorChatBody;
const env_1 = require("../config/env");
const advisorConversation_repository_1 = require("../repositories/advisorConversation.repository");
const advisor_service_1 = require("../services/advisor.service");
/** Controller API Chatbox AI tư vấn [BE-ADV-08]. */
exports.ADVISOR_MESSAGE_MAX_LENGTH = 500;
exports.ADVISOR_HISTORY_MAX = 8;
exports.ADVISOR_LAST_CARD_IDS_MAX = 5;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
function isRecord(value) {
    return typeof value === 'object' && value !== null && !Array.isArray(value);
}
/**
 * Kiểm tra dữ liệu gửi lên. Sai ➜ trả lỗi (HTTP 400) TRƯỚC khi gọi Gemini/embedding.
 * `slots` chỉ cần là object: handleChat sẽ chuẩn hóa tiếp bằng normalizeIntent.
 */
function validateAdvisorChatBody(body) {
    if (!isRecord(body))
        return { ok: false, error: 'Dữ liệu gửi lên không hợp lệ.' };
    const { message, history, slots, lastCardIds, sessionId } = body;
    if (typeof message !== 'string' || message.trim().length === 0) {
        return { ok: false, error: 'Vui lòng nhập nội dung câu hỏi.' };
    }
    if (message.trim().length > exports.ADVISOR_MESSAGE_MAX_LENGTH) {
        return { ok: false, error: `Câu hỏi tối đa ${exports.ADVISOR_MESSAGE_MAX_LENGTH} ký tự.` };
    }
    let cleanHistory;
    if (history !== undefined) {
        if (!Array.isArray(history) || history.length > exports.ADVISOR_HISTORY_MAX) {
            return { ok: false, error: `Lịch sử hội thoại tối đa ${exports.ADVISOR_HISTORY_MAX} tin nhắn.` };
        }
        cleanHistory = [];
        for (const item of history) {
            if (!isRecord(item) ||
                (item.role !== 'user' && item.role !== 'assistant') ||
                typeof item.content !== 'string') {
                return { ok: false, error: 'Lịch sử hội thoại có tin nhắn không hợp lệ.' };
            }
            cleanHistory.push({ role: item.role, content: item.content });
        }
    }
    if (slots !== undefined && !isRecord(slots)) {
        return { ok: false, error: 'Thông tin tư vấn (slots) không hợp lệ.' };
    }
    let cleanCardIds;
    if (lastCardIds !== undefined) {
        if (!Array.isArray(lastCardIds) ||
            lastCardIds.length > exports.ADVISOR_LAST_CARD_IDS_MAX ||
            !lastCardIds.every((id) => typeof id === 'string' && UUID_PATTERN.test(id))) {
            return { ok: false, error: 'Danh sách thẻ khóa học trước đó không hợp lệ.' };
        }
        cleanCardIds = lastCardIds;
    }
    if (sessionId !== undefined && (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId))) {
        return { ok: false, error: 'Mã phiên chat không hợp lệ.' };
    }
    return {
        ok: true,
        value: {
            message: message.trim(),
            history: cleanHistory,
            slots: slots,
            lastCardIds: cleanCardIds,
            sessionId: sessionId
        }
    };
}
function getChatUser(req) {
    const userId = req.user?.user_id || req.user?.id;
    const role = req.user?.role || req.user?.user_metadata?.role;
    if (typeof userId !== 'string' || !userId)
        return null;
    if (role !== 'student' && role !== 'tutor' && role !== 'admin')
        return null;
    return { user_id: userId, role };
}
/** Phần trả về cho client: bỏ `meta` nội bộ. */
function toPublicResponse(result) {
    const { meta: _meta, ...rest } = result;
    return rest;
}
async function persistTurn(user, message, result) {
    try {
        await advisorConversation_repository_1.advisorConversationRepository.saveTurn({
            userId: user.user_id,
            sessionId: result.sessionId,
            userMessage: message,
            assistantMessage: result.reply,
            modelUsed: result.fallback_used ? null : env_1.env.geminiModel,
            metadata: {
                intent: result.meta.intent,
                mode: result.meta.mode,
                confidence: result.confidence,
                retrieval_confidence: result.meta.retrieval_confidence,
                card_ids: result.meta.card_ids,
                fallback_used: result.fallback_used ?? false,
                degraded: result.degraded ?? null,
                guard_violations: result.meta.guard_violations,
                cache_hit: result.meta.cache_hit
            }
        });
    }
    catch (error) {
        // Lưu lịch sử lỗi không được làm hỏng câu trả lời của người dùng.
        console.error('[advisor] Không lưu được hội thoại:', error instanceof Error ? error.message : error);
    }
}
exports.aiController = {
    /** POST /api/ai/advisor/chat — khách vẫn chat được; chỉ người đăng nhập mới được lưu hội thoại. */
    async advisorChat(req, res) {
        const parsed = validateAdvisorChatBody(req.body);
        if (!parsed.ok) {
            res.status(400).json({ success: false, error: parsed.error });
            return;
        }
        const user = getChatUser(req);
        const result = await (0, advisor_service_1.handleChat)({ ...parsed.value, user });
        if (user)
            await persistTurn(user, parsed.value.message, result);
        res.status(200).json({ success: true, data: toPublicResponse(result) });
    },
    /** GET /api/ai/advisor/history?sessionId= — chỉ trả hội thoại của chính người dùng. */
    async advisorHistory(req, res) {
        const authReq = req;
        const user = getChatUser(authReq);
        if (!user) {
            res.status(401).json({ success: false, error: 'Vui lòng đăng nhập để xem lịch sử trò chuyện.' });
            return;
        }
        const sessionId = req.query.sessionId;
        if (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId)) {
            res.status(400).json({ success: false, error: 'Mã phiên chat không hợp lệ.' });
            return;
        }
        try {
            const rows = await advisorConversation_repository_1.advisorConversationRepository.listBySession(user.user_id, sessionId);
            res.status(200).json({
                success: true,
                data: {
                    sessionId,
                    messages: rows.map((row) => ({
                        role: row.role,
                        content: row.message,
                        timestamp: row.timestamp
                    }))
                }
            });
        }
        catch (error) {
            console.error('[advisor] Không đọc được lịch sử:', error instanceof Error ? error.message : error);
            res.status(500).json({ success: false, error: 'Không thể tải lịch sử trò chuyện.' });
        }
    }
};
