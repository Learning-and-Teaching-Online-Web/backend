import fs from 'node:fs/promises';
import dns from 'node:dns/promises';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import {
  PartMediaResolutionLevel,
  type Part,
  type PartListUnion
} from '@google/genai';
import { Prisma } from '@prisma/client';
import { env } from '../config/env';
import { prisma } from '../config/prisma';
import {
  aiService,
  classifyGeminiError,
  formatGeminiErrorMessage,
  getOrderedCandidateApiKeys,
  isGeminiKeyFailoverError,
  LESSON_SUMMARY_SCHEMA,
  markGeminiKeyFailure
} from './ai.service';
import type {
  LessonAiSummaryData,
  LessonSummaryDependencies,
  LessonSummaryGenerationOutput,
  LessonSummarySourceMode,
  LessonSummaryTimestamp,
  LocalTempMediaFile,
  SummarizeLessonInput,
  SummarizeLessonResult,
  VideoChunkWindow,
  YouTubeTranscriptResult
} from '../types/lessonSummary.types';

/** Mặc định mỗi chunk video 20 phút (1200 giây) để tránh vượt ngưỡng 250.000 TPM trên Gemini Free Tier. */
export const DEFAULT_VIDEO_CHUNK_SECONDS = 20 * 60;

/** Giới hạn file tối đa cho Gemini Files API Free Tier (2 GB). */
export const MAX_GEMINI_FILE_BYTES = 2 * 1024 * 1024 * 1024;

const SUMMARY_SYSTEM_INSTRUCTION =
  'Bạn là trợ giảng học thuật xuất sắc. Hãy trích xuất chính xác lời giảng và tóm tắt bài học bằng tiếng Việt rõ ràng, súc tích, đúng thuật ngữ chuyên môn và trả về đúng JSON schema.';

const MIME_BY_EXTENSION: Record<string, string> = {
  '.mp4': 'video/mp4',
  '.mov': 'video/quicktime',
  '.avi': 'video/x-msvideo',
  '.webm': 'video/webm',
  '.mkv': 'video/x-matroska',
  '.mp3': 'audio/mpeg',
  '.wav': 'audio/wav',
  '.m4a': 'audio/mp4',
  '.ogg': 'audio/ogg',
  '.flac': 'audio/flac',
  '.aac': 'audio/aac'
};

interface YouTubeCaptionTrack {
  baseUrl?: string;
  languageCode?: string;
  kind?: string;
}

interface YouTubePlayerResponse {
  playabilityStatus?: {
    status?: string;
    reason?: string;
  };
  videoDetails?: {
    lengthSeconds?: string;
  };
  microformat?: {
    playerMicroformatRenderer?: {
      lengthSeconds?: string;
    };
  };
  captions?: {
    playerCaptionsTracklistRenderer?: {
      captionTracks?: YouTubeCaptionTrack[];
    };
  };
}

interface YouTubeJson3Payload {
  events?: Array<{
    tStartMs?: number;
    segs?: Array<{ utf8?: string }>;
  }>;
}

/**
 * Trích xuất YouTube Video ID (11 ký tự) từ các định dạng URL phổ biến.
 */
export function extractYouTubeVideoId(rawUrl: string): string | null {
  if (!rawUrl || !rawUrl.trim()) return null;

  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    return null;
  }

  const host = parsed.hostname.replace(/^www\./i, '').toLowerCase();
  if (host === 'youtu.be') {
    const id = parsed.pathname.split('/').filter(Boolean)[0] || '';
    return /^[a-zA-Z0-9_-]{11}$/.test(id) ? id : null;
  }

  if (host === 'youtube.com' || host === 'm.youtube.com') {
    const vParam = parsed.searchParams.get('v');
    if (vParam && /^[a-zA-Z0-9_-]{11}$/.test(vParam)) {
      return vParam;
    }

    const segments = parsed.pathname.split('/').filter(Boolean);
    if (
      segments.length >= 2 &&
      (segments[0] === 'embed' || segments[0] === 'shorts' || segments[0] === 'live') &&
      /^[a-zA-Z0-9_-]{11}$/.test(segments[1])
    ) {
      return segments[1];
    }
  }

  return null;
}

/**
 * Quy đổi số giây sang chuỗi mốc thời gian `MM:SS` hoặc `HH:MM:SS`.
 */
export function formatSecondsToTimeLabel(totalSeconds: number): string {
  const safeSeconds = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safeSeconds / 3600);
  const minutes = Math.floor((safeSeconds % 3600) / 60);
  const seconds = safeSeconds % 60;

  const pad = (n: number): string => String(n).padStart(2, '0');
  if (hours > 0) {
    return `${pad(hours)}:${pad(minutes)}:${pad(seconds)}`;
  }
  return `${pad(minutes)}:${pad(seconds)}`;
}

/**
 * Chia tổng thời lượng video thành các đoạn tối đa `chunkDurationSeconds` (mặc định 20 phút).
 */
export function buildVideoChunks(
  durationSeconds: number,
  chunkDurationSeconds = DEFAULT_VIDEO_CHUNK_SECONDS
): VideoChunkWindow[] {
  const safeDuration = Math.max(1, Math.ceil(durationSeconds));
  const safeChunkSize = Math.max(60, Math.floor(chunkDurationSeconds));

  const chunks: VideoChunkWindow[] = [];
  for (let start = 0; start < safeDuration; start += safeChunkSize) {
    const end = Math.min(start + safeChunkSize, safeDuration);
    chunks.push({
      startOffsetSeconds: start,
      endOffsetSeconds: end,
      startOffset: `${start}s`,
      endOffset: `${end}s`,
      label: `${formatSecondsToTimeLabel(start)} - ${formatSecondsToTimeLabel(end)}`
    });
  }

  return chunks;
}

/**
 * Đọc thời lượng video từ trường metadata (VD: "3600s" hoặc số giây).
 */
export function parseDurationSecondsFromMetadata(
  videoMetadata?: Record<string, unknown> | null
): number | null {
  if (!videoMetadata) return null;

  const candidate =
    videoMetadata.videoDuration ??
    videoMetadata.duration ??
    videoMetadata.lengthSeconds;

  if (typeof candidate === 'number' && Number.isFinite(candidate) && candidate > 0) {
    return candidate;
  }

  if (typeof candidate === 'string') {
    const trimmed = candidate.trim();
    const secMatch = trimmed.match(/^(\d+(?:\.\d+)?)s?$/i);
    if (secMatch) {
      const parsed = Number(secMatch[1]);
      return Number.isFinite(parsed) && parsed > 0 ? parsed : null;
    }
  }

  return null;
}

/**
 * Suy đoán MIME type hợp lệ của file video/audio dựa vào phần mở rộng.
 */
export function inferMediaMimeType(filePathOrUrl: string, fallback = 'video/mp4'): string {
  try {
    const cleanPath = filePathOrUrl.split('?')[0].split('#')[0];
    const ext = path.extname(cleanPath).toLowerCase();
    return MIME_BY_EXTENSION[ext] || fallback;
  } catch {
    return fallback;
  }
}

function decodeHtmlEntities(input: string): string {
  return input
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

/**
 * Parse phụ đề YouTube dạng `json3` hoặc XML sang văn bản có mốc thời gian `[MM:SS]`.
 */
export function parseYouTubeCaptionPayload(rawText: string): string | null {
  const trimmed = rawText.trim();
  if (!trimmed) return null;

  if (trimmed.startsWith('{')) {
    try {
      const parsed = JSON.parse(trimmed) as YouTubeJson3Payload;
      const lines = (parsed.events || [])
        .map((event) => {
          const lineText = (event.segs || [])
            .map((seg) => seg.utf8 || '')
            .join('')
            .replace(/\s+/g, ' ')
            .trim();
          if (!lineText) return '';
          const timeLabel = formatSecondsToTimeLabel((event.tStartMs || 0) / 1000);
          return `[${timeLabel}] ${lineText}`;
        })
        .filter(Boolean);
      return lines.length > 0 ? lines.join('\n') : null;
    } catch {
      return null;
    }
  }

  const lines: string[] = [];
  const regex = /<text\b[^>]*\bstart="([^"]+)"[^>]*>([\s\S]*?)<\/text>/gi;
  let match: RegExpExecArray | null = regex.exec(trimmed);
  while (match !== null) {
    const startSec = Number(match[1]);
    const cleanText = decodeHtmlEntities(match[2]).replace(/\s+/g, ' ').trim();
    if (cleanText) {
      const timeLabel = Number.isFinite(startSec) ? formatSecondsToTimeLabel(startSec) : '00:00';
      lines.push(`[${timeLabel}] ${cleanText}`);
    }
    match = regex.exec(trimmed);
  }

  return lines.length > 0 ? lines.join('\n') : null;
}

function extractPlayerResponseFromWatchHtml(html: string): YouTubePlayerResponse | null {
  const marker = 'ytInitialPlayerResponse = ';
  const markerIndex = html.indexOf(marker);
  if (markerIndex === -1) return null;

  const jsonStart = html.indexOf('{', markerIndex + marker.length);
  if (jsonStart === -1) return null;

  let depth = 0;
  let inString = false;
  let escaped = false;

  for (let i = jsonStart; i < html.length; i += 1) {
    const ch = html[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === '\\') {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }

    if (ch === '"') {
      inString = true;
    } else if (ch === '{') {
      depth += 1;
    } else if (ch === '}') {
      depth -= 1;
      if (depth === 0) {
        const jsonSlice = html.slice(jsonStart, i + 1);
        try {
          return JSON.parse(jsonSlice) as YouTubePlayerResponse;
        } catch {
          return null;
        }
      }
    }
  }

  return null;
}

function selectPreferredCaptionTrack(tracks: YouTubeCaptionTrack[]): YouTubeCaptionTrack | null {
  const validTracks = tracks.filter((track) => typeof track.baseUrl === 'string' && track.baseUrl.length > 0);
  if (validTracks.length === 0) return null;

  const findByLang = (prefix: string): YouTubeCaptionTrack | undefined =>
    validTracks.find((t) => (t.languageCode || '').toLowerCase().startsWith(prefix) && t.kind !== 'asr') ||
    validTracks.find((t) => (t.languageCode || '').toLowerCase().startsWith(prefix));

  return findByLang('vi') || findByLang('en') || validTracks[0];
}

/**
 * Thử lấy metadata thời lượng và phụ đề (captions) từ YouTube Public URL để tiết kiệm 100% token video.
 */
export async function fetchYouTubeMetadataAndCaptions(
  youtubeUrl: string,
  fetchImpl: typeof fetch = fetch
): Promise<YouTubeTranscriptResult> {
  const videoId = extractYouTubeVideoId(youtubeUrl);
  if (!videoId) {
    throw new Error('URL YouTube không hợp lệ.');
  }

  const canonicalUrl = `https://www.youtube.com/watch?v=${videoId}`;

  try {
    const watchRes = await fetchImpl(canonicalUrl, {
      headers: {
        'Accept-Language': 'vi-VN,vi;q=0.9,en-US;q=0.8,en;q=0.7'
      },
      signal: AbortSignal.timeout(10_000)
    });

    if (!watchRes.ok) {
      return { videoId, canonicalUrl, transcript: null, durationSeconds: null };
    }

    const html = await watchRes.text();
    const player = extractPlayerResponseFromWatchHtml(html);
    if (!player) {
      return { videoId, canonicalUrl, transcript: null, durationSeconds: null };
    }

    const status = player.playabilityStatus?.status;
    if (status === 'LOGIN_REQUIRED' || status === 'ERROR' || status === 'UNPLAYABLE') {
      return {
        videoId,
        canonicalUrl,
        transcript: null,
        durationSeconds: null,
        isUnavailable: true,
        unavailableReason:
          player.playabilityStatus?.reason ||
          'Video YouTube đang ở chế độ Private hoặc không thể truy cập công khai.'
      };
    }

    const rawLength =
      player.videoDetails?.lengthSeconds ||
      player.microformat?.playerMicroformatRenderer?.lengthSeconds;
    const parsedLength = rawLength ? Number(rawLength) : NaN;
    const durationSeconds = Number.isFinite(parsedLength) && parsedLength > 0 ? parsedLength : null;

    const tracks = player.captions?.playerCaptionsTracklistRenderer?.captionTracks || [];
    const chosenTrack = selectPreferredCaptionTrack(tracks);
    if (!chosenTrack?.baseUrl) {
      return { videoId, canonicalUrl, transcript: null, durationSeconds };
    }

    const captionUrl = new URL(chosenTrack.baseUrl);
    captionUrl.searchParams.set('fmt', 'json3');

    const captionRes = await fetchImpl(captionUrl.toString(), {
      signal: AbortSignal.timeout(10_000)
    });
    if (!captionRes.ok) {
      return { videoId, canonicalUrl, transcript: null, durationSeconds };
    }

    const rawCaption = await captionRes.text();
    const transcript = parseYouTubeCaptionPayload(rawCaption);
    return {
      videoId,
      canonicalUrl,
      transcript,
      durationSeconds,
      languageCode: chosenTrack.languageCode
    };
  } catch {
    return { videoId, canonicalUrl, transcript: null, durationSeconds: null };
  }
}

/**
 * Chuẩn hóa và loại bỏ phần tử rỗng/trùng lặp trong dữ liệu AI trả về.
 */
export function normalizeLessonSummaryOutput(
  raw: LessonSummaryGenerationOutput
): LessonSummaryGenerationOutput {
  const uniqueTrimmed = (items: string[] | undefined): string[] => {
    const seen = new Set<string>();
    const result: string[] = [];
    for (const item of items || []) {
      const cleaned = typeof item === 'string' ? item.trim() : '';
      if (!cleaned || seen.has(cleaned.toLowerCase())) continue;
      seen.add(cleaned.toLowerCase());
      result.push(cleaned);
    }
    return result;
  };

  const timestamps: LessonSummaryTimestamp[] = (raw.timestamps || [])
    .filter(
      (t): t is LessonSummaryTimestamp =>
        Boolean(t) &&
        typeof t.time === 'string' &&
        typeof t.title === 'string' &&
        typeof t.detail === 'string' &&
        t.title.trim().length > 0
    )
    .map((t) => ({
      time: t.time.trim() || '00:00',
      title: t.title.trim(),
      detail: t.detail.trim()
    }));

  const overview = typeof raw.overview === 'string' ? raw.overview.trim() : '';
  const transcript = typeof raw.transcript === 'string' ? raw.transcript.trim() : '';

  if (!overview) {
    throw new Error('AI không tạo được nội dung tóm tắt tổng quan (overview) hợp lệ.');
  }

  return {
    overview,
    key_points: uniqueTrimmed(raw.key_points),
    keywords: uniqueTrimmed(raw.keywords),
    timestamps,
    transcript
  };
}

function toSummaryData(output: LessonSummaryGenerationOutput): LessonAiSummaryData {
  return {
    overview: output.overview,
    key_points: output.key_points,
    keywords: output.keywords,
    timestamps: output.timestamps
  };
}

function buildTextSummaryPrompt(transcript: string, lessonTitle?: string): string {
  const titleLine = lessonTitle?.trim() ? `Tiêu đề bài giảng: "${lessonTitle.trim()}"\n` : '';
  return [
    `${titleLine}Dưới đây là toàn bộ nội dung lời giảng (transcript) trích xuất từ video buổi học.`,
    'Hãy tổng hợp thành JSON chuẩn gồm:',
    '- `overview`: Tóm tắt mạch lạc nội dung cốt lõi của buổi học (3-5 câu).',
    '- `key_points`: Danh sách 4-8 kiến thức trọng tâm, định nghĩa, công thức hoặc quy tắc cần nhớ.',
    '- `keywords`: 3-10 từ khóa chuyên môn quan trọng.',
    '- `timestamps`: Các mốc nội dung chính lấy từ timestamp có trong transcript.',
    '- `transcript`: Biên tập lại cho chuẩn chính tả, dấu câu rõ ràng nhưng giữ nguyên toàn bộ ý giảng và giữ lại các mốc thời gian dạng `[mm:ss]` ở đầu mỗi đoạn giảng chính.',
    '',
    '=== TRANSCRIPT BÀI GIẢNG ===',
    transcript
  ].join('\n');
}

function buildMediaChunkPrompt(lessonTitle?: string, window?: VideoChunkWindow): string {
  const titleLine = lessonTitle?.trim() ? `Bài giảng: "${lessonTitle.trim()}". ` : '';
  const segmentLine = window
    ? `Hãy phân tích riêng đoạn video trong khung giờ ${window.label} (${window.startOffset} đến ${window.endOffset}). `
    : 'Hãy phân tích toàn bộ video/audio bài giảng này. ';

  return [
    `${titleLine}${segmentLine}`,
    'Trích xuất lời giảng thành văn bản (`transcript`) có gắn mốc thời gian `[mm:ss]` ở đầu mỗi đoạn giảng chính (VD: `[01:25] ...`), đồng thời tổng hợp `overview`, `key_points`, `keywords`, và các mốc `timestamps` quan trọng bằng tiếng Việt.'
  ].join('\n');
}

async function summarizeFromTranscriptText(
  transcript: string,
  lessonTitle?: string
): Promise<LessonSummaryGenerationOutput> {
  const { data } = await aiService.generateJson<LessonSummaryGenerationOutput>(
    buildTextSummaryPrompt(transcript, lessonTitle),
    LESSON_SUMMARY_SCHEMA,
    {
      systemInstruction: SUMMARY_SYSTEM_INSTRUCTION,
      temperature: 0.2
    }
  );
  const normalized = normalizeLessonSummaryOutput(data);
  if (!normalized.transcript) {
    normalized.transcript = transcript;
  }
  return normalized;
}

async function mergeChunkSummaries(
  chunkOutputs: Array<{ window: VideoChunkWindow; output: LessonSummaryGenerationOutput }>,
  lessonTitle?: string
): Promise<LessonSummaryGenerationOutput> {
  if (chunkOutputs.length === 1) {
    return chunkOutputs[0].output;
  }

  const combinedTranscript = chunkOutputs
    .map(({ window, output }) => `--- Đoạn ${window.label} ---\n${output.transcript}`)
    .join('\n\n');

  const combinedTimestamps = chunkOutputs.flatMap(({ output }) => output.timestamps);
  const partialNotes = chunkOutputs
    .map(
      ({ window, output }) =>
        `[${window.label}]\nTóm tắt đoạn: ${output.overview}\nÝ chính: ${output.key_points.join('; ')}\nTừ khóa: ${output.keywords.join(', ')}`
    )
    .join('\n\n');

  const synthesisPrompt = [
    lessonTitle?.trim() ? `Tiêu đề bài giảng: "${lessonTitle.trim()}"` : '',
    'Dưới đây là tóm tắt từng đoạn 20 phút của cùng một bài giảng video.',
    'Hãy hợp nhất thành MỘT bản tóm tắt tổng thể mạch lạc nhất (không lặp ý) và giữ trường `transcript` ngắn gọn hoặc nối các ý chính.',
    '',
    partialNotes
  ]
    .filter(Boolean)
    .join('\n');

  const { data } = await aiService.generateJson<LessonSummaryGenerationOutput>(
    synthesisPrompt,
    LESSON_SUMMARY_SCHEMA,
    {
      systemInstruction: SUMMARY_SYSTEM_INSTRUCTION,
      temperature: 0.2
    }
  );

  const normalized = normalizeLessonSummaryOutput({
    ...data,
    timestamps: data.timestamps?.length ? data.timestamps : combinedTimestamps,
    transcript: combinedTranscript
  });
  normalized.transcript = combinedTranscript;
  return normalized;
}

async function analyzeUriWithOptionalChunking(params: {
  fileUri: string;
  mimeType: string;
  lessonTitle?: string;
  durationSeconds?: number | null;
  chunkDurationSeconds?: number;
  pinnedApiKey?: string;
}): Promise<LessonSummaryGenerationOutput> {
  const isAudioOnly = params.mimeType.startsWith('audio/');
  const chunkSize = params.chunkDurationSeconds || DEFAULT_VIDEO_CHUNK_SECONDS;

  if (isAudioOnly) {
    const mediaPart: Part = {
      fileData: {
        fileUri: params.fileUri,
        mimeType: params.mimeType
      }
    };
    const contents: PartListUnion = [
      mediaPart,
      { text: buildMediaChunkPrompt(params.lessonTitle) }
    ];
    const { data } = await aiService.generateJson<LessonSummaryGenerationOutput>(
      contents,
      LESSON_SUMMARY_SCHEMA,
      {
        systemInstruction: SUMMARY_SYSTEM_INSTRUCTION,
        temperature: 0.2,
        pinnedApiKey: params.pinnedApiKey
      }
    );
    return normalizeLessonSummaryOutput(data);
  }

  const duration = params.durationSeconds && params.durationSeconds > 0
    ? params.durationSeconds
    : chunkSize;

  const chunks = buildVideoChunks(duration, chunkSize);
  const chunkResults: Array<{ window: VideoChunkWindow; output: LessonSummaryGenerationOutput }> = [];

  for (const window of chunks) {
    const videoPart: Part = {
      fileData: {
        fileUri: params.fileUri,
        mimeType: params.mimeType
      },
      mediaResolution: {
        level: PartMediaResolutionLevel.MEDIA_RESOLUTION_LOW
      },
      videoMetadata: {
        startOffset: window.startOffset,
        endOffset: window.endOffset
      }
    };

    const contents: PartListUnion = [
      videoPart,
      { text: buildMediaChunkPrompt(params.lessonTitle, window) }
    ];

    const { data } = await aiService.generateJson<LessonSummaryGenerationOutput>(
      contents,
      LESSON_SUMMARY_SCHEMA,
      {
        systemInstruction: SUMMARY_SYSTEM_INSTRUCTION,
        temperature: 0.2,
        pinnedApiKey: params.pinnedApiKey
      }
    );
    chunkResults.push({
      window,
      output: normalizeLessonSummaryOutput(data)
    });
  }

  return await mergeChunkSummaries(chunkResults, params.lessonTitle);
}

type HostLookup = NonNullable<LessonSummaryDependencies['lookupImpl']>;

const defaultHostLookup: HostLookup = async (hostname) => await dns.lookup(hostname, { all: true });

/** Địa chỉ loopback / mạng nội bộ / link-local / multicast / không định tuyến công khai. */
export function isNonPublicIpAddress(address: string): boolean {
  const ip = address.replace(/^\[|\]$/g, '').toLowerCase();
  const mapped = ip.match(/^::ffff:(\d+\.\d+\.\d+\.\d+)$/);
  if (mapped) return isNonPublicIpAddress(mapped[1]);

  if (net.isIPv4(ip)) {
    const [a, b] = ip.split('.').map(Number);
    return (
      a === 0 || a === 10 || a === 127 || a >= 224 ||
      (a === 100 && b >= 64 && b <= 127) ||
      (a === 169 && b === 254) ||
      (a === 172 && b >= 16 && b <= 31) ||
      (a === 192 && b === 168) ||
      (a === 192 && b === 0) ||
      (a === 198 && (b === 18 || b === 19))
    );
  }
  if (net.isIPv6(ip)) {
    return (
      ip === '::' || ip === '::1' ||
      /^f[cd][0-9a-f]{2}:/.test(ip) ||      // fc00::/7 (mạng riêng)
      /^fe[89ab][0-9a-f]:/.test(ip) ||      // fe80::/10 (link-local)
      ip.startsWith('ff')                    // multicast
    );
  }
  return true;
}

/**
 * Chặn SSRF: link video do gia sư nhập chỉ được trỏ tới máy chủ công khai qua http/https
 * (không cho máy chủ tự gọi vào localhost, mạng nội bộ hay dịch vụ metadata của cloud).
 */
export async function assertPublicMediaUrl(rawUrl: string, lookupImpl: HostLookup = defaultHostLookup): Promise<URL> {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    throw new Error('Đường dẫn video không hợp lệ.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Đường dẫn video chỉ hỗ trợ http hoặc https.');
  }
  const hostname = parsed.hostname.replace(/^\[|\]$/g, '');
  const addresses = net.isIP(hostname) ? [{ address: hostname, family: net.isIP(hostname) }] : await lookupImpl(hostname);
  if (addresses.length === 0 || addresses.some((entry) => isNonPublicIpAddress(entry.address))) {
    throw new Error('Đường dẫn video trỏ tới địa chỉ nội bộ, không được phép tải về.');
  }
  return parsed;
}

const MAX_MEDIA_REDIRECTS = 5;

async function downloadRemoteMediaToTemp(
  remoteUrl: string,
  fetchImpl: typeof fetch = fetch,
  lookupImpl: HostLookup = defaultHostLookup
): Promise<LocalTempMediaFile> {
  // Tự theo dõi chuyển hướng để kiểm tra từng đích (tránh link công khai chuyển hướng vào mạng nội bộ)
  let currentUrl = (await assertPublicMediaUrl(remoteUrl, lookupImpl)).toString();
  let response: Response | null = null;
  for (let hop = 0; hop <= MAX_MEDIA_REDIRECTS; hop += 1) {
    const hopResponse = await fetchImpl(currentUrl, {
      signal: AbortSignal.timeout(60_000),
      redirect: 'manual'
    });
    const location = hopResponse.headers.get('location');
    if (hopResponse.status >= 300 && hopResponse.status < 400 && location) {
      if (hop === MAX_MEDIA_REDIRECTS) {
        throw new Error('Đường dẫn video chuyển hướng quá nhiều lần.');
      }
      currentUrl = (await assertPublicMediaUrl(new URL(location, currentUrl).toString(), lookupImpl)).toString();
      continue;
    }
    response = hopResponse;
    break;
  }
  if (!response) {
    throw new Error('Đường dẫn video chuyển hướng quá nhiều lần.');
  }

  if (!response.ok) {
    throw new Error(
      `Không thể tải tệp video từ đường dẫn (${response.status}). Nếu đây là YouTube Unlisted/Private hoặc link yêu cầu đăng nhập, vui lòng đính kèm file video/audio trực tiếp.`
    );
  }

  const contentLength = Number(response.headers.get('content-length') || 0);
  if (contentLength > MAX_GEMINI_FILE_BYTES) {
    throw new Error('Dung lượng video vượt quá giới hạn tối đa 2 GB của Gemini Files API.');
  }

  const contentType = response.headers.get('content-type')?.split(';')[0]?.trim() || '';
  if (contentType.includes('text/html')) {
    throw new Error(
      'Đường dẫn trả về trang web HTML thay vì tệp video/audio trực tiếp. Nếu đây là link Google Drive/YouTube Unlisted, vui lòng đính kèm file trực tiếp để AI phân tích.'
    );
  }

  const mimeType =
    contentType.startsWith('video/') || contentType.startsWith('audio/')
      ? contentType
      : inferMediaMimeType(remoteUrl, 'video/mp4');

  const ext = path.extname(remoteUrl.split('?')[0]) || (mimeType.startsWith('audio/') ? '.mp3' : '.mp4');
  const tempFilePath = path.join(
    os.tmpdir(),
    `lesson-ai-${Date.now()}-${Math.random().toString(36).slice(2, 8)}${ext}`
  );

  // Ghi thẳng ra file theo từng đoạn (trước đây nạp cả video tới 2 GB vào RAM ➜ có thể làm sập server)
  let totalBytes = 0;
  const fileHandle = await fs.open(tempFilePath, 'w');
  try {
    if (response.body) {
      for await (const chunk of response.body as unknown as AsyncIterable<Uint8Array>) {
        totalBytes += chunk.byteLength;
        if (totalBytes > MAX_GEMINI_FILE_BYTES) {
          throw new Error('Dung lượng video vượt quá giới hạn tối đa 2 GB của Gemini Files API.');
        }
        await fileHandle.write(chunk);
      }
    }
    if (totalBytes === 0) {
      throw new Error('Tệp video tải về bị rỗng.');
    }
  } catch (error) {
    await fileHandle.close().catch(() => undefined);
    await fs.unlink(tempFilePath).catch(() => undefined);
    throw error;
  }
  await fileHandle.close();
  return {
    filePath: tempFilePath,
    mimeType,
    displayName: path.basename(tempFilePath),
    cleanupTempFile: true
  };
}

async function summarizeViaGeminiFilesApi(
  mediaFile: LocalTempMediaFile,
  options: {
    lessonTitle?: string;
    durationSeconds?: number;
    chunkDurationSeconds?: number;
    sleepImpl?: (ms: number) => Promise<void>;
  }
): Promise<LessonSummaryGenerationOutput> {
  const shouldDeleteLocalTemp = mediaFile.cleanupTempFile !== false;

  try {
    const stat = await fs.stat(mediaFile.filePath);
    if (stat.size > MAX_GEMINI_FILE_BYTES) {
      throw new Error('Dung lượng tệp vượt quá giới hạn tối đa 2 GB của Gemini Files API.');
    }

    const candidateKeys = getOrderedCandidateApiKeys();
    let lastFailoverError: unknown = null;

    for (let index = 0; index < candidateKeys.length; index += 1) {
      const apiKey = candidateKeys[index];
      let uploadedFileName: string | undefined;

      try {
        const uploaded = await aiService.uploadMediaFile(
          mediaFile.filePath,
          mediaFile.mimeType || inferMediaMimeType(mediaFile.filePath),
          mediaFile.displayName || path.basename(mediaFile.filePath),
          apiKey
        );

        uploadedFileName = uploaded.name;
        const activeFile = uploaded.name
          ? await aiService.waitForMediaFileActive(uploaded.name, {
              sleepImpl: options.sleepImpl,
              apiKey
            })
          : uploaded;

        const fileUri = activeFile.uri || uploaded.uri;
        if (!fileUri) {
          throw new Error('Gemini Files API không trả về URI hợp lệ cho tệp đã tải lên.');
        }

        const detectedDuration =
          options.durationSeconds ??
          parseDurationSecondsFromMetadata(activeFile.videoMetadata || uploaded.videoMetadata);

        return await analyzeUriWithOptionalChunking({
          fileUri,
          mimeType: activeFile.mimeType || mediaFile.mimeType,
          lessonTitle: options.lessonTitle,
          durationSeconds: detectedDuration,
          chunkDurationSeconds: options.chunkDurationSeconds,
          pinnedApiKey: apiKey
        });
      } catch (err: unknown) {
        if (isGeminiKeyFailoverError(err)) {
          const kind = classifyGeminiError(err);
          markGeminiKeyFailure(apiKey, kind === 'auth_failover' ? 'auth' : 'quota');
          lastFailoverError = err;
          if (index < candidateKeys.length - 1) {
            continue;
          }
          throw new Error(formatGeminiErrorMessage(err));
        }
        throw err;
      } finally {
        if (uploadedFileName) {
          try {
            await aiService.deleteMediaFile(uploadedFileName, apiKey);
          } catch (cleanupErr) {
            console.warn('[lessonSummaryService] Không thể xóa file trên Gemini Files API:', cleanupErr);
          }
        }
      }
    }

    throw new Error(formatGeminiErrorMessage(lastFailoverError));
  } finally {
    if (shouldDeleteLocalTemp) {
      try {
        await fs.unlink(mediaFile.filePath);
      } catch (fsErr) {
        if ((fsErr as NodeJS.ErrnoException).code !== 'ENOENT') {
          console.warn('[lessonSummaryService] Không thể xóa file tạm:', fsErr);
        }
      }
    }
  }
}

class SupersededSummaryJobError extends Error {
  constructor() {
    super('Bài học đã được cập nhật (đổi video, sửa tay hoặc tạo lại tóm tắt) trong lúc AI đang chạy nên kết quả này không được lưu.');
    this.name = 'SupersededSummaryJobError';
  }
}

function buildActiveSummaryJobWhere(lessonId: string, expectedVideoUrl?: string): Prisma.CourseLessonWhereInput {
  return {
    lesson_id: lessonId,
    summary_status: 'processing',
    ...(typeof expectedVideoUrl === 'string' ? { video_url: expectedVideoUrl } : {})
  };
}

export const INTERRUPTED_SUMMARY_MESSAGE =
  'Tiến trình tóm tắt AI bị gián đoạn do máy chủ khởi động lại. Vui lòng bấm tạo lại tóm tắt.';

/**
 * Tiến trình tóm tắt chạy nền trong bộ nhớ của server: khi server khởi động lại, mọi bài đang "processing"
 * không còn ai xử lý ➜ chuyển sang "failed" để gia sư bấm tạo lại được (trước đây kẹt "đang xử lý" vĩnh viễn).
 * Gọi 1 lần khi server khởi động.
 */
export async function recoverInterruptedLessonSummaries(): Promise<number> {
  const result = await prisma.courseLesson.updateMany({
    where: { summary_status: 'processing' },
    data: {
      summary_status: 'failed',
      summary_error: INTERRUPTED_SUMMARY_MESSAGE,
      summary_updated_at: new Date()
    }
  });
  return result.count;
}

export const lessonSummaryService = {
  extractYouTubeVideoId,
  buildVideoChunks,
  parseYouTubeCaptionPayload,
  fetchYouTubeMetadataAndCaptions,
  normalizeLessonSummaryOutput,

  /**
   * Thực thi pipeline trích xuất văn bản & tóm tắt AI cho một CourseLesson,
   * tự động cập nhật `summary_status` (`completed` / `failed`) trong DB và dọn dẹp tệp tạm.
   */
  async processLessonSummary(
    input: SummarizeLessonInput,
    deps?: LessonSummaryDependencies
  ): Promise<SummarizeLessonResult> {
    const fetchImpl = deps?.fetchImpl || fetch;
    const lessonId = input.lessonId?.trim();
    if (!lessonId) {
      throw new Error('lessonId là bắt buộc khi chạy tóm tắt bài giảng.');
    }

    let sourceMode: LessonSummarySourceMode = 'failed';
    let generatedOutput: LessonSummaryGenerationOutput | null = null;

    try {
      if (input.tempFile) {
        sourceMode = 'uploaded_file';
        generatedOutput = await summarizeViaGeminiFilesApi(input.tempFile, {
          lessonTitle: input.title,
          durationSeconds: input.durationSeconds,
          chunkDurationSeconds: input.chunkDurationSeconds,
          sleepImpl: deps?.sleepImpl
        });
      } else if (input.videoUrl?.trim()) {
        const videoUrl = input.videoUrl.trim();
        const youtubeId = extractYouTubeVideoId(videoUrl);

        if (youtubeId) {
          const ytMeta = await fetchYouTubeMetadataAndCaptions(videoUrl, fetchImpl);
          if (ytMeta.isUnavailable) {
            throw new Error(
              `${ytMeta.unavailableReason || 'Không thể truy cập video YouTube này.'} Vui lòng tải file video/audio trực tiếp để AI phân tích.`
            );
          }

          if (ytMeta.transcript) {
            sourceMode = 'youtube_captions';
            generatedOutput = await summarizeFromTranscriptText(ytMeta.transcript, input.title);
          } else {
            sourceMode = 'youtube_video';
            generatedOutput = await analyzeUriWithOptionalChunking({
              fileUri: ytMeta.canonicalUrl,
              mimeType: 'video/mp4',
              lessonTitle: input.title,
              durationSeconds: input.durationSeconds ?? ytMeta.durationSeconds,
              chunkDurationSeconds: input.chunkDurationSeconds
            });
          }
        } else {
          sourceMode = 'remote_video_url';
          const downloadedTemp = await downloadRemoteMediaToTemp(videoUrl, fetchImpl, deps?.lookupImpl);
          generatedOutput = await summarizeViaGeminiFilesApi(downloadedTemp, {
            lessonTitle: input.title,
            durationSeconds: input.durationSeconds,
            chunkDurationSeconds: input.chunkDurationSeconds,
            sleepImpl: deps?.sleepImpl
          });
        }
      } else {
        throw new Error('Cần cung cấp videoUrl hoặc tệp media tạm để tóm tắt bài giảng.');
      }

      const aiSummary = toSummaryData(generatedOutput);
      const updatedAt = new Date();

      // Chỉ lưu nếu yêu cầu tóm tắt này vẫn còn hiệu lực: bài học vẫn đang "processing" và chưa đổi video.
      // (Nếu gia sư đã sửa tay bản tóm tắt / đổi video trong lúc AI chạy thì bỏ kết quả cũ, không ghi đè.)
      const saved = await prisma.courseLesson.updateMany({
        where: buildActiveSummaryJobWhere(lessonId, input.expectedVideoUrl),
        data: {
          summary_status: 'completed',
          ai_summary: aiSummary as unknown as Prisma.InputJsonValue,
          transcript: generatedOutput.transcript || null,
          summary_error: null,
          summary_model: env.geminiModel,
          summary_updated_at: updatedAt,
          updated_at: updatedAt
        }
      });
      if (saved.count === 0) {
        throw new SupersededSummaryJobError();
      }

      return {
        lesson_id: lessonId,
        summary_status: 'completed',
        ai_summary: aiSummary,
        transcript: generatedOutput.transcript || null,
        summary_model: env.geminiModel,
        summary_error: null,
        summary_updated_at: updatedAt,
        source_mode: sourceMode
      };
    } catch (error: unknown) {
      const errorMessage =
        error instanceof Error ? error.message : 'Lỗi không xác định khi tạo tóm tắt AI cho bài học.';
      const updatedAt = new Date();

      if (error instanceof SupersededSummaryJobError) {
        console.warn(`[lessonSummaryService] Bỏ kết quả tóm tắt cũ của bài ${lessonId}: ${errorMessage}`);
        return {
          lesson_id: lessonId,
          summary_status: 'failed',
          ai_summary: null,
          transcript: null,
          summary_model: null,
          summary_error: errorMessage,
          summary_updated_at: updatedAt,
          source_mode: 'failed'
        };
      }

      try {
        await prisma.courseLesson.updateMany({
          where: buildActiveSummaryJobWhere(lessonId, input.expectedVideoUrl),
          data: {
            summary_status: 'failed',
            summary_error: errorMessage,
            summary_updated_at: updatedAt,
            updated_at: updatedAt
          }
        });
      } catch (dbErr) {
        console.error('[lessonSummaryService] Không thể lưu trạng thái failed vào DB:', dbErr);
      }

      return {
        lesson_id: lessonId,
        summary_status: 'failed',
        ai_summary: null,
        transcript: null,
        summary_model: null,
        summary_error: errorMessage,
        summary_updated_at: updatedAt,
        source_mode: 'failed'
      };
    }
  }
};
