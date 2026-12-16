import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { env } from '../../config/env';
import {
  buildNvidiaCandidateModels,
  generateCompletionWithNvidia,
  generateQuizJsonWithNvidia
} from '../nvidiaAi.service';

describe('nvidiaAi.service – NVIDIA NIM Quiz Generation', () => {
  const originalEnv = {
    nvidiaApiKey: env.nvidiaApiKey,
    nvidiaBaseUrl: env.nvidiaBaseUrl,
    nvidiaQuizModel: env.nvidiaQuizModel,
    nvidiaTimeoutMs: env.nvidiaTimeoutMs
  };

  beforeEach(() => {
    env.nvidiaApiKey = 'nvapi-test-key-123';
    env.nvidiaBaseUrl = 'https://integrate.api.nvidia.com/v1';
    env.nvidiaQuizModel = 'nvidia/nemotron-3.5-lightning-30b-a3b';
    env.nvidiaTimeoutMs = 5000;
  });

  afterEach(() => {
    env.nvidiaApiKey = originalEnv.nvidiaApiKey;
    env.nvidiaBaseUrl = originalEnv.nvidiaBaseUrl;
    env.nvidiaQuizModel = originalEnv.nvidiaQuizModel;
    env.nvidiaTimeoutMs = originalEnv.nvidiaTimeoutMs;
    vi.restoreAllMocks();
  });

  it('buildNvidiaCandidateModels loại trùng và đặt model chính lên đầu', () => {
    const models = buildNvidiaCandidateModels('nvidia/nemotron-3.5-lightning-30b-a3b', [
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'mistralai/mistral-large-4-1t-a52b'
    ]);
    expect(models).toEqual([
      'nvidia/nemotron-3.5-lightning-30b-a3b',
      'mistralai/mistral-large-4-1t-a52b'
    ]);
  });

  it('Gửi đúng endpoint chat/completions, Bearer token và response_format json_object', async () => {
    const mockQuizJson = JSON.stringify({
      title: 'Kiểm tra C++',
      questions: [
        {
          question_text: 'Toán tử gán là gì?',
          explanation: 'Dấu = là toán tử gán.',
          source_lesson_id: 'lesson-1',
          source_timestamp_seconds: 225,
          options: [
            { content: '=', is_correct: true },
            { content: '==', is_correct: false },
            { content: '!=', is_correct: false },
            { content: '+=', is_correct: false }
          ]
        }
      ]
    });

    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: mockQuizJson } }]
        })
    }) as unknown as typeof fetch;

    const result = await generateQuizJsonWithNvidia({
      systemInstruction: 'Return valid JSON',
      prompt: 'Tạo 1 câu hỏi C++',
      temperature: 0.2,
      fetchImpl: mockFetch
    });

    expect(result.modelUsed).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(result.rawText).toBe(mockQuizJson);
    expect(mockFetch).toHaveBeenCalledTimes(1);

    const [url, init] = vi.mocked(mockFetch).mock.calls[0];
    expect(url).toBe('https://integrate.api.nvidia.com/v1/chat/completions');
    expect((init?.headers as Record<string, string>)['Authorization']).toBe(
      'Bearer nvapi-test-key-123'
    );
    const parsedBody = JSON.parse(String(init?.body));
    expect(parsedBody.model).toBe('nvidia/nemotron-3.5-lightning-30b-a3b');
    expect(parsedBody.response_format).toEqual({ type: 'json_object' });
    expect(parsedBody.temperature).toBe(0.2);
  });

  it('Tự động fallback sang mistralai/mistral-large-4-1t-a52b khi model chính trả 503', async () => {
    const mockFetch = vi
      .fn()
      .mockResolvedValueOnce({
        ok: false,
        status: 503,
        text: async () => JSON.stringify({ error: { message: 'Model overloaded' } })
      })
      .mockResolvedValueOnce({
        ok: true,
        status: 200,
        text: async () =>
          JSON.stringify({
            choices: [{ message: { content: '{"title":"Fallback OK","questions":[]}' } }]
          })
      }) as unknown as typeof fetch;

    const result = await generateQuizJsonWithNvidia({
      systemInstruction: 'Return JSON',
      prompt: 'Tạo câu hỏi',
      fetchImpl: mockFetch
    });

    expect(mockFetch).toHaveBeenCalledTimes(2);
    expect(result.modelUsed).toBe('mistralai/mistral-large-4-1t-a52b');
    expect(result.rawText).toContain('Fallback OK');
  });

  it('Báo lỗi rõ ràng khi chưa cấu hình NVIDIA_API_KEY', async () => {
    env.nvidiaApiKey = '';
    await expect(
      generateQuizJsonWithNvidia({
        systemInstruction: 'Return JSON',
        prompt: 'Tạo câu hỏi'
      })
    ).rejects.toThrow('NVIDIA_API_KEY');
  });

  it('generateCompletionWithNvidia hỗ trợ responseFormat="text" không ép json_object và áp dụng maxTokens', async () => {
    const mockFetch = vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: async () =>
        JSON.stringify({
          choices: [{ message: { content: 'Mình gợi ý bạn khóa Toán 9 nhé!' } }]
        })
    }) as unknown as typeof fetch;

    const result = await generateCompletionWithNvidia({
      systemInstruction: 'Bạn là trợ lý tư vấn.',
      prompt: 'Tư vấn khóa Toán',
      temperature: 0.3,
      maxTokens: 1024,
      responseFormat: 'text',
      fetchImpl: mockFetch
    });

    expect(result.rawText).toBe('Mình gợi ý bạn khóa Toán 9 nhé!');
    const [, init] = vi.mocked(mockFetch).mock.calls[0];
    const parsedBody = JSON.parse(String(init?.body));
    expect(parsedBody.response_format).toBeUndefined();
    expect(parsedBody.max_tokens).toBe(1024);
  });
});
