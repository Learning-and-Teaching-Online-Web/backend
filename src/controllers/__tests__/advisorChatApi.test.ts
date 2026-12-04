import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Response } from 'express';

vi.mock('../../config/env', () => ({ env: { geminiModel: 'gemini-test' } }));
vi.mock('../../services/advisor.service', () => ({ handleChat: vi.fn() }));
vi.mock('../../repositories/advisorConversation.repository', () => ({
  advisorConversationRepository: { saveTurn: vi.fn(), listBySession: vi.fn() }
}));

import type { AuthenticatedRequest } from '../../middlewares/auth.middleware';
import { advisorConversationRepository } from '../../repositories/advisorConversation.repository';
import { handleChat, type AdvisorHandleResult } from '../../services/advisor.service';
import { aiController, validateAdvisorChatBody } from '../ai.controller';

const SESSION_ID = '22222222-2222-4222-8222-222222222222';
const CARD_ID = '11111111-1111-4111-8111-111111111111';
const USER_ID = '33333333-3333-4333-8333-333333333333';

const mockedChat = vi.mocked(handleChat);
const mockedSave = vi.mocked(advisorConversationRepository.saveTurn);
const mockedList = vi.mocked(advisorConversationRepository.listBySession);

function chatResult(overrides: Partial<AdvisorHandleResult> = {}): AdvisorHandleResult {
  return {
    reply: 'Mình gợi ý khóa Toán lớp 9 cho bạn.',
    cards: [],
    quick_replies: [{ label: 'Rẻ hơn', message: 'Có khóa rẻ hơn không?' }],
    slots: { learning_mode: 'any', subject: 'Toán' },
    confidence: 'HIGH',
    sessionId: SESSION_ID,
    meta: {
      intent: 'search_course',
      mode: 'answer',
      rewritten_queries: ['toán lớp 9'],
      card_ids: [CARD_ID],
      retrieval_confidence: 'HIGH',
      guard_violations: 0,
      cache_hit: false
    },
    ...overrides
  };
}

interface MockRes {
  res: Response;
  status: ReturnType<typeof vi.fn>;
  json: ReturnType<typeof vi.fn>;
}

function mockRes(): MockRes {
  const json = vi.fn();
  const status = vi.fn(() => ({ json }));
  return { res: { status } as unknown as Response, status, json };
}

function mockReq(parts: Partial<AuthenticatedRequest> & { body?: unknown; query?: unknown } = {}): AuthenticatedRequest {
  return { body: {}, query: {}, ...parts } as unknown as AuthenticatedRequest;
}

const student = { user_id: USER_ID, id: USER_ID, role: 'student' };

beforeEach(() => {
  vi.clearAllMocks();
  mockedSave.mockResolvedValue(undefined);
});

describe('validateAdvisorChatBody', () => {
  it('payload hợp lệ ➜ ok, message được trim', () => {
    const result = validateAdvisorChatBody({
      message: '  khóa Toán lớp 9  ',
      history: [{ role: 'user', content: 'chào' }],
      slots: { subject: 'Toán' },
      lastCardIds: [CARD_ID],
      sessionId: SESSION_ID
    });

    expect(result.ok).toBe(true);
    if (result.ok) {
      expect(result.value.message).toBe('khóa Toán lớp 9');
      expect(result.value.lastCardIds).toEqual([CARD_ID]);
    }
  });

  it.each([
    ['thiếu message', {}],
    ['message rỗng', { message: '   ' }],
    ['message không phải chuỗi', { message: 123 }],
    ['message quá 500 ký tự', { message: 'a'.repeat(501) }],
    ['history không phải mảng', { message: 'hi', history: 'x' }],
    ['history quá 8 phần tử', { message: 'hi', history: Array.from({ length: 9 }, () => ({ role: 'user', content: 'a' })) }],
    ['history sai role', { message: 'hi', history: [{ role: 'system', content: 'a' }] }],
    ['history thiếu content', { message: 'hi', history: [{ role: 'user' }] }],
    ['slots là mảng', { message: 'hi', slots: [] }],
    ['lastCardIds không phải UUID', { message: 'hi', lastCardIds: ['abc'] }],
    ['lastCardIds quá 5 phần tử', { message: 'hi', lastCardIds: Array.from({ length: 6 }, () => CARD_ID) }],
    ['sessionId không phải UUID', { message: 'hi', sessionId: 'abc' }]
  ])('%s ➜ lỗi', (_name, body) => {
    expect(validateAdvisorChatBody(body).ok).toBe(false);
  });

  it('body không phải object ➜ lỗi', () => {
    expect(validateAdvisorChatBody(null).ok).toBe(false);
    expect(validateAdvisorChatBody('x').ok).toBe(false);
  });
});

describe('POST /ai/advisor/chat', () => {
  it('Test Case 1: khách gửi payload hợp lệ ➜ 200 có reply, cards, quick_replies, confidence; không ghi DB, không lộ meta', async () => {
    mockedChat.mockResolvedValue(chatResult());
    const { res, status, json } = mockRes();

    await aiController.advisorChat(mockReq({ body: { message: 'khóa Toán lớp 9' } }), res);

    expect(status).toHaveBeenCalledWith(200);
    const payload = json.mock.calls[0][0] as { success: boolean; data: Record<string, unknown> };
    expect(payload.success).toBe(true);
    expect(payload.data).toMatchObject({ reply: expect.any(String), confidence: 'HIGH', sessionId: SESSION_ID });
    expect(payload.data.cards).toEqual([]);
    expect(payload.data.quick_replies).toHaveLength(1);
    expect(payload.data).not.toHaveProperty('meta');
    expect(mockedChat.mock.calls[0][0].user).toBeNull();
    expect(mockedSave).not.toHaveBeenCalled();
  });

  it('Test Case 2: dữ liệu sai ➜ 400 và không gọi Gemini/embedding (handleChat)', async () => {
    const bodies: unknown[] = [
      {},
      { message: '' },
      { message: 'a'.repeat(501) },
      { message: 'hi', history: [{ role: 'bot', content: 'x' }] },
      { message: 'hi', lastCardIds: ['không-phải-uuid'] },
      { message: 'hi', sessionId: 'abc' }
    ];

    for (const body of bodies) {
      const { res, status } = mockRes();
      await aiController.advisorChat(mockReq({ body }), res);
      expect(status).toHaveBeenCalledWith(400);
    }
    expect(mockedChat).not.toHaveBeenCalled();
    expect(mockedSave).not.toHaveBeenCalled();
  });

  it('Test Case 4: học viên đăng nhập ➜ truyền user vào bot và lưu đúng 2 bản ghi (1 lượt hỏi–đáp)', async () => {
    mockedChat.mockResolvedValue(chatResult());
    const { res, status } = mockRes();

    await aiController.advisorChat(
      mockReq({ body: { message: 'khóa Toán lớp 9', sessionId: SESSION_ID }, user: student }),
      res
    );

    expect(status).toHaveBeenCalledWith(200);
    expect(mockedChat.mock.calls[0][0].user).toEqual({ user_id: USER_ID, role: 'student' });
    expect(mockedSave).toHaveBeenCalledTimes(1);
    expect(mockedSave).toHaveBeenCalledWith({
      userId: USER_ID,
      sessionId: SESSION_ID,
      userMessage: 'khóa Toán lớp 9',
      assistantMessage: 'Mình gợi ý khóa Toán lớp 9 cho bạn.',
      modelUsed: 'gemini-test',
      metadata: expect.objectContaining({
        intent: 'search_course',
        confidence: 'HIGH',
        card_ids: [CARD_ID],
        fallback_used: false
      })
    });
  });

  it('bot dùng câu trả lời mẫu ➜ model_used = null, metadata ghi fallback_used', async () => {
    mockedChat.mockResolvedValue(chatResult({ fallback_used: true }));

    await aiController.advisorChat(mockReq({ body: { message: 'hi' }, user: student }), mockRes().res);

    const saved = mockedSave.mock.calls[0][0];
    expect(saved.modelUsed).toBeNull();
    expect(saved.metadata).toMatchObject({ fallback_used: true });
  });

  it('lưu hội thoại lỗi ➜ vẫn trả 200 cho người dùng', async () => {
    mockedChat.mockResolvedValue(chatResult());
    mockedSave.mockRejectedValue(new Error('db down'));
    vi.spyOn(console, 'error').mockImplementation(() => undefined);
    const { res, status } = mockRes();

    await aiController.advisorChat(mockReq({ body: { message: 'hi' }, user: student }), res);

    expect(status).toHaveBeenCalledWith(200);
  });

  it('token có vai trò lạ ➜ coi như khách, không lưu', async () => {
    mockedChat.mockResolvedValue(chatResult());

    await aiController.advisorChat(
      mockReq({ body: { message: 'hi' }, user: { user_id: USER_ID, role: 'hacker' } }),
      mockRes().res
    );

    expect(mockedChat.mock.calls[0][0].user).toBeNull();
    expect(mockedSave).not.toHaveBeenCalled();
  });
});

describe('GET /ai/advisor/history', () => {
  it('chưa đăng nhập ➜ 401', async () => {
    const { res, status } = mockRes();
    await aiController.advisorHistory(mockReq({ query: { sessionId: SESSION_ID } }), res);
    expect(status).toHaveBeenCalledWith(401);
    expect(mockedList).not.toHaveBeenCalled();
  });

  it('sessionId thiếu/sai ➜ 400', async () => {
    for (const query of [{}, { sessionId: 'abc' }]) {
      const { res, status } = mockRes();
      await aiController.advisorHistory(mockReq({ query, user: student }), res);
      expect(status).toHaveBeenCalledWith(400);
    }
  });

  it('chỉ đọc theo user_id của chính người gọi; session của người khác ➜ danh sách rỗng', async () => {
    mockedList.mockResolvedValue([]);
    const { res, status, json } = mockRes();

    await aiController.advisorHistory(mockReq({ query: { sessionId: SESSION_ID }, user: student }), res);

    expect(mockedList).toHaveBeenCalledWith(USER_ID, SESSION_ID);
    expect(status).toHaveBeenCalledWith(200);
    expect((json.mock.calls[0][0] as { data: { messages: unknown[] } }).data.messages).toEqual([]);
  });

  it('trả tin nhắn theo thứ tự, chỉ gồm role/content/timestamp', async () => {
    const at = new Date('2026-01-01T00:00:00Z');
    mockedList.mockResolvedValue([
      { role: 'user', message: 'hỏi', timestamp: at, metadata: null },
      { role: 'assistant', message: 'đáp', timestamp: at, metadata: { intent: 'x' } }
    ]);
    const { res, json } = mockRes();

    await aiController.advisorHistory(mockReq({ query: { sessionId: SESSION_ID }, user: student }), res);

    const data = (json.mock.calls[0][0] as { data: { messages: Array<Record<string, unknown>> } }).data;
    expect(data.messages).toEqual([
      { role: 'user', content: 'hỏi', timestamp: at },
      { role: 'assistant', content: 'đáp', timestamp: at }
    ]);
  });
});
