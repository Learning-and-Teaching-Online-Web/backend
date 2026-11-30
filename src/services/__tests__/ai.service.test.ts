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
        temperature: 0.2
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
});
