import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { Type } from '@google/genai';

const mockGenerateContent = vi.fn();

vi.mock('@google/genai', async () => {
  const actual = await vi.importActual<typeof import('@google/genai')>('@google/genai');
  return {
    ...actual,
    GoogleGenAI: vi.fn().mockImplementation(function () {
      return {
        models: {
          generateContent: mockGenerateContent
        }
      };
    })
  };
});

const mockGenerateCompletionWithNvidia = vi.fn();

vi.mock('../nvidiaAi.service', async () => {
  const actual = await vi.importActual<typeof import('../nvidiaAi.service')>('../nvidiaAi.service');
  return {
    ...actual,
    generateCompletionWithNvidia: (...args: unknown[]) =>
      mockGenerateCompletionWithNvidia(...args)
  };
});

import { env } from '../../config/env';
import { aiService, resetGeminiClientCache } from '../ai.service';
import { extractIntent } from '../advisorIntent.service';

describe('Advisor hybrid NVIDIA NIM + Gemini provider', () => {
  const snapshot = {
    advisorAiProvider: env.advisorAiProvider,
    nvidiaApiKey: env.nvidiaApiKey,
    nvidiaAdvisorModel: env.nvidiaAdvisorModel,
    nvidiaAdvisorTimeoutMs: env.nvidiaAdvisorTimeoutMs,
    geminiApiKey: env.geminiApiKey,
    geminiModel: env.geminiModel
  };

  beforeEach(() => {
    vi.clearAllMocks();
    resetGeminiClientCache();
    env.advisorAiProvider = 'nvidia';
    env.nvidiaApiKey = 'nvapi-test-advisor-key';
    env.nvidiaAdvisorModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
    env.nvidiaAdvisorTimeoutMs = 15000;
    env.geminiApiKey = 'gemini-fallback-key';
    env.geminiModel = 'gemini-3.1-flash-lite';
  });

  afterEach(() => {
    env.advisorAiProvider = snapshot.advisorAiProvider;
    env.nvidiaApiKey = snapshot.nvidiaApiKey;
    env.nvidiaAdvisorModel = snapshot.nvidiaAdvisorModel;
    env.nvidiaAdvisorTimeoutMs = snapshot.nvidiaAdvisorTimeoutMs;
    env.geminiApiKey = snapshot.geminiApiKey;
    env.geminiModel = snapshot.geminiModel;
  });

  it('extractIntent gọi NVIDIA NIM trước và chuẩn hóa kết quả mà không tiêu tốn Gemini', async () => {
    mockGenerateCompletionWithNvidia.mockResolvedValue({
      modelUsed: 'nvidia/nemotron-3.5-lightning-30b-a3b',
      rawText: JSON.stringify({
        intent: 'search_course',
        learning_mode: 'online',
        subject: 'Toán',
        grade_level: 'lớp 9',
        max_price: 500000,
        rewritten_queries: ['khóa học Toán lớp 9 online dưới 500k'],
        missing_slots: ['goal'],
        confidence: 0.92
      })
    });

    const intent = await extractIntent('Tìm khóa Toán lớp 9 online dưới 500k');

    expect(mockGenerateCompletionWithNvidia).toHaveBeenCalledTimes(1);
    expect(mockGenerateCompletionWithNvidia).toHaveBeenCalledWith(
      expect.objectContaining({
        responseFormat: 'json_object',
        maxTokens: 1024,
        timeoutMs: 15000
      })
    );
    expect(mockGenerateContent).not.toHaveBeenCalled();
    expect(intent.intent).toBe('search_course');
    expect(intent.slots.subject).toBe('Toán');
    expect(intent.slots.grade_level).toBe('grade_9');
    expect(intent.slots.learning_mode).toBe('online');
    expect(intent.slots.max_price).toBe(500000);
  });

  it('generateText với providerScope="advisor" ưu tiên NVIDIA NIM và fallback sang Gemini khi NVIDIA lỗi', async () => {
    mockGenerateCompletionWithNvidia.mockRejectedValueOnce(new Error('NVIDIA NIM timeout'));
    mockGenerateContent.mockResolvedValueOnce({ text: 'Câu trả lời fallback từ Gemini' });

    const reply = await aiService.generateText('Soạn câu trả lời tư vấn', {
      systemInstruction: 'Bạn là trợ lý tư vấn.',
      temperature: 0.3,
      providerScope: 'advisor'
    });

    expect(mockGenerateCompletionWithNvidia).toHaveBeenCalledTimes(1);
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(reply).toBe('Câu trả lời fallback từ Gemini');
  });

  it('Các lời gọi mặc định (không đặt providerScope="advisor", VD tóm tắt video) vẫn đi thẳng Gemini', async () => {
    mockGenerateContent.mockResolvedValueOnce({
      text: JSON.stringify({ overview: 'Tóm tắt từ Gemini' })
    });

    const res = await aiService.generateJson<{ overview: string }>(
      'Tóm tắt video',
      {
        type: Type.OBJECT,
        properties: { overview: { type: Type.STRING } },
        required: ['overview']
      }
    );

    expect(res.data.overview).toBe('Tóm tắt từ Gemini');
    expect(mockGenerateCompletionWithNvidia).not.toHaveBeenCalled();
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
  });
});

