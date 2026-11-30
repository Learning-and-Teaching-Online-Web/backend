import { describe, it, expect } from 'vitest';
import { parseQuizAiResponse } from '../ai.service';

describe('parseQuizAiResponse — Unit Test', () => {
  // =========================================================================
  // Test Case 1 (Chuỗi sạch): Nhận chuỗi JSON chuẩn -> Parse ra object đầy đủ câu hỏi, đáp án
  // =========================================================================
  describe('Test Case 1 (Chuỗi sạch): Parse JSON chuẩn', () => {
    it('Nhận chuỗi JSON chuẩn -> Parse ra object đầy đủ câu hỏi và đáp án', () => {
      const rawJson = JSON.stringify({
        title: 'Kiểm tra Địa lý Việt Nam',
        questions: [
          {
            question_text: 'Thủ đô của Việt Nam là gì?',
            explanation: 'Hà Nội là thủ đô của Việt Nam.',
            options: [
              { content: 'TP. Hồ Chí Minh', is_correct: false },
              { content: 'Hà Nội', is_correct: true },
              { content: 'Đà Nẵng', is_correct: false },
              { content: 'Huế', is_correct: false },
            ],
          },
        ],
      });

      const result = parseQuizAiResponse(rawJson);

      expect(result).toBeDefined();
      expect(result.title).toBe('Kiểm tra Địa lý Việt Nam');
      expect(result.questions).toHaveLength(1);
      expect(result.questions[0].question_text).toBe('Thủ đô của Việt Nam là gì?');
      expect(result.questions[0].explanation).toBe('Hà Nội là thủ đô của Việt Nam.');
      expect(result.questions[0].options).toHaveLength(4);
      expect(result.questions[0].options[1]).toEqual({ content: 'Hà Nội', is_correct: true });
    });
  });

  // =========================================================================
  // Test Case 2 (Chuỗi bọc Markdown): Nhận chuỗi dạng ```json { ... } ``` -> Tự động bóc tách
  // =========================================================================
  describe('Test Case 2 (Chuỗi bọc Markdown): Tự động bóc tách vỏ markdown', () => {
    it('Nhận chuỗi bọc ```json { ... } ``` -> Tự động bóc tách và parse chuẩn xác', () => {
      const markdownWrapped = `\`\`\`json
{
  "title": "Kiểm tra Toán học cơ bản",
  "questions": [
    {
      "question_text": "2 + 2 bằng bao nhiêu?",
      "explanation": "Tổng của 2 và 2 là 4.",
      "options": [
        { "content": "3", "is_correct": false },
        { "content": "4", "is_correct": true },
        { "content": "5", "is_correct": false },
        { "content": "6", "is_correct": false }
      ]
    }
  ]
}
\`\`\``;

      const result = parseQuizAiResponse(markdownWrapped);

      expect(result).toBeDefined();
      expect(result.title).toBe('Kiểm tra Toán học cơ bản');
      expect(result.questions).toHaveLength(1);
      expect(result.questions[0].question_text).toBe('2 + 2 bằng bao nhiêu?');
      expect(result.questions[0].options).toHaveLength(4);
      expect(result.questions[0].options[1].is_correct).toBe(true);
    });

    it('Nhận chuỗi bọc ``` (không có chữ json) -> Vẫn bóc tách và parse chuẩn xác', () => {
      const plainMarkdown = `\`\`\`
{"title":"Test","questions":[{"question_text":"Test?","explanation":"OK","options":[{"content":"Yes","is_correct":true}]}]}
\`\`\``;

      const result = parseQuizAiResponse(plainMarkdown);
      expect(result.questions).toHaveLength(1);
      expect(result.questions[0].options[0].is_correct).toBe(true);
    });
  });

  // =========================================================================
  // Test Case 3 (JSON lỗi): Nhận chuỗi bị cắt cụt -> Ném lỗi có kiểm soát, không làm sập server
  // =========================================================================
  describe('Test Case 3 (JSON lỗi): Xử lý JSON lỗi có kiểm soát', () => {
    it('Nhận chuỗi JSON bị cắt cụt -> Ném lỗi có kiểm soát, không làm sập server', () => {
      const truncatedJson = '{"title": "Đề thi", "questions": [{"question_text": "Câu hỏi bị cắt cụt...';

      expect(() => parseQuizAiResponse(truncatedJson)).toThrowError(
        /\[parseQuizAiResponse\]/
      );
    });

    it('Nhận chuỗi rác hoặc rỗng -> Ném lỗi có kiểm soát', () => {
      expect(() => parseQuizAiResponse('KHÔNG_PHẢI_JSON_####')).toThrowError(
        /\[parseQuizAiResponse\]/
      );
      expect(() => parseQuizAiResponse('   ')).toThrowError(
        /\[parseQuizAiResponse\]/
      );
    });

    it('Nhận JSON thiếu trường "questions" -> Ném lỗi về cấu trúc', () => {
      const noQuestions = JSON.stringify({ title: 'Đề lỗi', data: [] });

      expect(() => parseQuizAiResponse(noQuestions)).toThrowError(
        /\[parseQuizAiResponse\]/
      );
    });
  });
});
