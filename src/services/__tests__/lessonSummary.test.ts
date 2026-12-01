import fs from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import { FileState, PartMediaResolutionLevel } from '@google/genai';
import { describe, it, expect, vi, beforeEach } from 'vitest';

const {
  mockGenerateContent,
  mockFilesUpload,
  mockFilesGet,
  mockFilesDelete,
  mockCourseLessonUpdate
} = vi.hoisted(() => ({
  mockGenerateContent: vi.fn(),
  mockFilesUpload: vi.fn(),
  mockFilesGet: vi.fn(),
  mockFilesDelete: vi.fn(),
  mockCourseLessonUpdate: vi.fn()
}));

vi.mock('@google/genai', async () => {
  const actual = await vi.importActual<typeof import('@google/genai')>('@google/genai');
  return {
    ...actual,
    GoogleGenAI: vi.fn().mockImplementation(function () {
      return {
        models: {
          generateContent: mockGenerateContent
        },
        files: {
          upload: mockFilesUpload,
          get: mockFilesGet,
          delete: mockFilesDelete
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

vi.mock('../../config/prisma', () => ({
  prisma: {
    courseLesson: {
      update: mockCourseLessonUpdate
    }
  }
}));

import { resetGeminiClientCache, LESSON_SUMMARY_SCHEMA } from '../ai.service';
import {
  lessonSummaryService,
  extractYouTubeVideoId,
  buildVideoChunks,
  parseYouTubeCaptionPayload
} from '../lessonSummary.service';

const SAMPLE_OUTPUT = {
  overview: 'Buổi học giới thiệu về đạo hàm và ứng dụng khảo sát hàm số.',
  key_points: ['Định nghĩa đạo hàm tại một điểm', 'Quy tắc tính đạo hàm hàm hợp'],
  keywords: ['đạo hàm', 'hàm hợp', 'tiếp tuyến'],
  timestamps: [
    {
      time: '00:00',
      title: 'Khái niệm đạo hàm',
      detail: 'Giới thiệu ý nghĩa hình học của đạo hàm.'
    }
  ],
  transcript: '[00:00] Hôm nay chúng ta học về đạo hàm...'
};

function createMockFetchResponse(body: string, status = 200, contentType = 'text/html'): Response {
  return new Response(body, {
    status,
    headers: { 'content-type': contentType }
  });
}

describe('lessonSummaryService [BE-SUM-01]', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    resetGeminiClientCache();
    mockCourseLessonUpdate.mockResolvedValue({});
    mockFilesDelete.mockResolvedValue({ id: 'mock-deleted' });
  });

  it('Định nghĩa LESSON_SUMMARY_SCHEMA đầy đủ các trường bắt buộc', () => {
    expect(LESSON_SUMMARY_SCHEMA.required).toEqual([
      'overview',
      'key_points',
      'keywords',
      'timestamps',
      'transcript'
    ]);
    expect(LESSON_SUMMARY_SCHEMA.properties).toHaveProperty('overview');
    expect(LESSON_SUMMARY_SCHEMA.properties).toHaveProperty('key_points');
    expect(LESSON_SUMMARY_SCHEMA.properties).toHaveProperty('keywords');
    expect(LESSON_SUMMARY_SCHEMA.properties).toHaveProperty('timestamps');
    expect(LESSON_SUMMARY_SCHEMA.properties).toHaveProperty('transcript');
  });

  it('Helper extractYouTubeVideoId, buildVideoChunks & parseYouTubeCaptionPayload hoạt động chính xác', () => {
    expect(extractYouTubeVideoId('https://www.youtube.com/watch?v=dQw4w9WgXcQ&t=30s')).toBe(
      'dQw4w9WgXcQ'
    );
    expect(extractYouTubeVideoId('https://youtu.be/dQw4w9WgXcQ?si=abc')).toBe('dQw4w9WgXcQ');
    expect(extractYouTubeVideoId('https://example.com/lecture.mp4')).toBeNull();

    // 45 phút = 2700s -> 3 đoạn: 0-1200s, 1200-2400s, 2400-2700s
    const chunks = buildVideoChunks(2700, 1200);
    expect(chunks).toHaveLength(3);
    expect(chunks[0]).toMatchObject({ startOffset: '0s', endOffset: '1200s', label: '00:00 - 20:00' });
    expect(chunks[1]).toMatchObject({ startOffset: '1200s', endOffset: '2400s', label: '20:00 - 40:00' });
    expect(chunks[2]).toMatchObject({ startOffset: '2400s', endOffset: '2700s', label: '40:00 - 45:00' });

    const parsedJson3 = parseYouTubeCaptionPayload(
      JSON.stringify({
        events: [
          { tStartMs: 5000, segs: [{ utf8: 'Xin chào các em' }] },
          { tStartMs: 65000, segs: [{ utf8: 'Hôm nay học đạo hàm' }] }
        ]
      })
    );
    expect(parsedJson3).toBe('[00:05] Xin chào các em\n[01:05] Hôm nay học đạo hàm');
  });

  it('YouTube Public có phụ đề: ưu tiên trích captions (0 token video) và lưu summary_status = completed', async () => {
    const watchHtml = `
      <html><script>var ytInitialPlayerResponse = ${JSON.stringify({
        playabilityStatus: { status: 'OK' },
        videoDetails: { lengthSeconds: '900' },
        captions: {
          playerCaptionsTracklistRenderer: {
            captionTracks: [
              { languageCode: 'vi', baseUrl: 'https://www.youtube.com/api/timedtext?v=abc12345678' }
            ]
          }
        }
      })};</script></html>
    `;
    const captionsJson = JSON.stringify({
      events: [{ tStartMs: 0, segs: [{ utf8: 'Chào mừng đến bài học Đạo hàm' }] }]
    });

    const mockFetch = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      if (url.includes('youtube.com/watch')) {
        return createMockFetchResponse(watchHtml);
      }
      return createMockFetchResponse(captionsJson, 200, 'application/json');
    }) as unknown as typeof fetch;

    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify(SAMPLE_OUTPUT)
    });

    const result = await lessonSummaryService.processLessonSummary(
      {
        lessonId: 'lesson-yt-cap-1',
        title: 'Bài 1: Đạo hàm cơ bản',
        videoUrl: 'https://www.youtube.com/watch?v=abc12345678'
      },
      { fetchImpl: mockFetch }
    );

    expect(result.summary_status).toBe('completed');
    expect(result.source_mode).toBe('youtube_captions');
    expect(result.ai_summary).toEqual({
      overview: SAMPLE_OUTPUT.overview,
      key_points: SAMPLE_OUTPUT.key_points,
      keywords: SAMPLE_OUTPUT.keywords,
      timestamps: SAMPLE_OUTPUT.timestamps
    });
    expect(mockFilesUpload).not.toHaveBeenCalled();
    expect(mockGenerateContent).toHaveBeenCalledTimes(1);
    expect(mockCourseLessonUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lesson_id: 'lesson-yt-cap-1' },
        data: expect.objectContaining({
          summary_status: 'completed',
          summary_error: null,
          summary_model: 'gemini-2.5-flash'
        })
      })
    );
  });

  it('YouTube Public không có phụ đề (45 phút): chia chunk 20 phút với videoMetadata & MEDIA_RESOLUTION_LOW rồi hợp nhất', async () => {
    const watchHtml = `
      <html><script>var ytInitialPlayerResponse = ${JSON.stringify({
        playabilityStatus: { status: 'OK' },
        videoDetails: { lengthSeconds: '2700' }
      })};</script></html>
    `;

    const mockFetch = vi.fn(async () => createMockFetchResponse(watchHtml)) as unknown as typeof fetch;

    // 3 chunks + 1 synthesis call = 4 calls
    mockGenerateContent
      .mockResolvedValueOnce({
        text: JSON.stringify({
          ...SAMPLE_OUTPUT,
          overview: 'Phần 1',
          transcript: 'Nội dung đoạn 1'
        })
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          ...SAMPLE_OUTPUT,
          overview: 'Phần 2',
          transcript: 'Nội dung đoạn 2'
        })
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          ...SAMPLE_OUTPUT,
          overview: 'Phần 3',
          transcript: 'Nội dung đoạn 3'
        })
      })
      .mockResolvedValueOnce({
        text: JSON.stringify({
          ...SAMPLE_OUTPUT,
          overview: 'Tổng hợp toàn bộ bài giảng 45 phút'
        })
      });

    const result = await lessonSummaryService.processLessonSummary(
      {
        lessonId: 'lesson-yt-chunk-1',
        title: 'Bài 2: Tích phân 45 phút',
        videoUrl: 'https://youtu.be/abc12345678'
      },
      { fetchImpl: mockFetch }
    );

    expect(result.summary_status).toBe('completed');
    expect(result.source_mode).toBe('youtube_video');
    expect(result.ai_summary?.overview).toBe('Tổng hợp toàn bộ bài giảng 45 phút');
    expect(result.transcript).toContain('--- Đoạn 00:00 - 20:00 ---');
    expect(result.transcript).toContain('--- Đoạn 40:00 - 45:00 ---');
    expect(mockGenerateContent).toHaveBeenCalledTimes(4);

    const firstChunkCall = mockGenerateContent.mock.calls[0][0];
    expect(firstChunkCall.contents[0]).toMatchObject({
      fileData: {
        fileUri: 'https://www.youtube.com/watch?v=abc12345678',
        mimeType: 'video/mp4'
      },
      mediaResolution: {
        level: PartMediaResolutionLevel.MEDIA_RESOLUTION_LOW
      },
      videoMetadata: {
        startOffset: '0s',
        endOffset: '1200s'
      }
    });
  });

  it('Upload file tạm qua Gemini Files API: phân tích xong xóa cả file trên Gemini lẫn file tạm trong finally', async () => {
    const tempFilePath = path.join(os.tmpdir(), `test-lesson-upload-${Date.now()}.mp4`);
    await fs.writeFile(tempFilePath, Buffer.from('mock-mp4-binary-content'));

    mockFilesUpload.mockResolvedValue({
      name: 'files/mock-video-123',
      uri: 'https://generativelanguage.googleapis.com/v1beta/files/mock-video-123',
      mimeType: 'video/mp4',
      state: FileState.PROCESSING
    });
    mockFilesGet.mockResolvedValue({
      name: 'files/mock-video-123',
      uri: 'https://generativelanguage.googleapis.com/v1beta/files/mock-video-123',
      mimeType: 'video/mp4',
      state: FileState.ACTIVE,
      videoMetadata: { videoDuration: '600s' }
    });
    mockGenerateContent.mockResolvedValue({
      text: JSON.stringify(SAMPLE_OUTPUT)
    });

    const result = await lessonSummaryService.processLessonSummary(
      {
        lessonId: 'lesson-upload-1',
        title: 'Bài 3: Upload trực tiếp',
        tempFile: {
          filePath: tempFilePath,
          mimeType: 'video/mp4',
          cleanupTempFile: true
        }
      },
      { sleepImpl: async () => {} }
    );

    expect(result.summary_status).toBe('completed');
    expect(result.source_mode).toBe('uploaded_file');
    expect(mockFilesUpload).toHaveBeenCalledTimes(1);
    expect(mockFilesGet).toHaveBeenCalledWith({ name: 'files/mock-video-123' });
    expect(mockFilesDelete).toHaveBeenCalledWith({ name: 'files/mock-video-123' });

    // Đảm bảo file tạm trên ổ đĩa đã bị xóa sạch
    await expect(fs.stat(tempFilePath)).rejects.toThrow();
  });

  it('Khi Gemini lỗi: vẫn cleanup file trên Gemini + file tạm trong finally và lưu summary_status = failed', async () => {
    const tempFilePath = path.join(os.tmpdir(), `test-lesson-fail-${Date.now()}.mp4`);
    await fs.writeFile(tempFilePath, Buffer.from('mock-broken-video'));

    mockFilesUpload.mockResolvedValue({
      name: 'files/mock-broken-999',
      uri: 'https://generativelanguage.googleapis.com/v1beta/files/mock-broken-999',
      mimeType: 'video/mp4',
      state: FileState.ACTIVE
    });
    mockFilesGet.mockResolvedValue({
      name: 'files/mock-broken-999',
      uri: 'https://generativelanguage.googleapis.com/v1beta/files/mock-broken-999',
      mimeType: 'video/mp4',
      state: FileState.ACTIVE
    });
    mockGenerateContent.mockRejectedValue(new Error('429 Quota Exceeded'));

    const result = await lessonSummaryService.processLessonSummary(
      {
        lessonId: 'lesson-fail-1',
        title: 'Bài lỗi',
        tempFile: {
          filePath: tempFilePath,
          mimeType: 'video/mp4',
          cleanupTempFile: true
        }
      },
      { sleepImpl: async () => {} }
    );

    expect(result.summary_status).toBe('failed');
    expect(result.source_mode).toBe('failed');
    expect(result.summary_error).toContain('429 Quota Exceeded');
    expect(mockFilesDelete).toHaveBeenCalledWith({ name: 'files/mock-broken-999' });
    await expect(fs.stat(tempFilePath)).rejects.toThrow();

    expect(mockCourseLessonUpdate).toHaveBeenCalledWith(
      expect.objectContaining({
        where: { lesson_id: 'lesson-fail-1' },
        data: expect.objectContaining({
          summary_status: 'failed',
          summary_error: expect.stringContaining('429 Quota Exceeded')
        })
      })
    );
  });

  it('Video YouTube Private/Unavailable: cập nhật summary_status = failed kèm hướng dẫn tải file', async () => {
    const privateHtml = `
      <html><script>var ytInitialPlayerResponse = ${JSON.stringify({
        playabilityStatus: {
          status: 'LOGIN_REQUIRED',
          reason: 'This video is private'
        }
      })};</script></html>
    `;
    const mockFetch = vi.fn(async () => createMockFetchResponse(privateHtml)) as unknown as typeof fetch;

    const result = await lessonSummaryService.processLessonSummary(
      {
        lessonId: 'lesson-private-1',
        videoUrl: 'https://www.youtube.com/watch?v=priv1234567'
      },
      { fetchImpl: mockFetch }
    );

    expect(result.summary_status).toBe('failed');
    expect(result.summary_error).toContain('This video is private');
    expect(mockGenerateContent).not.toHaveBeenCalled();
  });
});
