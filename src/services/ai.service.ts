import { GoogleGenAI, Type, type GenerateContentConfig, type Schema } from '@google/genai';
import { env } from '../config/env';
import type {
  AiGenerationOptions,
  GeneratedQuizPayload,
  GenerateQuizPromptParams
} from '../types/ai.types';

let cachedClient: GoogleGenAI | null = null;
let cachedApiKey = '';

/**
 * Schema chuẩn dùng để ép Gemini trả về JSON đề thi trắc nghiệm có cấu trúc cố định.
 */
export const QUIZ_RESPONSE_SCHEMA: Schema = {
  type: Type.OBJECT,
  properties: {
    title: {
      type: Type.STRING,
      description: 'Tiêu đề ngắn gọn của bài kiểm tra trắc nghiệm'
    },
    questions: {
      type: Type.ARRAY,
      description: 'Danh sách câu hỏi trắc nghiệm',
      items: {
        type: Type.OBJECT,
        properties: {
          question_text: {
            type: Type.STRING,
            description: 'Nội dung câu hỏi rõ ràng bằng tiếng Việt'
          },
          explanation: {
            type: Type.STRING,
            description: 'Giải thích ngắn gọn vì sao đáp án đúng là chính xác'
          },
          options: {
            type: Type.ARRAY,
            description: 'Danh sách đúng 4 phương án trả lời (chỉ có 1 phương án is_correct = true)',
            items: {
              type: Type.OBJECT,
              properties: {
                content: {
                  type: Type.STRING,
                  description: 'Nội dung phương án trả lời'
                },
                is_correct: {
                  type: Type.BOOLEAN,
                  description: 'true nếu là đáp án đúng, false nếu là đáp án sai'
                }
              },
              required: ['content', 'is_correct']
            }
          }
        },
        required: ['question_text', 'explanation', 'options']
      }
    }
  },
  required: ['title', 'questions']
};

/**
 * Khởi tạo lazy Gemini client từ GEMINI_API_KEY trong biến môi trường.
 */
export function getGeminiClient(): GoogleGenAI {
  const apiKey = env.geminiApiKey.trim();
  if (!apiKey) {
    throw new Error('GEMINI_API_KEY chưa được cấu hình trong biến môi trường (.env).');
  }

  if (!cachedClient || cachedApiKey !== apiKey) {
    cachedClient = new GoogleGenAI({ apiKey });
    cachedApiKey = apiKey;
  }

  return cachedClient;
}

/**
 * Xóa cache client (chủ yếu dùng cho kiểm thử khi thay đổi env).
 */
export function resetGeminiClientCache(): void {
  cachedClient = null;
  cachedApiKey = '';
}

function buildConfig(
  options?: AiGenerationOptions,
  extra?: Partial<GenerateContentConfig>
): GenerateContentConfig {
  const config: GenerateContentConfig = {
    ...extra
  };

  if (options?.systemInstruction) {
    config.systemInstruction = options.systemInstruction;
  }
  if (typeof options?.temperature === 'number') {
    config.temperature = options.temperature;
  }

  return config;
}

/**
 * Làm sạch chuỗi markdown (ví dụ ```json ... ```) và parse JSON đề thi từ AI một cách an toàn.
 * Ném lỗi có kiểm soát nếu dữ liệu đầu vào rỗng, JSON bị cắt cụt, hoặc thiếu cấu trúc `questions`.
 */
export function parseQuizAiResponse(rawText: string): GeneratedQuizPayload {
  if (typeof rawText !== 'string' || rawText.trim().length === 0) {
    throw new Error('[parseQuizAiResponse] Dữ liệu đầu vào từ AI rỗng hoặc không hợp lệ');
  }

  // Bước 1: Làm sạch markdown code block wrapper (```json ... ``` hoặc ``` ... ```)
  const cleaned = rawText
    .trim()
    .replace(/^```(?:json)?\s*/i, '')
    .replace(/\s*```\s*$/i, '')
    .trim();

  // Bước 2: Parse JSON có kiểm soát lỗi
  let parsed: unknown;
  try {
    parsed = JSON.parse(cleaned);
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    throw new Error(`[parseQuizAiResponse] JSON không hợp lệ từ AI response: ${message}`);
  }

  // Bước 3: Kiểm tra cấu trúc dữ liệu tối thiểu
  if (typeof parsed !== 'object' || parsed === null) {
    throw new Error('[parseQuizAiResponse] Dữ liệu sau khi parse không phải là một JSON object');
  }

  const candidate = parsed as { questions?: unknown };
  if (!Array.isArray(candidate.questions)) {
    throw new Error('[parseQuizAiResponse] Dữ liệu thiếu trường "questions" hoặc sai cấu trúc');
  }

  return parsed as GeneratedQuizPayload;
}

export const aiService = {
  parseQuizAiResponse,

  /**
   * Gọi Gemini sinh văn bản thuần từ prompt và cấu hình tùy chọn.
   */
  async generateText(prompt: string, options?: AiGenerationOptions): Promise<string> {
    if (!prompt || !prompt.trim()) {
      throw new Error('Prompt gửi tới Gemini không được để trống.');
    }

    const client = getGeminiClient();
    const response = await client.models.generateContent({
      model: options?.model || env.geminiModel,
      contents: prompt,
      config: buildConfig(options)
    });

    const text = response.text?.trim() || '';
    if (!text) {
      throw new Error('Gemini không trả về nội dung phản hồi.');
    }

    return text;
  },

  /**
   * Gọi Gemini với Structured Outputs (JSON Schema) và parse kết quả thành kiểu T.
   */
  async generateJson<T>(
    prompt: string,
    responseSchema: Schema,
    options?: AiGenerationOptions
  ): Promise<{ rawText: string; data: T }> {
    if (!prompt || !prompt.trim()) {
      throw new Error('Prompt gửi tới Gemini không được để trống.');
    }

    const client = getGeminiClient();
    const response = await client.models.generateContent({
      model: options?.model || env.geminiModel,
      contents: prompt,
      config: buildConfig(options, {
        responseMimeType: 'application/json',
        responseSchema
      })
    });

    const rawText = response.text?.trim() || '';
    if (!rawText) {
      throw new Error('Gemini không trả về dữ liệu JSON.');
    }

    const data = JSON.parse(rawText) as T;
    return { rawText, data };
  },

  /**
   * Hàm core sinh chuỗi JSON thô cho đề thi trắc nghiệm (phục vụ BE-D07 / BE-D08).
   */
  async generateQuizRawJson(params: GenerateQuizPromptParams): Promise<string> {
    const topic = params.topic?.trim();
    if (!topic) {
      throw new Error('Chủ đề bài kiểm tra (topic) không được để trống.');
    }

    const difficulty = params.difficulty || 'medium';
    const numQuestions = Math.min(Math.max(Number(params.numQuestions) || 5, 1), 30);
    const courseContext = params.courseTitle ? ` thuộc khóa học "${params.courseTitle}"` : '';

    const prompt = [
      `Hãy tạo một đề kiểm tra trắc nghiệm gồm đúng ${numQuestions} câu hỏi bằng tiếng Việt về chủ đề "${topic}"${courseContext}.`,
      `Độ khó: ${difficulty}.`,
      'Yêu cầu bắt buộc:',
      '- Mỗi câu hỏi có đúng 4 phương án trả lời (A, B, C, D tương ứng 4 phần tử trong options).',
      '- Mỗi câu chỉ có duy nhất 1 phương án đặt is_correct = true, 3 phương án còn lại là false.',
      '- Có explanation giải thích ngắn gọn, dễ hiểu vì sao đáp án đúng là chính xác.'
    ].join('\n');

    const client = getGeminiClient();
    const response = await client.models.generateContent({
      model: env.geminiModel,
      contents: prompt,
      config: buildConfig(
        {
          systemInstruction:
            'Bạn là chuyên gia giáo dục và thiết kế đề thi trắc nghiệm chuẩn sư phạm. Luôn trả về JSON đúng schema.',
          temperature: 0.4
        },
        {
          responseMimeType: 'application/json',
          responseSchema: QUIZ_RESPONSE_SCHEMA
        }
      )
    });

    const rawText = response.text?.trim() || '';
    if (!rawText) {
      throw new Error('Gemini không trả về dữ liệu đề thi.');
    }

    return rawText;
  }
};
