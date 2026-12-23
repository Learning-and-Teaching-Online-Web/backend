import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileState } from '@google/genai';
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';

const {
  mockGoogleGenAIConstructor,
  mockGenerateContentByKey,
  mockEmbedContentByKey,
  mockFilesUploadByKey,
  mockFilesGetByKey,
  mockFilesDeleteByKey
} = vi.hoisted(() => ({
  mockGoogleGenAIConstructor: vi.fn(),
  mockGenerateContentByKey: new Map<string, ReturnType<typeof vi.fn>>(),
  mockEmbedContentByKey: new Map<string, ReturnType<typeof vi.fn>>(),
  mockFilesUploadByKey: new Map<string, ReturnType<typeof vi.fn>>(),
  mockFilesGetByKey: new Map<string, ReturnType<typeof vi.fn>>(),
  mockFilesDeleteByKey: new Map<string, ReturnType<typeof vi.fn>>()
}));

function getOrCreateMock(map: Map<string, ReturnType<typeof vi.fn>>, key: string) {
  let fn = map.get(key);
  if (!fn) {
    fn = vi.fn();
    map.set(key, fn);
  }
  return fn;
}

vi.mock('@google/genai', async () => {
  const actual = await vi.importActual<typeof import('@google/genai')>('@google/genai');
  return {
    ...actual,
    GoogleGenAI: vi.fn().mockImplementation(function (opts: { apiKey: string }) {
      const apiKey = opts?.apiKey || 'unknown';
      mockGoogleGenAIConstructor(apiKey);
      return {
        models: {
          generateContent: getOrCreateMock(mockGenerateContentByKey, apiKey),
          embedContent: getOrCreateMock(mockEmbedContentByKey, apiKey)
        },
        files: {
          upload: getOrCreateMock(mockFilesUploadByKey, apiKey),
          get: getOrCreateMock(mockFilesGetByKey, apiKey),
          delete: getOrCreateMock(mockFilesDeleteByKey, apiKey)
        }
      };
    })
  };
});

vi.mock('../../config/env', async () => {
  const actual = await vi.importActual<typeof import('../../config/env')>('../../config/env');
  return {
    ...actual,
    env: {
      ...actual.env,
      geminiApiKey: 'key-1-mock',
      geminiApiKeys: ['key-1-mock', 'key-2-mock', 'key-3-mock'],
      geminiModel: 'gemini-2.5-flash',
      geminiEmbeddingModel: 'gemini-embedding-001',
      advisorEmbedDim: 4,
      quizAiProvider: 'gemini',
      advisorAiProvider: 'gemini'
    }
  };
});

vi.mock('../../config/prisma', () => ({
  prisma: {
    courseLesson: {
      update: vi.fn(),
      updateMany: vi.fn(async () => ({ count: 1 }))
    }
  }
}));

import { collectGeminiApiKeys, env } from '../../config/env';
import {
  aiService,
  classifyGeminiError,
  embedTexts,
  GEMINI_ADVISOR_TIMEOUT_MS,
  GEMINI_REQUEST_TIMEOUT_MS,
  getConfiguredGeminiApiKeys,
  resetGeminiClientCache
} from '../ai.service';
import { lessonSummaryService } from '../lessonSummary.service';

describe('Multi-key Gemini API failover', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    mockGenerateContentByKey.clear();
    mockEmbedContentByKey.clear();
    mockFilesUploadByKey.clear();
    mockFilesGetByKey.clear();
    mockFilesDeleteByKey.clear();
    resetGeminiClientCache();
    env.geminiApiKey = 'key-1-mock';
    (env as { geminiApiKeys: string[] }).geminiApiKeys = [
      'key-1-mock',
      'key-2-mock',
      'key-3-mock'
    ];
    env.geminiModel = 'gemini-2.5-flash';
  });

  it('collectGeminiApiKeys gom đúng GEMINI_API_KEY và GEMINI_API_KEY_2, _3... theo thứ tự, bỏ trùng và rỗng', () => {
    const keys = collectGeminiApiKeys({
      GEMINI_API_KEY: '  key-1  ',
      GEMINI_API_KEY_10: 'key-10',
      GEMINI_API_KEY_2: 'key-2',
      GEMINI_API_KEY_3: '  ',
      GEMINI_API_KEY_4: 'key-2',
      GEMINI_API_KEY_5: 'key-5'
    });

    expect(keys).toEqual(['key-1', 'key-2', 'key-5', 'key-10']);
    expect(getConfiguredGeminiApiKeys()).toEqual(['key-1-mock', 'key-2-mock', 'key-3-mock']);
  });

  it('Khi Key #1 gặp lỗi 429, tự động chuyển sang Key #2 vẫn giữ model chính và sticky sang Key #2 ở request sau', async () => {
    const genKey1 = getOrCreateMock(mockGenerateContentByKey, 'key-1-mock');
    const genKey2 = getOrCreateMock(mockGenerateContentByKey, 'key-2-mock');

    genKey1.mockRejectedValueOnce(
      new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}')
    );
    genKey2.mockResolvedValueOnce({ text: 'Trả lời từ Key 2' });
    genKey2.mockResolvedValueOnce({ text: 'Request sau vẫn dùng Key 2' });

    const first = await aiService.generateText('Câu hỏi 1', {
      fallbackModels: ['gemini-3.8-flash'],
      retryDelayMs: 0
    });
    expect(first).toBe('Trả lời từ Key 2');
    expect(genKey1).toHaveBeenCalledTimes(1);
    expect(genKey2).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-2.5-flash' })
    );

    const second = await aiService.generateText('Câu hỏi 2', {
      fallbackModels: ['gemini-3.8-flash'],
      retryDelayMs: 0
    });
    expect(second).toBe('Request sau vẫn dùng Key 2');
    expect(genKey1).toHaveBeenCalledTimes(1);
    expect(genKey2).toHaveBeenCalledTimes(2);
  });

  it('Khi Key #1 lỗi 403 PERMISSION_DENIED, chuyển sang Key #2 và nếu toàn bộ key đều 429 trên model chính mới hạ sang model phụ', async () => {
    const genKey1 = getOrCreateMock(mockGenerateContentByKey, 'key-1-mock');
    const genKey2 = getOrCreateMock(mockGenerateContentByKey, 'key-2-mock');
    const genKey3 = getOrCreateMock(mockGenerateContentByKey, 'key-3-mock');

    // Key 1: 403 trên model chính
    genKey1.mockRejectedValueOnce(
      new Error('{"error":{"code":403,"message":"API key disabled","status":"PERMISSION_DENIED"}}')
    );
    // Key 2: 429 trên model chính, nhưng thành công khi hệ thống hạ sang model phụ
    genKey2.mockRejectedValueOnce(
      new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}')
    );
    // Key 3: 429 trên model chính
    genKey3.mockRejectedValueOnce(
      new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}')
    );
    // Sau khi hết key cho model chính, hệ thống hạ sang gemini-3.8-flash trên key có cooldown sớm nhất
    genKey2.mockResolvedValueOnce({ text: 'Thành công ở model phụ' });

    const result = await aiService.generateText('Kiểm tra fallback model', {
      fallbackModels: ['gemini-3.8-flash'],
      maxRetriesPerModel: 1,
      retryDelayMs: 0
    });

    expect(result).toBe('Thành công ở model phụ');
    expect(genKey1).toHaveBeenCalledTimes(1);
    expect(genKey2).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gemini-3.8-flash' })
    );
  });

  it('C9: Key #1 bị 400 API_KEY_INVALID ➜ chuyển sang Key #2 thay vì báo lỗi luôn', async () => {
    const genKey1 = getOrCreateMock(mockGenerateContentByKey, 'key-1-mock');
    const genKey2 = getOrCreateMock(mockGenerateContentByKey, 'key-2-mock');

    genKey1.mockRejectedValueOnce(
      new Error(
        '{"error":{"code":400,"message":"API key not valid. Please pass a valid API key.","status":"INVALID_ARGUMENT","details":[{"@type":"type.googleapis.com/google.rpc.ErrorInfo","reason":"API_KEY_INVALID","domain":"googleapis.com"}]}}'
      )
    );
    genKey2.mockResolvedValueOnce({ text: 'Trả lời từ Key 2' });

    const result = await aiService.generateText('Câu hỏi', { fallbackModels: [], retryDelayMs: 0 });

    expect(result).toBe('Trả lời từ Key 2');
    expect(genKey1).toHaveBeenCalledTimes(1);
    expect(genKey2).toHaveBeenCalledTimes(1);
  });

  it('C9: lỗi 400 INVALID_ARGUMENT khác (không phải key sai) vẫn là lỗi không thử lại', () => {
    expect(
      classifyGeminiError(new Error('{"error":{"code":400,"message":"Invalid JSON payload","status":"INVALID_ARGUMENT"}}'))
    ).toBe('fatal');
  });

  describe('C10: giới hạn thời gian chờ Gemini', () => {
    afterEach(() => {
      vi.useRealTimers();
    });

    it('advisor: Gemini treo ➜ hủy request và báo lỗi timeout sau GEMINI_ADVISOR_TIMEOUT_MS', async () => {
      vi.useFakeTimers();
      const genKey1 = getOrCreateMock(mockGenerateContentByKey, 'key-1-mock');
      let receivedSignal: AbortSignal | undefined;
      genKey1.mockImplementation((request: { config?: { abortSignal?: AbortSignal } }) => {
        receivedSignal = request.config?.abortSignal;
        return new Promise(() => {});
      });

      const promise = aiService.generateText('Câu hỏi', {
        providerScope: 'advisor',
        fallbackModels: [],
        maxRetriesPerModel: 1,
        retryDelayMs: 0
      });
      const assertion = expect(promise).rejects.toThrow(/timeout/i);
      await vi.advanceTimersByTimeAsync(GEMINI_ADVISOR_TIMEOUT_MS);
      await assertion;

      expect(genKey1).toHaveBeenCalledTimes(1);
      expect(receivedSignal?.aborted).toBe(true);
    });

    it('mặc định: Gemini treo ➜ báo lỗi timeout sau GEMINI_REQUEST_TIMEOUT_MS, không chờ mãi', async () => {
      vi.useFakeTimers();
      const genKey1 = getOrCreateMock(mockGenerateContentByKey, 'key-1-mock');
      genKey1.mockImplementation(() => new Promise(() => {}));

      let settled = false;
      const promise = aiService
        .generateText('Câu hỏi', { fallbackModels: [], maxRetriesPerModel: 1, retryDelayMs: 0 })
        .finally(() => {
          settled = true;
        });
      const assertion = expect(promise).rejects.toThrow(/timeout/i);

      await vi.advanceTimersByTimeAsync(GEMINI_ADVISOR_TIMEOUT_MS);
      expect(settled).toBe(false);
      await vi.advanceTimersByTimeAsync(GEMINI_REQUEST_TIMEOUT_MS);
      await assertion;
    });
  });

  it('embedTexts tự động chuyển sang Key #2 khi Key #1 gặp lỗi 429', async () => {
    const embedKey1 = getOrCreateMock(mockEmbedContentByKey, 'key-1-mock');
    const embedKey2 = getOrCreateMock(mockEmbedContentByKey, 'key-2-mock');

    embedKey1.mockRejectedValueOnce(
      new Error('{"error":{"code":429,"message":"Rate limit","status":"RESOURCE_EXHAUSTED"}}')
    );
    embedKey2.mockResolvedValueOnce({
      embeddings: [{ values: [3, 4, 0, 0] }]
    });

    const result = await embedTexts(['Khóa học React'], {
      dimension: 4,
      retryDelayMs: 0
    });

    expect(result.vectors).toEqual([[0.6, 0.8, 0, 0]]);
    expect(embedKey1).toHaveBeenCalledTimes(1);
    expect(embedKey2).toHaveBeenCalledTimes(1);
  });

  it('summarizeLessonMedia ghim 1 key cho trọn vòng đời file và thử lại cả vòng đời bằng Key #2 khi Key #1 gặp 429', async () => {
    const tempFile = path.join(os.tmpdir(), `test-media-failover-${Date.now()}.mp3`);
    await fs.writeFile(tempFile, Buffer.from('fake-audio-content'));

    const uploadKey1 = getOrCreateMock(mockFilesUploadByKey, 'key-1-mock');
    const getKey1 = getOrCreateMock(mockFilesGetByKey, 'key-1-mock');
    const deleteKey1 = getOrCreateMock(mockFilesDeleteByKey, 'key-1-mock');
    const genKey1 = getOrCreateMock(mockGenerateContentByKey, 'key-1-mock');

    const uploadKey2 = getOrCreateMock(mockFilesUploadByKey, 'key-2-mock');
    const getKey2 = getOrCreateMock(mockFilesGetByKey, 'key-2-mock');
    const deleteKey2 = getOrCreateMock(mockFilesDeleteByKey, 'key-2-mock');
    const genKey2 = getOrCreateMock(mockGenerateContentByKey, 'key-2-mock');

    // Key 1 upload thành công nhưng generateContent bị 429 -> phải dọn file ở Key 1 và chạy lại trọn vòng đời ở Key 2
    uploadKey1.mockResolvedValueOnce({
      name: 'files/key1-file',
      uri: 'https://files.example.com/key1-file',
      mimeType: 'audio/mpeg',
      state: FileState.ACTIVE
    });
    getKey1.mockResolvedValueOnce({
      name: 'files/key1-file',
      uri: 'https://files.example.com/key1-file',
      mimeType: 'audio/mpeg',
      state: FileState.ACTIVE
    });
    genKey1.mockRejectedValueOnce(
      new Error('{"error":{"code":429,"message":"Quota exceeded","status":"RESOURCE_EXHAUSTED"}}')
    );
    deleteKey1.mockResolvedValueOnce({});

    // Key 2 chạy trọn vòng đời thành công
    uploadKey2.mockResolvedValueOnce({
      name: 'files/key2-file',
      uri: 'https://files.example.com/key2-file',
      mimeType: 'audio/mpeg',
      state: FileState.ACTIVE
    });
    getKey2.mockResolvedValueOnce({
      name: 'files/key2-file',
      uri: 'https://files.example.com/key2-file',
      mimeType: 'audio/mpeg',
      state: FileState.ACTIVE
    });
    genKey2.mockResolvedValueOnce({
      text: JSON.stringify({
        overview: 'Tóm tắt từ Key 2',
        key_points: ['Ý chính 1'],
        keywords: ['từ khóa'],
        timestamps: [{ time_seconds: 10, label: 'Mở đầu' }],
        transcript: 'Nội dung audio'
      })
    });
    deleteKey2.mockResolvedValueOnce({});

    const res = await lessonSummaryService.processLessonSummary(
      {
        lessonId: 'lesson-123',
        title: 'Bài 1',
        tempFile: {
          filePath: tempFile,
          mimeType: 'audio/mpeg',
          cleanupTempFile: true
        }
      },
      { sleepImpl: async () => {} }
    );

    expect(res.summary_status).toBe('completed');
    expect(res.source_mode).toBe('uploaded_file');
    expect(res.ai_summary?.overview).toBe('Tóm tắt từ Key 2');
    expect(deleteKey1).toHaveBeenCalledWith({ name: 'files/key1-file' });
    expect(uploadKey2).toHaveBeenCalledTimes(1);
    expect(getKey2).toHaveBeenCalledWith({ name: 'files/key2-file' });
    expect(deleteKey2).toHaveBeenCalledWith({ name: 'files/key2-file' });
  });
});
