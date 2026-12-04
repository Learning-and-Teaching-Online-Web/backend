/**
 * Đánh giá chất lượng truy hồi của Chatbox AI tư vấn [LEAD-ADV-02].
 *
 * CHẠY TAY, không chạy trong CI: gọi embedding thật của Gemini (tốn quota) và đọc DB thật (chỉ SELECT).
 * Cách chạy (trong thư mục backend):
 *   npx tsx scripts/eval-advisor-retrieval.ts                 # 3 cấu hình: chỉ ký tự / chỉ vector / lai RRF
 *   npx tsx scripts/eval-advisor-retrieval.ts --pipeline      # thêm đường ống thật (Gemini #1 + retrieve()), tốn thêm quota
 *   npx tsx scripts/eval-advisor-retrieval.ts --json out.json # lưu kết quả để đưa vào báo cáo
 */
import 'dotenv/config';
import { writeFileSync } from 'node:fs';
import { advisorConfig } from '../src/config/advisorConfig';
import { prisma } from '../src/config/prisma';
import { advisorSearchRepository, type SearchHit } from '../src/repositories/advisorSearch.repository';
import {
  EVAL_MODES,
  bestThreshold,
  firstRelevantRank,
  rankEntities,
  summarize,
  sweepThresholds,
  type EvalCaseResult,
  type EvalMode,
  type EvalSummary
} from '../src/services/advisorEval';
import { extractIntent } from '../src/services/advisorIntent.service';
import { embedTexts } from '../src/services/ai.service';
import { retrieve, scoreConfidence } from '../src/services/advisorRetriever.service';
import { GOLDEN_GROUP_LABELS, GOLDEN_SET, type GoldenCase, type GoldenGroup } from '../src/services/__tests__/fixtures/advisorGoldenSet';

const MODE_LABEL: Record<EvalMode, string> = {
  lexical: 'Chỉ ký tự (pg_trgm)',
  vector: 'Chỉ vector (pgvector)',
  hybrid: 'Lai RRF (vector + ký tự)'
};

const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
const fixed = (value: number): string => value.toFixed(3);

function fold(text: string): string {
  return text
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase();
}

interface CaseRun {
  testCase: GoldenCase;
  rankings: Record<EvalMode, string[]>;
  bestSimilarity: number;
  bestLexical: Record<EvalMode, number>;
  results: Record<EvalMode, EvalCaseResult>;
}

async function main(): Promise<void> {
  const withPipeline = process.argv.includes('--pipeline');
  const jsonIndex = process.argv.indexOf('--json');
  const jsonPath = jsonIndex !== -1 ? process.argv[jsonIndex + 1] : undefined;

  const courses = await prisma.course.findMany({
    where: { status: 'published', tutor: { verified_status: 'approved', user: { status: 'active' } } },
    select: { course_id: true, title: true }
  });
  const titleById = new Map(courses.map((course) => [course.course_id, fold(course.title)]));
  console.log(`Danh mục công khai: ${courses.length} khóa học`);
  console.log(`Bộ câu hỏi chuẩn : ${GOLDEN_SET.length} câu\n`);

  const runs: CaseRun[] = [];
  for (const testCase of GOLDEN_SET) {
    const { vectors } = await embedTexts([testCase.query], { taskType: 'RETRIEVAL_QUERY' });
    const filters = { entityTypes: ['course'] as const };
    const [vectorHitsRaw, lexicalHitsRaw] = await Promise.all([
      advisorSearchRepository.vectorSearch(vectors[0], filters, advisorConfig.vectorTopK),
      advisorSearchRepository.lexicalSearch(testCase.query, filters, advisorConfig.lexicalTopK, advisorConfig.lexicalMinScore)
    ]);
    // Chỉ giữ khóa còn công khai (giống bước nạp lại DB của retriever).
    const isPublic = (hit: SearchHit): boolean => titleById.has(hit.entity_key);
    const vectorHits = vectorHitsRaw.filter(isPublic);
    const lexicalHits = lexicalHitsRaw.filter(isPublic);

    const pattern = testCase.expectTitle ? new RegExp(testCase.expectTitle) : null;
    const isRelevant = (id: string): boolean => (pattern ? pattern.test(titleById.get(id) ?? '') : false);

    const rankings = {} as Record<EvalMode, string[]>;
    const results = {} as Record<EvalMode, EvalCaseResult>;
    const bestLexical = {} as Record<EvalMode, number>;
    const bestSimilarity = Math.max(0, ...vectorHits.map((hit) => hit.score));

    for (const mode of EVAL_MODES) {
      const ranking = rankEntities(mode, [vectorHits], [lexicalHits]);
      rankings[mode] = ranking;
      const top = ranking.slice(0, advisorConfig.maxCandidates);
      const simOfTop = Math.max(0, ...vectorHits.filter((hit) => top.includes(hit.entity_key)).map((hit) => hit.score));
      const lexOfTop = Math.max(0, ...lexicalHits.filter((hit) => top.includes(hit.entity_key)).map((hit) => hit.score));
      bestLexical[mode] = lexOfTop;
      results[mode] = {
        expectsHit: !testCase.expectLow,
        rank: testCase.expectLow ? null : firstRelevantRank(ranking, isRelevant),
        confidence: scoreConfidence({
          bestSimilarity: mode === 'lexical' ? 0 : simOfTop,
          bestLexical: mode === 'vector' ? 0 : lexOfTop,
          candidateCount: top.length,
          missingSlotCount: 0,
          degraded: false,
          vagueRequest: testCase.vague
        })
      };
    }
    runs.push({ testCase, rankings, bestSimilarity, bestLexical, results });
    await new Promise((resolve) => setTimeout(resolve, 250));
  }

  // 1. Bảng so sánh 3 cấu hình
  const summaries = {} as Record<EvalMode, EvalSummary>;
  console.log('=== SO SÁNH 3 CẤU HÌNH (mức LOW tính theo ngưỡng hiện tại trong advisorConfig.ts) ===');
  console.log('Cấu hình'.padEnd(28), 'Hit@1'.padStart(8), 'Hit@3'.padStart(8), 'MRR'.padStart(8), 'LOW'.padStart(8), 'LOW đúng*'.padStart(11), 'LOW nhầm**'.padStart(12));
  for (const mode of EVAL_MODES) {
    const summary = summarize(runs.map((run) => run.results[mode]));
    summaries[mode] = summary;
    console.log(
      MODE_LABEL[mode].padEnd(28),
      pct(summary.hitAt1).padStart(8),
      pct(summary.hitAt3).padStart(8),
      fixed(summary.mrr).padStart(8),
      pct(summary.lowRate).padStart(8),
      pct(summary.offTopicLowRate).padStart(11),
      pct(summary.answerableLowRate).padStart(12)
    );
  }
  console.log('  * LOW đúng: tỉ lệ câu lạc đề/quá chung chung được báo LOW.   ** LOW nhầm: câu có đáp án nhưng bị báo LOW.\n');

  // 2. Theo nhóm (lai RRF)
  console.log('=== THEO NHÓM CÂU HỎI (lai RRF) ===');
  for (const group of Object.keys(GOLDEN_GROUP_LABELS) as GoldenGroup[]) {
    const inGroup = runs.filter((run) => run.testCase.group === group);
    if (inGroup.length === 0) continue;
    const summary = summarize(inGroup.map((run) => run.results.hybrid));
    const label = `${group} · ${GOLDEN_GROUP_LABELS[group]} (${inGroup.length})`;
    console.log(label.padEnd(48), `Hit@1 ${pct(summary.hitAt1)}`.padEnd(16), `Hit@3 ${pct(summary.hitAt3)}`.padEnd(16), `MRR ${fixed(summary.mrr)}`.padEnd(14), `LOW ${pct(summary.lowRate)}`);
  }

  // 3. Các câu sai
  console.log('\n=== CÂU CHƯA ĐẠT (lai RRF) ===');
  let failures = 0;
  for (const run of runs) {
    const result = run.results.hybrid;
    const wrongLow = result.expectsHit && (result.rank === null || result.rank > 3 || result.confidence === 'LOW');
    const wrongHit = !result.expectsHit && result.confidence !== 'LOW';
    if (!wrongLow && !wrongHit) continue;
    failures += 1;
    const top = run.rankings.hybrid.slice(0, 3).map((id) => titleById.get(id) ?? id).join(' | ');
    const reason = wrongHit ? 'lạc đề nhưng không báo LOW' : result.rank === null ? 'không tìm thấy đáp án' : result.rank > 3 ? `đáp án hạng ${result.rank}` : 'có đáp án nhưng bị báo LOW';
    console.log(`[${run.testCase.id}] "${run.testCase.query}" ➜ ${reason}; sim=${fixed(run.bestSimilarity)} conf=${result.confidence}; top3: ${top || '(trống)'}`);
  }
  if (failures === 0) console.log('(không có)');

  // 4. Quét ngưỡng độ tương đồng
  const answerableSims = runs.filter((run) => !run.testCase.expectLow).map((run) => run.bestSimilarity);
  const offTopicSims = runs.filter((run) => run.testCase.expectLow && !run.testCase.vague).map((run) => run.bestSimilarity);
  const sweep = sweepThresholds(answerableSims, offTopicSims);
  const best = bestThreshold(sweep);
  const stat = (values: number[]): string =>
    values.length === 0 ? '-' : `min ${fixed(Math.min(...values))} · max ${fixed(Math.max(...values))} · TB ${fixed(values.reduce((a, b) => a + b, 0) / values.length)}`;
  console.log('\n=== PHÂN BỐ ĐỘ TƯƠNG ĐỒNG TỐT NHẤT (cosine) ===');
  console.log(`Câu có đáp án (${answerableSims.length}): ${stat(answerableSims)}`);
  console.log(`Câu lạc đề   (${offTopicSims.length}): ${stat(offTopicSims)}`);
  console.log(`Ngưỡng hiện tại: HIGH ≥ ${advisorConfig.confidence.highSimilarity} · MEDIUM ≥ ${advisorConfig.confidence.mediumSimilarity}`);
  if (best) {
    console.log(`Ngưỡng tách tốt nhất: ${best.threshold} (cho qua ${pct(best.answerablePass)} câu có đáp án, chặn ${pct(best.offTopicBlocked)} câu lạc đề)`);
  }
  console.log('Ngưỡng  | cho qua | chặn lạc đề');
  for (const point of sweep.filter((_, index) => index % 3 === 0)) {
    console.log(`${point.threshold.toFixed(2)}    | ${pct(point.answerablePass).padStart(7)} | ${pct(point.offTopicBlocked).padStart(7)}`);
  }

  // 5. (Tùy chọn) đường ống thật
  let pipelineSummary: EvalSummary | null = null;
  if (withPipeline) {
    console.log('\n=== ĐƯỜNG ỐNG THẬT (Gemini #1 hiểu câu hỏi + retrieve()) ===');
    const pipelineResults: EvalCaseResult[] = [];
    for (const testCase of GOLDEN_SET) {
      const intent = await extractIntent(testCase.query);
      const result = await retrieve(intent);
      const ids = result.candidates.flatMap((candidate) => (candidate.kind === 'course' ? [candidate.course.course_id] : []));
      const pattern = testCase.expectTitle ? new RegExp(testCase.expectTitle) : null;
      pipelineResults.push({
        expectsHit: !testCase.expectLow,
        rank: testCase.expectLow || !pattern ? null : firstRelevantRank(ids, (id) => pattern.test(titleById.get(id) ?? '')),
        confidence: result.confidence
      });
      console.log(`[${testCase.id}] intent=${intent.intent} conf=${result.confidence} cards=${ids.length}${result.degraded ? ' (degraded)' : ''}`);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
    pipelineSummary = summarize(pipelineResults);
    console.log(`Đường ống: Hit@1 ${pct(pipelineSummary.hitAt1)} · Hit@3 ${pct(pipelineSummary.hitAt3)} · MRR ${fixed(pipelineSummary.mrr)} · LOW đúng ${pct(pipelineSummary.offTopicLowRate)} · LOW nhầm ${pct(pipelineSummary.answerableLowRate)}`);
  }

  if (jsonPath) {
    writeFileSync(jsonPath, JSON.stringify({ at: new Date().toISOString(), courses: courses.length, cases: GOLDEN_SET.length, summaries, best, pipeline: pipelineSummary }, null, 2));
    console.log(`\nĐã lưu kết quả: ${jsonPath}`);
  }
  await prisma.$disconnect();
}

main().catch((error: unknown) => {
  console.error('Đánh giá thất bại:', error);
  process.exit(1);
});
