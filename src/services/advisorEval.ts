import type { SearchHit } from '../repositories/advisorSearch.repository';
import { fuseRankings, groupByEntity } from './advisorRetriever.service';

/**
 * Hàm thuần để đánh giá chất lượng truy hồi [LEAD-ADV-02]: xếp hạng thực thể theo 3 cấu hình
 * (chỉ ký tự / chỉ vector / lai RRF) và tính Hit@k, MRR, tỉ lệ mức LOW. Không gọi DB hay Gemini.
 */

export type EvalMode = 'lexical' | 'vector' | 'hybrid';

export const EVAL_MODES: readonly EvalMode[] = ['lexical', 'vector', 'hybrid'];

/** Xếp hạng id thực thể (điểm cao ➜ thấp) theo cấu hình. Bằng điểm thì giữ thứ tự xuất hiện. */
export function rankEntities(
  mode: EvalMode,
  vectorLists: readonly SearchHit[][],
  lexicalLists: readonly SearchHit[][]
): string[] {
  const vectors = vectorLists.map((list) => [...list]);
  const lexicals = lexicalLists.map((list) => [...list]);
  const grouped = groupByEntity(
    fuseRankings([...(mode === 'lexical' ? [] : vectors), ...(mode === 'vector' ? [] : lexicals)]),
    mode === 'lexical' ? [] : vectors,
    mode === 'vector' ? [] : lexicals
  );
  const score = (entity: (typeof grouped)[number]): number =>
    mode === 'vector' ? entity.similarity : mode === 'lexical' ? entity.lexical : entity.rrf;

  return grouped
    .filter((entity) => score(entity) > 0)
    .map((entity, index) => ({ entity, index }))
    .sort((a, b) => score(b.entity) - score(a.entity) || a.index - b.index)
    .map(({ entity }) => entity.entity_key);
}

/** Vị trí (1-based) của kết quả đúng đầu tiên; không có ➜ null. */
export function firstRelevantRank(ranking: readonly string[], isRelevant: (id: string) => boolean): number | null {
  const index = ranking.findIndex(isRelevant);
  return index === -1 ? null : index + 1;
}

export interface EvalCaseResult {
  /** Câu hỏi này có kết quả đúng mong đợi không (false: câu lạc đề, đúng khi trả LOW). */
  expectsHit: boolean;
  /** Vị trí kết quả đúng đầu tiên (null: không tìm thấy). */
  rank: number | null;
  /** Mức tự tin mà cấu hình này sẽ báo. */
  confidence: 'HIGH' | 'MEDIUM' | 'LOW';
}

export interface EvalSummary {
  total: number;
  /** Số câu có kết quả đúng mong đợi (mẫu số của Hit@k và MRR). */
  answerable: number;
  hitAt1: number;
  hitAt3: number;
  mrr: number;
  /** Tỉ lệ câu rơi vào mức LOW trên tất cả các câu. */
  lowRate: number;
  /** Tỉ lệ câu lạc đề được trả đúng mức LOW. */
  offTopicLowRate: number;
  /** Tỉ lệ câu có đáp án đúng nhưng bị đánh LOW (bỏ sót nhầm). */
  answerableLowRate: number;
}

const ratio = (part: number, whole: number): number => (whole === 0 ? 0 : part / whole);

export function summarize(results: readonly EvalCaseResult[]): EvalSummary {
  const answerable = results.filter((result) => result.expectsHit);
  const offTopic = results.filter((result) => !result.expectsHit);
  const hitsWithin = (k: number): number =>
    answerable.filter((result) => result.rank !== null && result.rank <= k).length;
  const reciprocalSum = answerable.reduce((sum, result) => sum + (result.rank ? 1 / result.rank : 0), 0);

  return {
    total: results.length,
    answerable: answerable.length,
    hitAt1: ratio(hitsWithin(1), answerable.length),
    hitAt3: ratio(hitsWithin(3), answerable.length),
    mrr: ratio(reciprocalSum, answerable.length),
    lowRate: ratio(results.filter((result) => result.confidence === 'LOW').length, results.length),
    offTopicLowRate: ratio(offTopic.filter((result) => result.confidence === 'LOW').length, offTopic.length),
    answerableLowRate: ratio(answerable.filter((result) => result.confidence === 'LOW').length, answerable.length)
  };
}

export interface ThresholdPoint {
  threshold: number;
  /** Tỉ lệ câu có đáp án đúng được cho qua (similarity ≥ ngưỡng). */
  answerablePass: number;
  /** Tỉ lệ câu lạc đề bị chặn đúng (similarity < ngưỡng). */
  offTopicBlocked: number;
  /** Trung bình của hai tỉ lệ trên (độ chính xác cân bằng). */
  balanced: number;
}

/** Quét ngưỡng độ tương đồng để tìm ngưỡng tách tốt nhất câu có đáp án và câu lạc đề. */
export function sweepThresholds(
  answerableSims: readonly number[],
  offTopicSims: readonly number[],
  from = 0.5,
  to = 0.85,
  step = 0.01
): ThresholdPoint[] {
  const points: ThresholdPoint[] = [];
  for (let t = from; t <= to + 1e-9; t += step) {
    const threshold = Math.round(t * 100) / 100;
    const answerablePass = ratio(answerableSims.filter((sim) => sim >= threshold).length, answerableSims.length);
    const offTopicBlocked = ratio(offTopicSims.filter((sim) => sim < threshold).length, offTopicSims.length);
    points.push({ threshold, answerablePass, offTopicBlocked, balanced: (answerablePass + offTopicBlocked) / 2 });
  }
  return points;
}

/** Ngưỡng có độ chính xác cân bằng cao nhất; bằng nhau thì chọn ngưỡng thấp hơn (ít bỏ sót hơn). */
export function bestThreshold(points: readonly ThresholdPoint[]): ThresholdPoint | null {
  return points.reduce<ThresholdPoint | null>(
    (best, point) => (best === null || point.balanced > best.balanced + 1e-9 ? point : best),
    null
  );
}
