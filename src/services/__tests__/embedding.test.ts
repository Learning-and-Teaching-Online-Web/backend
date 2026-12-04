import { beforeEach, describe, expect, it, vi } from 'vitest';

const { mockEmbedContent } = vi.hoisted(() => ({
  mockEmbedContent: vi.fn()
}));

vi.mock('@google/genai', async () => {
  const actual = await vi.importActual<typeof import('@google/genai')>('@google/genai');
  return {
    ...actual,
    GoogleGenAI: vi.fn().mockImplementation(function () {
      return {
        models: {
          embedContent: mockEmbedContent
        }
      };
    })
  };
});

vi.mock('../../config/env', () => ({
  env: {
    geminiApiKey: 'test-mock-gemini-key',
    geminiModel: 'gemini-2.5-flash',
    geminiEmbeddingModel: 'gemini-embedding-001',
    advisorEmbedDim: 4
  }
}));

import { aiService, EMBEDDING_BATCH_SIZE, embedTexts, resetGeminiClientCache } from '../ai.service';

interface EmbedRequest {
  model: string;
  contents: string[];
  config: { taskType: string; outputDimensionality: number };
}

const TRANSIENT_ERROR = new Error(
  JSON.stringify({ error: { code: 503, message: 'The model is overloaded', status: 'UNAVAILABLE' } })
);
const FATAL_ERROR = new Error(
  JSON.stringify({ error: { code: 400, message: 'API key not valid', status: 'INVALID_ARGUMENT' } })
);

/** Giả lập API: vector của chuỗi "t-17" là [17, 0, 0, 0] (dễ kiểm tra thứ tự). */
function fakeEmbeddingResponse(request: EmbedRequest) {
  return {
    embeddings: request.contents.map((text) => ({
      values: [Number(text.replace('t-', '')), 0, 0, 0]
    }))
  };
}

const noSleep = (): Promise<void> => Promise.resolve();

describe('aiService.embedTexts — Dịch vụ Embedding (BE-ADV-02)', () => {
  beforeEach(() => {
    mockEmbedContent.mockReset();
    resetGeminiClientCache();
  });

  // =========================================================================
  // Test Case 1: 120 chuỗi -> chia 3 lô, kết quả đúng thứ tự
  // =========================================================================
  describe('Test Case 1: chia lô & giữ thứ tự', () => {
    it('120 chuỗi -> 3 lô (50 + 50 + 20), kết quả đúng thứ tự đầu vào', async () => {
      mockEmbedContent.mockImplementation(async (request: EmbedRequest) => fakeEmbeddingResponse(request));
      const texts = Array.from({ length: 120 }, (_, index) => `t-${index + 1}`);

      const result = await embedTexts(texts, { dimension: 4, normalize: false });

      expect(EMBEDDING_BATCH_SIZE).toBe(50);
      expect(mockEmbedContent).toHaveBeenCalledTimes(3);
      expect(mockEmbedContent.mock.calls.map((call) => (call[0] as EmbedRequest).contents.length)).toEqual([
        50, 50, 20
      ]);
      expect(result.vectors).toHaveLength(120);
      expect(result.vectors.map((vector) => vector[0])).toEqual(texts.map((_, index) => index + 1));
      expect(result.model).toBe('gemini-embedding-001');
    });

    it('mặc định chuẩn hóa L2 -> mỗi vector có độ dài 1', async () => {
      mockEmbedContent.mockResolvedValue({ embeddings: [{ values: [3, 4, 0, 0] }, { values: [0, 0, 6, 8] }] });

      const { vectors } = await embedTexts(['a', 'b'], { dimension: 4 });

      for (const vector of vectors) {
        const norm = Math.sqrt(vector.reduce((sum, value) => sum + value * value, 0));
        expect(norm).toBeCloseTo(1, 10);
      }
      expect(vectors[0]).toEqual([0.6, 0.8, 0, 0]);
    });

    it('gửi đúng model, taskType và outputDimensionality; dùng số chiều mặc định từ env', async () => {
      mockEmbedContent.mockImplementation(async (request: EmbedRequest) => fakeEmbeddingResponse(request));

      await aiService.embedTexts(['t-1']);
      await aiService.embedTexts(['t-2'], { taskType: 'RETRIEVAL_QUERY', model: 'gemini-embedding-2' });

      const first = mockEmbedContent.mock.calls[0][0] as EmbedRequest;
      expect(first.model).toBe('gemini-embedding-001');
      expect(first.config).toEqual({ taskType: 'RETRIEVAL_DOCUMENT', outputDimensionality: 4 });

      const second = mockEmbedContent.mock.calls[1][0] as EmbedRequest;
      expect(second.model).toBe('gemini-embedding-2');
      expect(second.config.taskType).toBe('RETRIEVAL_QUERY');
    });

    it('mảng rỗng -> trả kết quả rỗng và không gọi API', async () => {
      const result = await embedTexts([]);
      expect(result.vectors).toEqual([]);
      expect(mockEmbedContent).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Test Case 2: API trả vector sai -> ném lỗi rõ ràng, không lưu rác
  // =========================================================================
  describe('Test Case 2: dữ liệu sai -> lỗi có kiểm soát', () => {
    it('vector sai số chiều -> ném lỗi nêu rõ vị trí & số chiều, không retry', async () => {
      mockEmbedContent.mockResolvedValue({ embeddings: [{ values: [1, 2, 3, 4] }, { values: [1, 2, 3] }] });

      await expect(embedTexts(['a', 'b'], { dimension: 4, sleepImpl: noSleep })).rejects.toThrow(
        'Vector tại vị trí 1 có 3 chiều, mong đợi 4'
      );
      expect(mockEmbedContent).toHaveBeenCalledTimes(1);
    });

    it('API trả thiếu vector -> ném lỗi', async () => {
      mockEmbedContent.mockResolvedValue({ embeddings: [{ values: [1, 2, 3, 4] }] });

      await expect(embedTexts(['a', 'b'], { dimension: 4 })).rejects.toThrow('trả 1 vector nhưng gửi 2 chuỗi');
    });

    it('API không trả embeddings -> ném lỗi', async () => {
      mockEmbedContent.mockResolvedValue({});

      await expect(embedTexts(['a'], { dimension: 4 })).rejects.toThrow('trả 0 vector');
    });

    it('chuỗi rỗng / số chiều không hợp lệ -> ném lỗi trước khi gọi API', async () => {
      await expect(embedTexts(['ok', '   '], { dimension: 4 })).rejects.toThrow('vị trí 1');
      await expect(embedTexts(['ok'], { dimension: 0 })).rejects.toThrow('Số chiều embedding không hợp lệ');
      expect(mockEmbedContent).not.toHaveBeenCalled();
    });
  });

  // =========================================================================
  // Retry: lỗi tạm thời thì thử lại, lỗi vĩnh viễn thì dừng ngay
  // =========================================================================
  describe('Retry khi lỗi tạm thời', () => {
    it('503 rồi thành công -> thử lại và trả kết quả', async () => {
      mockEmbedContent
        .mockRejectedValueOnce(TRANSIENT_ERROR)
        .mockImplementationOnce(async (request: EmbedRequest) => fakeEmbeddingResponse(request));
      const sleep = vi.fn(noSleep);

      const result = await embedTexts(['t-5'], { dimension: 4, normalize: false, retryDelayMs: 10, sleepImpl: sleep });

      expect(result.vectors).toEqual([[5, 0, 0, 0]]);
      expect(mockEmbedContent).toHaveBeenCalledTimes(2);
      expect(sleep).toHaveBeenCalledTimes(1);
    });

    it('lỗi tạm thời kéo dài -> dừng sau maxAttempts và báo lỗi quá tải', async () => {
      mockEmbedContent.mockRejectedValue(TRANSIENT_ERROR);

      await expect(embedTexts(['a'], { dimension: 4, maxAttempts: 3, sleepImpl: noSleep })).rejects.toThrow(
        /quá tải/
      );
      expect(mockEmbedContent).toHaveBeenCalledTimes(3);
    });

    it('lỗi vĩnh viễn (400 INVALID_ARGUMENT) -> không retry', async () => {
      mockEmbedContent.mockRejectedValue(FATAL_ERROR);

      await expect(embedTexts(['a'], { dimension: 4, sleepImpl: noSleep })).rejects.toThrow('API key not valid');
      expect(mockEmbedContent).toHaveBeenCalledTimes(1);
    });
  });
});
