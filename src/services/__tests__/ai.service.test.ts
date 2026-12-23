import { describe, it, expect, vi, beforeEach } from 'vitest';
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

vi.mock('../../config/env', () => ({
  env: {
    geminiApiKey: 'test-mock-gemini-key',
    geminiModel: 'gemini-2.5-flash',
    geminiEmbeddingModel: 'gemini-embedding-001'
  }
}));

import { env } from '../../config/env';
import {
  aiService,
  getGeminiClient,
  resetGeminiClientCache,
  QUIZ_RESPONSE_SCHEMA
} from '../ai.service';

describe('aiService core Gemini setup', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetGeminiClientCache();
    env.geminiApiKey = 'test-mock-gemini-key';
  });

  it('Ném lỗi rõ ràng khi chưa cấu hình GEMINI_API_KEY', () => {
    env.geminiApiKey = '';
    expect(() => getGeminiClient()).toThrow('GEMINI_API_KEY chưa được cấu hình');
  });

  it('generateText() gọi đúng model và trả về nội dung phản hồi', async () => {
    mockGenerateContent.mockResolvedValue({ text: 'Xin chào từ Gemini!' });

    const result = await aiService.generateText('Hãy chào học viên', {
      systemInstruction: 'Bạn là trợ giảng thân thiện',
      temperature: 0.2
    });

    expect(result).toBe('Xin chào từ Gemini!');
    expect(mockGenerateContent).toHaveBeenCalledWith({
      model: 'gemini-2.5-flash',
      contents: 'Hãy chào học viên',
      config: {
        systemInstruction: 'Bạn là trợ giảng thân thiện',
        temperature: 0.2,
        abortSignal: expect.any(AbortSignal)
      }
    });
  });

  it('generateJson() cấu hình responseMimeType JSON + responseSchema và parse dữ liệu', async () => {
    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify({ summary: 'Đạt yêu cầu', score: 9 })
    });

    const schema = {
      type: Type.OBJECT,
      properties: {
        summary: { type: Type.STRING },
        score: { type: Type.NUMBER }
      },
      required: ['summary', 'score']
    };

    const result = await aiService.generateJson<{ summary: string; score: number }>(
      'Đánh giá bài làm',
      schema
    );

    expect(result.data).toEqual({ summary: 'Đạt yêu cầu', score: 9 });
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-2.5-flash',
        config: expect.objectContaining({
          responseMimeType: 'application/json',
          responseSchema: schema
        })
      })
    );
  });

  it('generateQuizRawJson() ném lỗi 400-style khi topic rỗng và gọi Gemini với QUIZ_RESPONSE_SCHEMA khi hợp lệ', async () => {
    await expect(aiService.generateQuizRawJson({ topic: '   ' })).rejects.toThrow(
      'Chủ đề bài kiểm tra (topic) không được để trống'
    );

    const mockPayload = JSON.stringify({
      title: 'Đề kiểm tra React Hooks',
      questions: [
        {
          question_text: 'Hook nào dùng để quản lý state?',
          explanation: 'useState dùng để khai báo và cập nhật state trong function component.',
          options: [
            { content: 'useState', is_correct: true },
            { content: 'useMemo', is_correct: false },
            { content: 'useRef', is_correct: false },
            { content: 'useCallback', is_correct: false }
          ]
        }
      ]
    });
    mockGenerateContent.mockResolvedValue({ text: mockPayload });

    const raw = await aiService.generateQuizRawJson({
      topic: 'React Hooks',
      difficulty: 'easy',
      numQuestions: 5,
      courseTitle: 'ReactJS Cơ Bản'
    });

    expect(raw).toBe(mockPayload);
    expect(mockGenerateContent).toHaveBeenCalledWith(
      expect.objectContaining({
        model: 'gemini-2.5-flash',
        config: expect.objectContaining({
          responseMimeType: 'application/json',
          responseSchema: QUIZ_RESPONSE_SCHEMA
        })
      })
    );
  });

  it('Tự động fallback sang model dự phòng khi model chính gặp 503 UNAVAILABLE hoặc trả text rỗng', async () => {
    mockGenerateContent
      .mockRejectedValueOnce(
        new Error(
          '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
        )
      )
      .mockResolvedValueOnce({
        text: '',
        candidates: [{ finishReason: 'RECITATION' }]
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({ summary: 'Thành công qua fallback' })
      });

    const result = await aiService.generateJson<{ summary: string }>(
      'Tóm tắt bài học',
      {
        type: Type.OBJECT,
        properties: { summary: { type: Type.STRING } },
        required: ['summary']
      },
      {
        sleepImpl: async () => {},
        fallbackModels: ['gemini-3.8-flash', 'gemini-3.5-flash-lite']
      }
    );

    expect(result.data).toEqual({ summary: 'Thành công qua fallback' });
    expect(result.modelUsed).toBe('gemini-3.5-flash-lite');
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    expect(mockGenerateContent.mock.calls[0][0].model).toBe('gemini-2.5-flash');
    expect(mockGenerateContent.mock.calls[1][0].model).toBe('gemini-3.8-flash');
    expect(mockGenerateContent.mock.calls[2][0].model).toBe('gemini-3.5-flash-lite');
  });

  it('Bỏ qua model bị 404 NOT_FOUND và format lỗi 503 thành thông báo tiếng Việt thân thiện khi tất cả đều lỗi', async () => {
    mockGenerateContent
      .mockRejectedValueOnce(
        new Error(
          '{"error":{"code":404,"message":"This model is no longer available.","status":"NOT_FOUND"}}'
        )
      )
      .mockRejectedValue(
        new Error(
          '{"error":{"code":503,"message":"This model is currently experiencing high demand.","status":"UNAVAILABLE"}}'
        )
      );

    await expect(
      aiService.generateJson<{ summary: string }>(
        'Tóm tắt bài học',
        {
          type: Type.OBJECT,
          properties: { summary: { type: Type.STRING } },
          required: ['summary']
        },
        {
          sleepImpl: async () => {},
          fallbackModels: ['gemini-3.8-flash']
        }
      )
    ).rejects.toThrow('Hệ thống AI Google đang quá tải tạm thời (503 UNAVAILABLE)');

    // Round 1: 2.5-flash (404 -> loại), 3.8-flash (503) | Round 2: chỉ retry 3.8-flash
    expect(mockGenerateContent).toHaveBeenCalledTimes(3);
    expect(mockGenerateContent.mock.calls.map((c) => c[0].model)).toEqual([
      'gemini-2.5-flash',
      'gemini-3.8-flash',
      'gemini-3.8-flash'
    ]);
  });
});
