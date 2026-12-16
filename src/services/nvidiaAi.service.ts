import { env } from '../config/env';

/** Danh sách model dự phòng đang hoạt động trên NVIDIA NIM nếu model chính gặp lỗi / quá tải. */
export const DEFAULT_NVIDIA_QUIZ_FALLBACK_MODELS: readonly string[] = [
  'mistralai/mistral-large-4-1t-a52b'
];

export interface NvidiaCompletionOptions {
  systemInstruction: string;
  prompt: string;
  temperature?: number;
  maxTokens?: number;
  responseFormat?: 'json_object' | 'text';
  primaryModel?: string;
  fallbackModels?: string[];
  timeoutMs?: number;
  fetchImpl?: typeof fetch;
}

export type NvidiaQuizGenerationOptions = NvidiaCompletionOptions;

export interface NvidiaQuizGenerationResult {
  rawText: string;
  modelUsed: string;
}

interface OpenAiChatCompletionResponse {
  choices?: Array<{
    message?: {
      content?: string | null;
    };
  }>;
  error?: {
    message?: string;
  };
}

export function buildNvidiaCandidateModels(
  primaryModel?: string,
  customFallbacks?: string[]
): string[] {
  const candidates = [
    primaryModel || env.nvidiaQuizModel,
    ...(customFallbacks ?? DEFAULT_NVIDIA_QUIZ_FALLBACK_MODELS)
  ];
  const seen = new Set<string>();
  const unique: string[] = [];

  for (const model of candidates) {
    const trimmed = typeof model === 'string' ? model.trim() : '';
    if (!trimmed || seen.has(trimmed)) continue;
    seen.add(trimmed);
    unique.push(trimmed);
  }

  return unique;
}

/**
 * Gọi NVIDIA NIM API (chuẩn OpenAI Chat Completions) cho cả JSON (Quiz/Intent) và text thuần (Advisor).
 * Hỗ trợ thử lần lượt model chính -> model fallback trên NVIDIA NIM với AbortController timeout.
 */
export async function generateCompletionWithNvidia(
  options: NvidiaCompletionOptions
): Promise<NvidiaQuizGenerationResult> {
  const apiKey = (env.nvidiaApiKey || '').trim();
  if (!apiKey) {
    throw new Error('NVIDIA_API_KEY chưa được cấu hình trong biến môi trường (.env).');
  }

  const fetchFn = options.fetchImpl ?? globalThis.fetch;
  if (typeof fetchFn !== 'function') {
    throw new Error('Môi trường Node.js hiện tại không hỗ trợ fetch cho NVIDIA NIM API.');
  }

  const baseUrl = (env.nvidiaBaseUrl || 'https://integrate.api.nvidia.com/v1').replace(/\/+$/, '');
  const endpoint = `${baseUrl}/chat/completions`;
  const timeoutMs = options.timeoutMs ?? env.nvidiaTimeoutMs ?? 45000;
  const maxTokens = options.maxTokens ?? 4096;
  const responseFormat = options.responseFormat ?? 'json_object';
  const candidateModels = buildNvidiaCandidateModels(options.primaryModel, options.fallbackModels);

  let lastError: unknown;

  for (const model of candidateModels) {
    const controller = new AbortController();
    const timer =
      timeoutMs > 0 ? setTimeout(() => controller.abort(), timeoutMs) : null;

    try {
      const requestBody: Record<string, unknown> = {
        model,
        temperature: typeof options.temperature === 'number' ? options.temperature : 0.2,
        max_tokens: maxTokens,
        chat_template_kwargs: { enable_thinking: false },
        messages: [
          ...(options.systemInstruction?.trim()
            ? [{ role: 'system', content: options.systemInstruction }]
            : []),
          { role: 'user', content: options.prompt }
        ]
      };

      if (responseFormat === 'json_object') {
        requestBody.response_format = { type: 'json_object' };
      }

      const response = await fetchFn(endpoint, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify(requestBody),
        signal: controller.signal
      });

      const rawBody = await response.text();
      if (!response.ok) {
        let detail = rawBody.slice(0, 300);
        try {
          const parsedErr = JSON.parse(rawBody) as OpenAiChatCompletionResponse;
          if (parsedErr?.error?.message) {
            detail = parsedErr.error.message;
          }
        } catch {
          // Keep raw snippet
        }
        throw new Error(`NVIDIA NIM (${model}) trả lỗi HTTP ${response.status}: ${detail}`);
      }

      const payload = JSON.parse(rawBody) as OpenAiChatCompletionResponse;
      const content = payload.choices?.[0]?.message?.content?.trim() ?? '';
      if (!content) {
        throw new Error(`NVIDIA NIM (${model}) trả về nội dung rỗng.`);
      }

      return {
        rawText: content,
        modelUsed: model
      };
    } catch (error: unknown) {
      lastError = error;
      console.warn(
        `[nvidiaAiService] Model ${model} thất bại:`,
        error instanceof Error ? error.message : String(error)
      );
    } finally {
      if (timer !== null) {
        clearTimeout(timer);
      }
    }
  }

  const errMsg =
    lastError instanceof Error ? lastError.message : 'Không thể sinh phản hồi từ NVIDIA NIM.';
  throw new Error(errMsg);
}

/**
 * Wrapper tương thích ngược cho luồng sinh JSON trắc nghiệm qua NVIDIA NIM.
 */
export async function generateQuizJsonWithNvidia(
  options: NvidiaQuizGenerationOptions
): Promise<NvidiaQuizGenerationResult> {
  return generateCompletionWithNvidia({
    ...options,
    responseFormat: 'json_object'
  });
}
