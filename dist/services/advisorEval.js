"use strict";
Object.defineProperty(exports, "__esModule", { value: true });
exports.EVAL_MODES = void 0;
exports.rankEntities = rankEntities;
exports.firstRelevantRank = firstRelevantRank;
exports.summarize = summarize;
exports.sweepThresholds = sweepThresholds;
exports.bestThreshold = bestThreshold;
const advisorRetriever_service_1 = require("./advisorRetriever.service");
exports.EVAL_MODES = ['lexical', 'vector', 'hybrid'];
/** Xếp hạng id thực thể (điểm cao ➜ thấp) theo cấu hình. Bằng điểm thì giữ thứ tự xuất hiện. */
function rankEntities(mode, vectorLists, lexicalLists) {
    const vectors = vectorLists.map((list) => [...list]);
    const lexicals = lexicalLists.map((list) => [...list]);
    const grouped = (0, advisorRetriever_service_1.groupByEntity)((0, advisorRetriever_service_1.fuseRankings)([...(mode === 'lexical' ? [] : vectors), ...(mode === 'vector' ? [] : lexicals)]), mode === 'lexical' ? [] : vectors, mode === 'vector' ? [] : lexicals);
    const score = (entity) => mode === 'vector' ? entity.similarity : mode === 'lexical' ? entity.lexical : entity.rrf;
    return grouped
        .filter((entity) => score(entity) > 0)
        .map((entity, index) => ({ entity, index }))
        .sort((a, b) => score(b.entity) - score(a.entity) || a.index - b.index)
        .map(({ entity }) => entity.entity_key);
}
/** Vị trí (1-based) của kết quả đúng đầu tiên; không có ➜ null. */
function firstRelevantRank(ranking, isRelevant) {
    const index = ranking.findIndex(isRelevant);
    return index === -1 ? null : index + 1;
}
const ratio = (part, whole) => (whole === 0 ? 0 : part / whole);
function summarize(results) {
    const answerable = results.filter((result) => result.expectsHit);
    const offTopic = results.filter((result) => !result.expectsHit);
    const hitsWithin = (k) => answerable.filter((result) => result.rank !== null && result.rank <= k).length;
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
/** Quét ngưỡng độ tương đồng để tìm ngưỡng tách tốt nhất câu có đáp án và câu lạc đề. */
function sweepThresholds(answerableSims, offTopicSims, from = 0.5, to = 0.85, step = 0.01) {
    const points = [];
    for (let t = from; t <= to + 1e-9; t += step) {
        const threshold = Math.round(t * 100) / 100;
        const answerablePass = ratio(answerableSims.filter((sim) => sim >= threshold).length, answerableSims.length);
        const offTopicBlocked = ratio(offTopicSims.filter((sim) => sim < threshold).length, offTopicSims.length);
        points.push({ threshold, answerablePass, offTopicBlocked, balanced: (answerablePass + offTopicBlocked) / 2 });
    }
    return points;
}
/** Ngưỡng có độ chính xác cân bằng cao nhất; bằng nhau thì chọn ngưỡng thấp hơn (ít bỏ sót hơn). */
function bestThreshold(points) {
    return points.reduce((best, point) => (best === null || point.balanced > best.balanced + 1e-9 ? point : best), null);
}
