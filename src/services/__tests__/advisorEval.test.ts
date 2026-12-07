import { describe, expect, it, vi } from 'vitest';

vi.mock('../../config/env', () => ({ env: { escrowPaymentDeadlineHours: 48, geminiEmbeddingModel: 'm', advisorEmbedDim: 4 } }));
vi.mock('../../config/prisma', () => ({ prisma: {} }));
vi.mock('../ai.service', () => ({ embedTexts: vi.fn() }));

import type { SearchHit } from '../../repositories/advisorSearch.repository';
import { cosineSimilarity } from '../../utils/vector.util';
import {
  bestThreshold,
  firstRelevantRank,
  rankEntities,
  summarize,
  sweepThresholds
} from '../advisorEval';
import { GOLDEN_GROUP_LABELS, GOLDEN_SET } from './fixtures/advisorGoldenSet';

// Vector giả cố định 4 chiều: mỗi khóa là một "chủ đề".
const DOCS: Record<string, number[]> = {
  react: [1, 0, 0, 0],
  java: [0, 1, 0, 0],
  database: [0, 0, 1, 0],
  triet: [0, 0, 0, 1]
};

function vectorHits(query: number[]): SearchHit[] {
  return Object.entries(DOCS)
    .map(([key, vec]) => ({ entity_type: 'course' as const, entity_key: key, chunk_index: 0, score: cosineSimilarity(query, vec) }))
    .filter((hit) => hit.score > 0)
    .sort((a, b) => b.score - a.score);
}

const lexicalHit = (key: string, score: number): SearchHit => ({ entity_type: 'course', entity_key: key, chunk_index: 0, score });

describe('cosineSimilarity & rankEntities (vector giả cố định)', () => {
  it('cosine: cùng hướng = 1, vuông góc = 0', () => {
    expect(cosineSimilarity([1, 0], [1, 0])).toBeCloseTo(1);
    expect(cosineSimilarity([1, 0], [0, 1])).toBeCloseTo(0);
  });

  it('chỉ vector: xếp theo độ tương đồng giảm dần', () => {
    const vec = vectorHits([0.9, 0.4, 0, 0]);
    expect(rankEntities('vector', [vec], [])).toEqual(['react', 'java']);
  });

  it('chỉ ký tự: xếp theo điểm ký tự, bỏ qua vector', () => {
    const vec = vectorHits([1, 0, 0, 0]);
    const lex = [lexicalHit('database', 0.9), lexicalHit('java', 0.4)];
    expect(rankEntities('lexical', [vec], [lex])).toEqual(['database', 'java']);
  });

  it('lai RRF: thực thể được cả hai danh sách xếp cao vượt lên thực thể chỉ có ở một danh sách', () => {
    const vec = vectorHits([0.6, 0.55, 0, 0]); // react > java
    const lex = [lexicalHit('java', 0.8), lexicalHit('database', 0.7)]; // java > database
    const ranking = rankEntities('hybrid', [vec], [lex]);

    expect(ranking[0]).toBe('java'); // đứng thứ 2 ở vector + thứ 1 ở ký tự
    expect(ranking).toContain('react');
    expect(ranking).toContain('database');
    expect(ranking).toHaveLength(3);
  });

  it('RRF giữ ổn định: đổi thứ tự trong danh sách làm đổi kết quả có kiểm soát', () => {
    const a = rankEntities('hybrid', [[lexicalHit('x', 1), lexicalHit('y', 0.5)]], []);
    const b = rankEntities('hybrid', [[lexicalHit('y', 1), lexicalHit('x', 0.5)]], []);
    expect(a).toEqual(['x', 'y']);
    expect(b).toEqual(['y', 'x']);
  });

  it('nhiều câu truy vấn: lấy điểm cao nhất của mỗi thực thể', () => {
    const q1 = vectorHits([1, 0, 0, 0]);
    const q2 = vectorHits([0, 0, 1, 0]);
    expect(rankEntities('vector', [q1, q2], []).sort()).toEqual(['database', 'react']);
  });

  it('không có kết quả ➜ danh sách rỗng', () => {
    expect(rankEntities('hybrid', [], [])).toEqual([]);
  });
});

describe('chỉ số đánh giá', () => {
  it('firstRelevantRank', () => {
    expect(firstRelevantRank(['a', 'b', 'c'], (id) => id === 'b')).toBe(2);
    expect(firstRelevantRank(['a'], (id) => id === 'z')).toBeNull();
  });

  it('Hit@1, Hit@3, MRR, tỉ lệ LOW', () => {
    const summary = summarize([
      { expectsHit: true, rank: 1, confidence: 'HIGH' },
      { expectsHit: true, rank: 3, confidence: 'MEDIUM' },
      { expectsHit: true, rank: null, confidence: 'LOW' },
      { expectsHit: false, rank: null, confidence: 'LOW' }
    ]);

    expect(summary.answerable).toBe(3);
    expect(summary.hitAt1).toBeCloseTo(1 / 3);
    expect(summary.hitAt3).toBeCloseTo(2 / 3);
    expect(summary.mrr).toBeCloseTo((1 + 1 / 3) / 3);
    expect(summary.lowRate).toBeCloseTo(2 / 4);
    expect(summary.offTopicLowRate).toBe(1);
    expect(summary.answerableLowRate).toBeCloseTo(1 / 3);
  });

  it('danh sách rỗng ➜ toàn số 0, không chia cho 0', () => {
    expect(summarize([])).toMatchObject({ total: 0, hitAt1: 0, mrr: 0, lowRate: 0 });
  });

  it('quét ngưỡng tìm đúng điểm tách hai nhóm', () => {
    const points = sweepThresholds([0.74, 0.76, 0.78], [0.55, 0.6, 0.66]);
    const best = bestThreshold(points);

    expect(best?.balanced).toBe(1);
    expect(best?.threshold).toBeGreaterThan(0.66);
    expect(best?.threshold).toBeLessThanOrEqual(0.74);
    expect(bestThreshold([])).toBeNull();
  });
});

describe('bộ câu hỏi chuẩn (golden set)', () => {
  it('có ≥ 30 câu, id không trùng, đủ 4 nhóm chính', () => {
    expect(GOLDEN_SET.length).toBeGreaterThanOrEqual(30);
    expect(new Set(GOLDEN_SET.map((item) => item.id)).size).toBe(GOLDEN_SET.length);
    for (const group of ['a', 'b', 'c', 'd'] as const) {
      expect(GOLDEN_SET.filter((item) => item.group === group).length).toBeGreaterThanOrEqual(5);
      expect(GOLDEN_GROUP_LABELS[group]).toBeTruthy();
    }
  });

  it('mỗi câu có đáp án đúng (mẫu regex hợp lệ) hoặc được đánh dấu LOW', () => {
    for (const item of GOLDEN_SET) {
      expect(item.query.trim().length).toBeGreaterThan(3);
      if (item.expectLow) {
        expect(item.expectTitle).toBeUndefined();
      } else {
        expect(item.expectTitle).toBeTruthy();
        expect(() => new RegExp(item.expectTitle as string)).not.toThrow();
      }
    }
  });
});
