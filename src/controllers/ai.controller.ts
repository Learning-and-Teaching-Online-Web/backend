import { Request, Response } from 'express';
import { env } from '../config/env';
import { AuthenticatedRequest } from '../middlewares/auth.middleware';
import { advisorConversationRepository } from '../repositories/advisorConversation.repository';
import { handleChat, type AdvisorChatUser, type AdvisorHandleInput, type AdvisorHandleResult } from '../services/advisor.service';
import type { AdvisorHistoryMessage, AdvisorSlots } from '../types/advisor.types';

/** Controller API Chatbox AI tư vấn [BE-ADV-08]. */

export const ADVISOR_MESSAGE_MAX_LENGTH = 500;
export const ADVISOR_HISTORY_MAX = 8;
export const ADVISOR_LAST_CARD_IDS_MAX = 5;

const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[1-8][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

export type ValidationResult =
  | { ok: true; value: AdvisorHandleInput }
  | { ok: false; error: string };

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

/**
 * Kiểm tra dữ liệu gửi lên. Sai ➜ trả lỗi (HTTP 400) TRƯỚC khi gọi Gemini/embedding.
 * `slots` chỉ cần là object: handleChat sẽ chuẩn hóa tiếp bằng normalizeIntent.
 */
export function validateAdvisorChatBody(body: unknown): ValidationResult {
  if (!isRecord(body)) return { ok: false, error: 'Dữ liệu gửi lên không hợp lệ.' };

  const { message, history, slots, lastCardIds, sessionId } = body;

  if (typeof message !== 'string' || message.trim().length === 0) {
    return { ok: false, error: 'Vui lòng nhập nội dung câu hỏi.' };
  }
  if (message.trim().length > ADVISOR_MESSAGE_MAX_LENGTH) {
    return { ok: false, error: `Câu hỏi tối đa ${ADVISOR_MESSAGE_MAX_LENGTH} ký tự.` };
  }

  let cleanHistory: AdvisorHistoryMessage[] | undefined;
  if (history !== undefined) {
    if (!Array.isArray(history) || history.length > ADVISOR_HISTORY_MAX) {
      return { ok: false, error: `Lịch sử hội thoại tối đa ${ADVISOR_HISTORY_MAX} tin nhắn.` };
    }
    cleanHistory = [];
    for (const item of history) {
      if (
        !isRecord(item) ||
        (item.role !== 'user' && item.role !== 'assistant') ||
        typeof item.content !== 'string'
      ) {
        return { ok: false, error: 'Lịch sử hội thoại có tin nhắn không hợp lệ.' };
      }
      cleanHistory.push({ role: item.role, content: item.content });
    }
  }

  if (slots !== undefined && !isRecord(slots)) {
    return { ok: false, error: 'Thông tin tư vấn (slots) không hợp lệ.' };
  }

  let cleanCardIds: string[] | undefined;
  if (lastCardIds !== undefined) {
    if (
      !Array.isArray(lastCardIds) ||
      lastCardIds.length > ADVISOR_LAST_CARD_IDS_MAX ||
      !lastCardIds.every((id) => typeof id === 'string' && UUID_PATTERN.test(id))
    ) {
      return { ok: false, error: 'Danh sách thẻ khóa học trước đó không hợp lệ.' };
    }
    cleanCardIds = lastCardIds as string[];
  }

  if (sessionId !== undefined && (typeof sessionId !== 'string' || !UUID_PATTERN.test(sessionId))) {
    return { ok: false, error: 'Mã phiên chat không hợp lệ.' };
  }

  return {
    ok: true,
    value: {
      message: message.trim(),
      history: cleanHistory,
      slots: slots as Partial<AdvisorSlots> | undefined,
      lastCardIds: cleanCardIds,
      sessionId: sessionId as string | undefined
    }
  };
}

function getChatUser(req: AuthenticatedRequest): AdvisorChatUser | null {
  const userId: unknown = req.user?.user_id || req.user?.id;
  const role: unknown = req.user?.role || req.user?.user_metadata?.role;
  if (typeof userId !== 'string' || !userId) return null;
  if (role !== 'student' && role !== 'tutor' && role !== 'admin') return null;
  return { user_id: userId, role };
}

/** Phần trả về cho client: bỏ `meta` nội bộ. */
function toPublicResponse(result: AdvisorHandleResult): Omit<AdvisorHandleResult, 'meta'> {
  const { meta: _meta, ...rest } = result;
  return rest;
}

async function persistTurn(user: AdvisorChatUser, message: string, result: AdvisorHandleResult): Promise<void> {
  try {
    await advisorConversationRepository.saveTurn({
      userId: user.user_id,
      sessionId: result.sessionId,
      userMessage: message,
      assistantMessage: result.reply,
      modelUsed: result.fallback_used ? null : env.geminiModel,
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
  } catch (error) {
    // Lưu lịch sử lỗi không được làm hỏng câu trả lời của người dùng.
    console.error('[advisor] Không lưu được hội thoại:', error instanceof Error ? error.message : error);
  }
}

export const aiController = {
  /** POST /api/ai/advisor/chat — khách vẫn chat được; chỉ người đăng nhập mới được lưu hội thoại. */
  async advisorChat(req: AuthenticatedRequest, res: Response): Promise<void> {
    const parsed = validateAdvisorChatBody(req.body);
    if (!parsed.ok) {
      res.status(400).json({ success: false, error: parsed.error });
      return;
    }

    const user = getChatUser(req);
    const result = await handleChat({ ...parsed.value, user });

    if (user) await persistTurn(user, parsed.value.message, result);

    res.status(200).json({ success: true, data: toPublicResponse(result) });
  },

  /** GET /api/ai/advisor/history?sessionId= — chỉ trả hội thoại của chính người dùng. */
  async advisorHistory(req: Request, res: Response): Promise<void> {
    const authReq = req as AuthenticatedRequest;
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
      const rows = await advisorConversationRepository.listBySession(user.user_id, sessionId);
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
    } catch (error) {
      console.error('[advisor] Không đọc được lịch sử:', error instanceof Error ? error.message : error);
      res.status(500).json({ success: false, error: 'Không thể tải lịch sử trò chuyện.' });
    }
  }
};
