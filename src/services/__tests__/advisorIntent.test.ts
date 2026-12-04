import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { AdvisorHistoryMessage, AdvisorSlots } from '../../types/advisor.types';

const { mockGenerateJson } = vi.hoisted(() => ({
  mockGenerateJson: vi.fn()
}));

vi.mock('../ai.service', () => ({
  aiService: {
    generateJson: mockGenerateJson
  }
}));

import {
  ADVISOR_INTENT_SCHEMA,
  extractIntent,
  mergeSlots,
  normalizeGradeLevel,
  normalizeIntent
} from '../advisorIntent.service';

describe('advisorIntent.service — Hiểu câu hỏi (BE-ADV-01)', () => {
  beforeEach(() => {
    mockGenerateJson.mockReset();
    vi.spyOn(console, 'warn').mockImplementation(() => undefined);
  });

  // =========================================================================
  // Test Case 1: JSON hợp lệ -> trả đúng AdvisorIntent
  // =========================================================================
  describe('Test Case 1: JSON hợp lệ từ Gemini', () => {
    it('trả đúng AdvisorIntent và gọi Gemini với temperature 0 + schema cố định', async () => {
      mockGenerateJson.mockResolvedValue({
        rawText: '{}',
        modelUsed: 'gemini-test',
        data: {
          intent: 'search_course',
          learning_mode: 'offline',
          subject: 'Toán',
          grade_level: 'grade_9',
          level: 'mất gốc',
          max_price: 500000,
          goal: 'thi vào lớp 10',
          sessions_per_week: 3,
          rewritten_queries: ['học lại Toán từ căn bản', 'ôn thi chuyển cấp lên lớp 10 môn Toán'],
          missing_slots: ['district'],
          confidence: 0.82
        }
      });

      const history: AdvisorHistoryMessage[] = [{ role: 'assistant', content: 'Chào bạn!' }];
      const result = await extractIntent('Con mình mất gốc Toán, sắp thi vào 10', history);

      expect(result).toEqual({
        intent: 'search_course',
        slots: {
          learning_mode: 'offline',
          subject: 'Toán',
          grade_level: 'grade_9',
          level: 'mất gốc',
          max_price: 500000,
          goal: 'thi vào lớp 10',
          sessions_per_week: 3
        },
        rewritten_queries: ['học lại Toán từ căn bản', 'ôn thi chuyển cấp lên lớp 10 môn Toán'],
        missing_slots: ['district'],
        confidence: 0.82
      });

      expect(mockGenerateJson).toHaveBeenCalledTimes(1);
      const [prompt, schema, options] = mockGenerateJson.mock.calls[0];
      expect(prompt).toContain('Con mình mất gốc Toán, sắp thi vào 10');
      expect(prompt).toContain('Bot: Chào bạn!');
      expect(schema).toBe(ADVISOR_INTENT_SCHEMA);
      expect(options.temperature).toBe(0);
      expect(options.systemInstruction).toContain('KHÔNG trả lời');
    });

    it('nhận followup (so sánh thẻ) và giới hạn chỉ số thẻ hợp lệ', () => {
      const result = normalizeIntent({
        intent: 'compare',
        followup_kind: 'compare',
        followup_card_indexes: [1, 2, 2, 9, 0, 3, 4]
      });
      expect(result.intent).toBe('compare');
      expect(result.followup).toEqual({ kind: 'compare', card_indexes: [1, 2, 3] });
    });
  });

  // =========================================================================
  // Test Case 2: Enum lạ / giá âm / grade_level kiểu "lớp 9" -> được chuẩn hóa, không ném lỗi
  // =========================================================================
  describe('Test Case 2: normalizeIntent chuẩn hóa dữ liệu bẩn', () => {
    it('ép enum lạ về mặc định, "lớp 9" -> grade_9, bỏ giá âm', () => {
      const result = normalizeIntent({
        intent: 'hack_system',
        learning_mode: 'hologram',
        grade_level: 'lớp 9',
        min_price: -100,
        max_price: 800000,
        confidence: 5
      });

      expect(result.intent).toBe('search_course');
      expect(result.slots.learning_mode).toBe('any');
      expect(result.slots.grade_level).toBe('grade_9');
      expect(result.slots.min_price).toBeUndefined();
      expect(result.slots.max_price).toBe(800000);
      expect(result.confidence).toBe(1);
    });

    it('nhận nhiều kiểu khối lớp và loại khối lớp ngoài 1–12', () => {
      expect(normalizeGradeLevel('9')).toBe('grade_9');
      expect(normalizeGradeLevel('Lớp 12')).toBe('grade_12');
      expect(normalizeGradeLevel('grade_1')).toBe('grade_1');
      expect(normalizeGradeLevel(10)).toBe('grade_10');
      expect(normalizeGradeLevel('lớp 13')).toBeUndefined();
      expect(normalizeGradeLevel('lớp 0')).toBeUndefined();
      expect(normalizeGradeLevel('đại học')).toBeUndefined();
      expect(normalizeGradeLevel(undefined)).toBeUndefined();
    });

    it('đảo min/max khi min > max và chỉ nhận sessions_per_week từ 2 đến 5', () => {
      const swapped = normalizeIntent({ min_price: 900000, max_price: 300000, sessions_per_week: 3 });
      expect(swapped.slots.min_price).toBe(300000);
      expect(swapped.slots.max_price).toBe(900000);
      expect(swapped.slots.sessions_per_week).toBe(3);

      expect(normalizeIntent({ sessions_per_week: 1 }).slots.sessions_per_week).toBeUndefined();
      expect(normalizeIntent({ sessions_per_week: 6 }).slots.sessions_per_week).toBeUndefined();
      expect(normalizeIntent({ sessions_per_week: 2.5 }).slots.sessions_per_week).toBeUndefined();
    });

    it('rewritten_queries tối đa 3 câu × 200 ký tự, bỏ câu trống và trùng', () => {
      const longQuery = 'a'.repeat(300);
      const result = normalizeIntent({
        rewritten_queries: ['  Toán lớp 9  ', 'toán lớp 9', '', 42, longQuery, 'câu 3', 'câu 4']
      });
      expect(result.rewritten_queries).toHaveLength(3);
      expect(result.rewritten_queries[0]).toBe('Toán lớp 9');
      expect(result.rewritten_queries[1]).toHaveLength(200);
      expect(result.rewritten_queries[2]).toBe('câu 3');
    });

    it('confidence kẹp trong [0,1], giá tiền dạng chuỗi được đọc đúng', () => {
      expect(normalizeIntent({ confidence: -3 }).confidence).toBe(0);
      expect(normalizeIntent({ confidence: '0.8' }).confidence).toBe(0.8);
      expect(normalizeIntent({ confidence: 'không rõ' }).confidence).toBe(0);
      expect(normalizeIntent({ max_price: '1.500.000' }).slots.max_price).toBe(1500000);
    });

    it('missing_slots chỉ giữ tên slot hợp lệ, không trùng, tối đa 5', () => {
      const result = normalizeIntent({
        missing_slots: ['subject', 'subject', 'bí_mật', 'grade_level', 'goal', 'level', 'district', 'province']
      });
      expect(result.missing_slots).toEqual(['subject', 'grade_level', 'goal', 'level', 'district']);
    });

    it('dữ liệu không phải object (null, chuỗi, mảng) vẫn không ném lỗi', () => {
      for (const raw of [null, undefined, 'xin chào', 123, [1, 2, 3]]) {
        const result = normalizeIntent(raw, 'Toán lớp 9');
        expect(result.intent).toBe('search_course');
        expect(result.slots).toEqual({ learning_mode: 'any' });
        expect(result.rewritten_queries).toEqual(['Toán lớp 9']);
        expect(result.confidence).toBe(0);
      }
    });
  });

  // =========================================================================
  // Test Case 3: Gemini lỗi hoặc JSON hỏng -> intent mặc định, không làm sập luồng
  // =========================================================================
  describe('Test Case 3: Gemini lỗi -> intent mặc định', () => {
    it('Gemini ném lỗi (503/429/JSON hỏng) -> search_course với rewritten_queries = [tin nhắn gốc]', async () => {
      mockGenerateJson.mockRejectedValue(new Error('503 UNAVAILABLE'));

      const result = await extractIntent('Muốn học tiếng Anh giao tiếp');

      expect(result).toEqual({
        intent: 'search_course',
        slots: { learning_mode: 'any' },
        rewritten_queries: ['Muốn học tiếng Anh giao tiếp'],
        missing_slots: [],
        confidence: 0
      });
    });

    it('Gemini trả JSON rỗng/thiếu trường -> vẫn dùng tin nhắn gốc làm truy vấn', async () => {
      mockGenerateJson.mockResolvedValue({ rawText: '{}', modelUsed: 'm', data: {} });

      const result = await extractIntent('Khóa Lý lớp 11');

      expect(result.intent).toBe('search_course');
      expect(result.rewritten_queries).toEqual(['Khóa Lý lớp 11']);
    });

    it('tin nhắn trống -> không gọi Gemini, trả smalltalk không có truy vấn', async () => {
      const result = await extractIntent('   ');

      expect(mockGenerateJson).not.toHaveBeenCalled();
      expect(result.intent).toBe('smalltalk');
      expect(result.rewritten_queries).toEqual([]);
    });

    it('prompt chỉ lấy tối đa 8 tin nhắn lịch sử gần nhất và cắt tin dài', async () => {
      mockGenerateJson.mockResolvedValue({ rawText: '{}', modelUsed: 'm', data: {} });
      const history: AdvisorHistoryMessage[] = Array.from({ length: 12 }, (_, index) => ({
        role: index % 2 === 0 ? 'user' : 'assistant',
        content: `tin-${index}-${'x'.repeat(700)}`
      }));

      await extractIntent('Xin chào', history, { subject: 'Toán', learning_mode: 'online' });

      const prompt = mockGenerateJson.mock.calls[0][0] as string;
      expect(prompt).not.toContain('tin-3-');
      expect(prompt).toContain('tin-4-');
      expect(prompt).toContain('tin-11-');
      expect(prompt).not.toContain('x'.repeat(600));
      expect(prompt).toContain('"subject":"Toán"');
    });
  });

  // =========================================================================
  // Test Case 4: mergeSlots giữ ngữ cảnh, chỉ ghi đè phần được nhắc lại
  // =========================================================================
  describe('Test Case 4: mergeSlots', () => {
    const turnOne: AdvisorSlots = {
      learning_mode: 'online',
      subject: 'Toán',
      grade_level: 'grade_9'
    };

    it('lượt 1 "Toán lớp 9", lượt 2 "rẻ hơn" -> giữ subject, grade_level, chỉ đổi max_price', () => {
      const merged = mergeSlots(turnOne, { learning_mode: 'any', max_price: 300000 });

      expect(merged).toEqual({
        learning_mode: 'online',
        subject: 'Toán',
        grade_level: 'grade_9',
        max_price: 300000
      });
    });

    it('người dùng đổi ý ("thôi học online đi") -> lượt mới ghi đè learning_mode', () => {
      const merged = mergeSlots(turnOne, { learning_mode: 'offline' });
      expect(merged.learning_mode).toBe('offline');
      expect(merged.subject).toBe('Toán');
    });

    it('lượt mới đổi môn -> ghi đè môn nhưng giữ khối lớp', () => {
      const merged = mergeSlots(turnOne, { learning_mode: 'any', subject: 'Tiếng Anh' });
      expect(merged.subject).toBe('Tiếng Anh');
      expect(merged.grade_level).toBe('grade_9');
    });

    it('khoảng giá mâu thuẫn sau khi gộp -> ưu tiên giá trị mới, bỏ phía còn lại', () => {
      const merged = mergeSlots(
        { learning_mode: 'any', min_price: 500000 },
        { learning_mode: 'any', max_price: 300000 }
      );
      expect(merged.max_price).toBe(300000);
      expect(merged.min_price).toBeUndefined();
    });

    it('không có dữ liệu cũ/mới -> trả slots mặc định, không ném lỗi và không sửa đối tượng đầu vào', () => {
      expect(mergeSlots(undefined, undefined)).toEqual({ learning_mode: 'any' });

      const prev: AdvisorSlots = { learning_mode: 'video', subject: 'Lý' };
      const snapshot = JSON.parse(JSON.stringify(prev)) as AdvisorSlots;
      mergeSlots(prev, { learning_mode: 'online', subject: 'Hóa' });
      expect(prev).toEqual(snapshot);
    });
  });
});
